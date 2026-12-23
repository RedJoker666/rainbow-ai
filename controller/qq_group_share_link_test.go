package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestIsValidQQGroupShareLink(t *testing.T) {
	tests := []struct {
		name  string
		value string
		want  bool
	}{
		{name: "valid share link", value: "https://qun.qq.com/universal-share/share?ac=1&authKey=abc&busi_data=xyz&svctype=5", want: true},
		{name: "valid short share link", value: "https://qm.qq.com/q/y3q2PsdHuo", want: true},
		{name: "empty is allowed", value: "", want: true},
		{name: "plain http is rejected", value: "http://qun.qq.com/universal-share/share", want: false},
		{name: "other host is rejected", value: "https://example.com/universal-share/share", want: false},
		{name: "other path is rejected", value: "https://qun.qq.com/other", want: false},
		{name: "short link with other path is rejected", value: "https://qm.qq.com/other/y3q2PsdHuo", want: false},
		{name: "short link with invalid code is rejected", value: "https://qm.qq.com/q/y3q2-PsdHuo", want: false},
		{name: "credentials are rejected", value: "https://user:pass@qun.qq.com/universal-share/share", want: false},
		{name: "lookalike host is rejected", value: "https://qun.qq.com.evil.example/universal-share/share", want: false},
		{name: "non-default port is rejected", value: "https://qun.qq.com:8443/universal-share/share", want: false},
		{name: "surrounding whitespace is rejected", value: " https://qun.qq.com/universal-share/share", want: false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, isValidQQGroupShareLink(tc.value))
		})
	}
}

func TestUpdateOptionRejectsInvalidQQGroupShareLink(t *testing.T) {
	response := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(response)
	context.Request = httptest.NewRequest(
		http.MethodPut,
		"/api/option/",
		strings.NewReader(`{"key":"general_setting.qq_group_share_url","value":"http://qun.qq.com/universal-share/share"}`),
	)

	UpdateOption(context)

	var payload struct {
		Success    bool   `json:"success"`
		Message    string `json:"message"`
		MessageKey string `json:"message_key"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &payload))
	assert.False(t, payload.Success)
	assert.Equal(t, "QQ group share link must be an HTTPS qm.qq.com/q/... or qun.qq.com/universal-share/share URL", payload.Message)
	assert.Equal(t, payload.Message, payload.MessageKey)
}

func TestGetStatusReturnsQQGroupShareURL(t *testing.T) {
	setting := operation_setting.GetGeneralSetting()
	original := setting.QQGroupShareURL
	t.Cleanup(func() { setting.QQGroupShareURL = original })

	setting.QQGroupShareURL = ""
	emptyResponse := httptest.NewRecorder()
	emptyContext, _ := gin.CreateTestContext(emptyResponse)
	emptyContext.Request = httptest.NewRequest(http.MethodGet, "/api/status", nil)

	GetStatus(emptyContext)

	var emptyPayload struct {
		Success bool           `json:"success"`
		Data    map[string]any `json:"data"`
	}
	require.NoError(t, common.Unmarshal(emptyResponse.Body.Bytes(), &emptyPayload))
	require.True(t, emptyPayload.Success)
	assert.Equal(t, "", emptyPayload.Data["qq_group_share_url"])

	setting.QQGroupShareURL = "https://qun.qq.com/universal-share/share?ac=1"

	response := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(response)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/status", nil)

	GetStatus(context)

	var payload struct {
		Success bool           `json:"success"`
		Data    map[string]any `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &payload))
	require.True(t, payload.Success)
	assert.Equal(t, "https://qun.qq.com/universal-share/share?ac=1", payload.Data["qq_group_share_url"])
}
