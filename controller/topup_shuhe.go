package controller

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Calcium-Ion/go-epay/epay"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
)

const shuheAlipayPrefix = "SHAP"

var shuheHTTP = &http.Client{
	Timeout: 8 * time.Second,
	// The V1 query contains the merchant key. Never forward it to a redirect.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}
var shuheQueryLimiter common.InMemoryRateLimiter
var shuheMoneyPattern = regexp.MustCompile(`^[0-9]{1,18}(\.[0-9]{1,2})?$`)

func isShuheV1(client *epay.Client) bool {
	if client == nil || client.Config == nil || client.BaseUrl == nil || client.Config.SignType == epay.SignTypeRSA {
		return false
	}
	u := client.BaseUrl
	return u.Scheme == "https" && strings.EqualFold(u.Host, "yisudian.com") && u.User == nil &&
		(u.Path == "" || u.Path == "/") && u.RawQuery == "" && u.Fragment == ""
}

func doShuheRequest(req *http.Request, result any) error {
	resp, err := shuheHTTP.Do(req)
	if err != nil {
		return errors.New("Shuhe request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("unexpected Shuhe response status")
	}
	const maxSize = 64 << 10
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxSize+1))
	if err != nil || len(body) > maxSize {
		return errors.New("invalid Shuhe response")
	}
	return common.Unmarshal(body, result)
}

func startShuheAlipay(c *gin.Context, client *epay.Client, args *epay.PurchaseArgs, device string) {
	params, err := client.SignParams(map[string]string{
		"type":         args.Type,
		"out_trade_no": args.ServiceTradeNo,
		"notify_url":   args.NotifyUrl.String(),
		"return_url":   paymentReturnPath("/wallet"),
		"name":         args.Name,
		"money":        args.Money,
		"clientip":     c.ClientIP(),
		"device":       device,
	})
	if err != nil {
		paymentError(c, common.NewMessage("Failed to start payment"))
		return
	}
	form := url.Values{}
	for k, v := range params {
		form.Set(k, v)
	}
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodPost, client.BaseUrl.JoinPath("mapi.php").String(), strings.NewReader(form.Encode()))
	if err != nil {
		paymentError(c, common.NewMessage("Failed to start payment"))
		return
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var result struct {
		Code    int    `json:"code"`
		TradeNo string `json:"trade_no"`
		QRCode  string `json:"qrcode"`
		PayURL  string `json:"payurl"`
	}
	if err := doShuheRequest(req, &result); err != nil || result.Code != 1 || result.TradeNo == "" {
		// A timeout may still be followed by a successful notification.
		if err == nil && result.Code < 0 {
			_ = model.UpdatePendingTopUpStatus(args.ServiceTradeNo, model.PaymentProviderEpay, common.TopUpStatusFailed)
		}
		paymentError(c, common.NewMessage("Failed to start payment"))
		return
	}
	if u, err := url.Parse(result.PayURL); err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		result.PayURL = ""
	}
	if len(result.QRCode) > 2048 || strings.TrimSpace(result.QRCode) == "" {
		result.QRCode = ""
	}
	if result.QRCode == "" && result.PayURL == "" {
		paymentError(c, common.NewMessage("Failed to start payment"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "success", "checkout": gin.H{
		"trade_no": args.ServiceTradeNo,
		"money":    args.Money,
		"qrcode":   result.QRCode,
		"payurl":   result.PayURL,
	}})
}

func shuheMoneyMatches(order *model.TopUp, amount string) bool {
	if !shuheMoneyPattern.MatchString(amount) {
		return false
	}
	money, err := decimal.NewFromString(amount)
	return err == nil && money.IsPositive() && money.StringFixed(2) == strconv.FormatFloat(order.Money, 'f', 2, 64)
}

func validShuheNotification(client *epay.Client, order *model.TopUp, params map[string]string) bool {
	return isShuheV1(client) && order != nil && order.PaymentProvider == model.PaymentProviderEpay && order.PaymentMethod == "alipay" &&
		params["pid"] == client.Config.PartnerID && params["out_trade_no"] == order.TradeNo && params["type"] == order.PaymentMethod &&
		params["trade_no"] != "" && shuheMoneyMatches(order, params["money"])
}

func queryShuheAlipay(ctx context.Context, client *epay.Client, order *model.TopUp, platformTradeNo string) (bool, error) {
	if !isShuheV1(client) {
		return false, errors.New("invalid Shuhe gateway")
	}
	u := client.BaseUrl.JoinPath("api.php")
	u.RawQuery = url.Values{
		"act":          {"order"},
		"pid":          {client.Config.PartnerID},
		"key":          {client.Config.Key},
		"out_trade_no": {order.TradeNo},
	}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return false, err
	}
	var result struct {
		Code       int         `json:"code"`
		PID        json.Number `json:"pid"`
		TradeNo    string      `json:"trade_no"`
		OutTradeNo string      `json:"out_trade_no"`
		Type       string      `json:"type"`
		Money      json.Number `json:"money"`
		Status     json.Number `json:"status"`
	}
	if err := doShuheRequest(req, &result); err != nil {
		return false, err
	}
	if result.Code != 1 || result.PID.String() != client.Config.PartnerID || result.OutTradeNo != order.TradeNo || result.Type != "alipay" ||
		result.TradeNo == "" || (platformTradeNo != "" && result.TradeNo != platformTradeNo) || !shuheMoneyMatches(order, result.Money.String()) {
		return false, errors.New("Shuhe order verification failed")
	}
	switch result.Status.String() {
	case "1":
		return true, nil
	case "0":
		return false, nil
	default:
		return false, errors.New("Shuhe order is not payable")
	}
}

func ShuheAlipayStatus(c *gin.Context) {
	var req struct {
		TradeNo string `json:"trade_no" binding:"required,max=64"`
	}
	userID := c.GetInt("id")
	if c.ShouldBindJSON(&req) != nil || !strings.HasPrefix(req.TradeNo, shuheAlipayPrefix) || userID <= 0 || !isEpayWebhookEnabled() {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	order := model.GetTopUpByTradeNo(req.TradeNo)
	if order == nil || order.UserId != userID || order.TradeNo != req.TradeNo || order.PaymentProvider != model.PaymentProviderEpay || order.PaymentMethod != "alipay" {
		common.ApiErrorT(c, "Top-up order does not exist")
		return
	}
	shuheQueryLimiter.Init(time.Minute)
	if order.Status == common.TopUpStatusPending && shuheQueryLimiter.Request(order.TradeNo, 1, 5) {
		paid, err := queryShuheAlipay(c.Request.Context(), GetEpayClient(), order, "")
		if err != nil {
			common.ApiErrorT(c, "Payment request failed")
			return
		}
		if paid {
			LockOrder(order.TradeNo)
			defer UnlockOrder(order.TradeNo)
			if _, err := model.RechargeEpay(order.TradeNo, order.PaymentMethod, c.ClientIP()); err != nil {
				common.ApiErrorT(c, "Payment request failed")
				return
			}
			order.Status = common.TopUpStatusSuccess
		}
	}
	common.ApiSuccess(c, gin.H{"status": order.Status})
}
