package controller

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

const (
	detectionUpstreamError = "upstream_failed"
	detectionNoQuota       = "insufficient_quota"
	detectionRateLimited   = "rate_limited"
	detectionRejected      = "request_rejected"
	detectionIncomplete    = "incomplete_reply"
	detectionTimeout       = "sample_timeout"
	detectionBudgetCut     = "budget_truncated"
	detectionStopped       = "stopped"
)

func detectionRelayError(err *types.NewAPIError) string {
	switch err.GetErrorCode() {
	case types.ErrorCodeInsufficientUserQuota, types.ErrorCodePreConsumeTokenQuotaFailed:
		return detectionNoQuota
	case types.ErrorCodeDoRequestFailed, types.ErrorCodeReadResponseBodyFailed, types.ErrorCodeBadResponseStatusCode:
		return detectionUpstreamError
	default:
		if err.GetErrorType() == types.ErrorTypeUpstreamError {
			return detectionUpstreamError
		}
		return detectionRejected
	}
}

type modelDetectionTarget struct {
	group, model, mapped string
	channel              *model.Channel
	key                  string
	keyIndex             int
	priority             int64
	weight               uint
}

type modelDetectionSampleResult struct {
	reply       string
	failure     string
	diagnostics *relaycommon.ModelDetectionDiagnostics
}

type modelDetectionSampleKey struct{}

type detectionSampleOptions struct {
	settings        model.DrawingSettings
	progress        func(string) error
	stream, relaxed bool
	drawing         bool
	responses       bool
	expected        int
	update          func(string, int)
}

type modelDetectionSampleCall struct {
	writer    *modelDetectionResponseWriter
	stream    bool
	responses bool
	target    *modelDetectionTarget
	user      *model.UserBase
	token     *model.Token
	prompt    string
}

// Run the shared middleware and Relay inside a fresh Gin context, with no
// dashboard headers, affinity state or other user-controlled routing inputs.
var modelDetectionSampleEngine = sync.OnceValue(func() *gin.Engine {
	engine := gin.New()
	engine.ForwardedByClientIP = false
	_ = engine.SetTrustedProxies(nil)
	engine.POST("/v1/chat/completions", middleware.BodyStorageCleanup(), func(c *gin.Context) {
		ctx := c.Request.Context()
		call := ctx.Value(modelDetectionSampleKey{}).(*modelDetectionSampleCall)
		call.user.WriteContext(c)
		if call.token != nil {
			if err := middleware.SetupContextForToken(c, call.token); err != nil {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": detectionRejected})
				return
			}
		} else {
			c.Set("id", call.user.Id)
			c.Set("token_name", "model-detection")
		}
		requestID := common.NewRequestId()
		c.Set(common.RequestIdKey, requestID)
		if diagnostics := call.writer.diagnostics; diagnostics != nil {
			diagnostics.RequestID = requestID
			common.SetContextKey(c, constant.ContextKeyModelDetectionDiagnostics, diagnostics)
		}
		common.SetContextKey(c, constant.ContextKeyRequestStartTime, time.Now())
		if call.token == nil {
			common.SetContextKey(c, constant.ContextKeyTokenGroup, call.target.group)
		}
		common.SetContextKey(c, constant.ContextKeyUsingGroup, call.target.group)
		common.SetContextKey(c, constant.ContextKeyModelDetectionSample, true)
		common.SetContextKey(c, constant.ContextKeyModelDetectionDrawing, call.writer.options.drawing)
		common.SetContextKey(c, constant.ContextKeyModelDetectionTarget, call.target.mapped)
		common.SetContextKey(c, constant.ContextKeyModelDetectionPrompt, call.prompt)
		common.SetContextKey(c, constant.ContextKeyModelDetectionStream, call.stream)
		common.SetContextKey(c, constant.ContextKeyModelDetectionResponses, call.responses)
		if apiErr := middleware.SetupContextForDetectionChannel(c, call.target.channel, call.target.model, call.target.key, call.target.keyIndex); apiErr != nil {
			c.AbortWithStatusJSON(http.StatusBadGateway, gin.H{"error": detectionRejected})
			return
		}
	}, middleware.ModelRequestRateLimit(), func(c *gin.Context) {
		Relay(c, types.RelayFormatOpenAI)
		status, _ := common.GetContextKeyType[*relaycommon.StreamStatus](c, constant.ContextKeyResponseStreamStatus)
		call := c.Request.Context().Value(modelDetectionSampleKey{}).(*modelDetectionSampleCall)
		call.writer.outcome = status.OutcomeSnapshot()
	})
	return engine
})

type modelDetectionResponseWriter struct {
	responsesWSResponseWriter
	options                   detectionSampleOptions
	pending                   string
	reply                     strings.Builder
	terminal, invalid, enough bool
	budgetCut                 bool
	failure                   string
	outcome                   relaycommon.StreamOutcome
	diagnostics               *relaycommon.ModelDetectionDiagnostics
}

func (w *modelDetectionResponseWriter) Write(data []byte) (int, error) {
	if !w.options.stream || w.status >= 400 || !strings.HasPrefix(w.header.Get("Content-Type"), "text/event-stream") {
		if len(data) > (2<<20)-w.body.Len() {
			return 0, errors.New("detection response exceeds capture limit")
		}
		return w.responsesWSResponseWriter.Write(data)
	}
	w.WriteHeader(http.StatusOK)
	frameLimit := 256 << 10
	if w.options.drawing {
		frameLimit = 6*w.options.drawingLimit() + (1 << 20)
	}
	if len(data) > frameLimit-len(w.pending) {
		w.failure = "event_limit"
		w.invalid = true
		return 0, errors.New("detection stream frame too large")
	}
	w.pending += string(data)
	for {
		frame, rest, found := strings.Cut(w.pending, "\n\n")
		if !found {
			break
		}
		w.pending = rest
		w.consumeFrame(frame)
	}
	return len(data), nil
}

func (w *modelDetectionResponseWriter) consumeFrame(frame string) {
	data, ok := strings.CutPrefix(frame, "data:")
	if !ok || w.invalid {
		return
	}
	data = strings.TrimSpace(data)
	if data == "[DONE]" {
		return
	}
	var chunk struct {
		Choices []dto.ChatCompletionsStreamResponseChoice `json:"choices"`
		Error   *types.OpenAIError                        `json:"error"`
	}
	if common.UnmarshalJsonStr(data, &chunk) != nil || chunk.Error != nil || len(chunk.Choices) > 1 {
		w.invalid = true
		return
	}
	if len(chunk.Choices) == 0 {
		return
	}
	choice := chunk.Choices[0]
	text := choice.Delta.GetContentString()
	if choice.Index != 0 || len(choice.Delta.ToolCalls) != 0 || (choice.Delta.Role != "" && choice.Delta.Role != "assistant") || (w.terminal && text != "") {
		w.invalid = true
		return
	}
	if text != "" && w.options.drawing {
		if len(text) > w.options.drawingLimit()-w.reply.Len() {
			w.invalid = true
			w.failure = "content_limit"
			return
		}
		w.reply.WriteString(text)
		if w.options.progress != nil && w.options.progress(text) != nil {
			w.invalid = true
			w.failure = "storage_failed"
			return
		}
	} else if text != "" && !w.enough {
		if len(text) > detectionTextLimit-w.reply.Len() {
			w.invalid = true
			return
		}
		w.reply.WriteString(text)
		reply := w.reply.String()
		parsed := len(lmfpd.ParseNumbers(reply))
		if w.options.relaxed && parsed >= w.options.expected {
			var cut bool
			reply, cut = capDetectionReply(reply, w.options.expected, false)
			if cut {
				w.reply.Reset()
				w.reply.WriteString(reply)
				parsed, w.enough = w.options.expected, true
			}
		}
		if w.options.update != nil {
			w.options.update(reply, parsed)
		}
	}
	if choice.FinishReason != nil && *choice.FinishReason != "" {
		w.terminal = *choice.FinishReason == "stop"
		w.budgetCut = *choice.FinishReason == "length"
	}
}

// A digit run split across frames only counts after its delimiter arrives.
// ParseNumbers' longest run can only grow at these boundaries.
func capDetectionReply(text string, expected int, finished bool) (string, bool) {
	if expected <= 0 {
		return text, false
	}
	digit := func(b byte) bool { return b >= '0' && b <= '9' }
	var ends []int
	for i := 1; i < len(text); i++ {
		if digit(text[i-1]) && !digit(text[i]) {
			ends = append(ends, i)
		}
	}
	if finished && len(text) > 0 && digit(text[len(text)-1]) {
		ends = append(ends, len(text))
	}
	at := sort.Search(len(ends), func(i int) bool { return len(lmfpd.ParseNumbers(text[:ends[i]])) >= expected })
	if at == len(ends) {
		return text, false
	}
	return text[:ends[at]], true
}

func (w *modelDetectionResponseWriter) Flush() { w.WriteHeader(http.StatusOK) }

func (o detectionSampleOptions) drawingLimit() int {
	if o.settings.MaxBytes > 0 {
		return o.settings.MaxBytes
	}
	return model.DefaultDrawingSettings().MaxBytes
}

func drawingTokenBudget(settings model.DrawingSettings, mapped, prompt string) uint {
	cap, known := settings.Models[mapped]
	if !known {
		switch mapped {
		case "gpt-4o", "gpt-4o-mini", "gpt-4o-2024-08-06", "gpt-4o-2024-11-20":
			cap = model.DrawingCapacity{Output: 16384, Context: 128000}
		case "gpt-4.1", "gpt-4.1-mini", "gpt-4.1-nano":
			cap = model.DrawingCapacity{Output: 32768, Context: 1047576}
		default:
			cap.Output = 8192
		}
	}
	limit := min(int(relay.ModelDetectionTokenBudget(true)), cap.Output)
	if settings.MaxTokens > 0 {
		limit = min(limit, settings.MaxTokens)
	}
	if cap.Context > 0 {
		limit = min(limit, cap.Context-service.CountTokenInput(prompt, mapped)-16)
	}
	return uint(max(0, limit))
}

var errDrawingIdle = errors.New("drawing response idle")

func drawingIdleContext(parent context.Context, idle time.Duration) (context.Context, func(), func()) {
	ctx, cancel := context.WithCancelCause(parent)
	timer := time.AfterFunc(idle, func() { cancel(errDrawingIdle) })
	return ctx, func() { timer.Reset(idle) }, func() { timer.Stop(); cancel(nil) }
}

func runModelDetectionSample(ctx context.Context, user *model.UserBase, token *model.Token, target *modelDetectionTarget, prompt string, options detectionSampleOptions) modelDetectionSampleResult {
	writer := &modelDetectionResponseWriter{responsesWSResponseWriter: responsesWSResponseWriter{header: make(http.Header)}, options: options}
	if options.drawing {
		if options.settings.Seconds == 0 {
			options.settings = model.DefaultDrawingSettings()
		}
		idle := time.Duration(options.settings.IdleSeconds) * time.Second
		var activity, stop func()
		ctx, activity, stop = drawingIdleContext(ctx, idle)
		defer stop()
		writer.diagnostics = &relaycommon.ModelDetectionDiagnostics{Stage: relaycommon.ModelDetectionStageUnknown, TokenBudget: drawingTokenBudget(options.settings, target.mapped, prompt), MaxBytes: options.drawingLimit(), Idle: idle, Activity: activity}
	}
	result := modelDetectionSampleResult{diagnostics: writer.diagnostics}
	call := &modelDetectionSampleCall{writer: writer, user: user, token: token, target: target, prompt: prompt, stream: options.stream, responses: options.responses}
	requestBody := dto.GeneralOpenAIRequest{
		Model:     target.model,
		Messages:  []dto.Message{{Role: "user", Content: prompt}},
		MaxTokens: common.GetPointer(relay.ModelDetectionTokenBudget(options.drawing)),
		Stream:    common.GetPointer(options.stream),
	}
	if options.drawing {
		if writer.diagnostics.TokenBudget == 0 {
			result.failure = detectionRejected
			return result
		}
		requestBody.MaxTokens = common.GetPointer(writer.diagnostics.TokenBudget)
	}
	if options.stream {
		requestBody.StreamOptions = &dto.StreamOptions{IncludeUsage: true}
	}
	body, err := common.Marshal(requestBody)
	if err != nil {
		result.failure = detectionRejected
		return result
	}
	request, err := http.NewRequestWithContext(context.WithValue(ctx, modelDetectionSampleKey{}, call), http.MethodPost, "/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		result.failure = detectionRejected
		return result
	}
	request.Header.Set("Content-Type", "application/json")
	modelDetectionSampleEngine().ServeHTTP(writer, request)
	result.reply = writer.reply.String()
	ctxErr := ctx.Err()
	var stage relaycommon.ModelDetectionStage
	switch {
	case options.drawing && errors.Is(context.Cause(ctx), errDrawingIdle):
		stage = relaycommon.ModelDetectionStageLocalTimeout
		result.failure = "idle_timeout"
	case errors.Is(ctxErr, context.DeadlineExceeded):
		stage = relaycommon.ModelDetectionStageLocalTimeout
		result.failure = detectionTimeout
		if !options.drawing && result.reply != "" {
			result.failure = detectionBudgetCut
		}
	case ctxErr != nil:
		stage = relaycommon.ModelDetectionStageLocalCancel
		result.failure = detectionStopped
	case options.drawing && writer.failure != "":
		result.failure = writer.failure
		stage = relaycommon.ModelDetectionStageReplyValidation
	case options.drawing && writer.diagnostics.StreamLimit:
		result.failure = "event_limit"
		stage = relaycommon.ModelDetectionStageResponseRead
	case writer.status == http.StatusTooManyRequests:
		result.failure = detectionRateLimited
	case writer.status != http.StatusOK:
		var envelope struct {
			Error string `json:"error"`
		}
		_ = common.Unmarshal(writer.body.Bytes(), &envelope)
		switch envelope.Error {
		case detectionNoQuota, detectionRejected:
			result.failure = envelope.Error
		default:
			result.failure = detectionUpstreamError
		}
	default:
		if options.stream {
			normalEnd := writer.outcome.EndReason == relaycommon.StreamEndReasonDone || writer.outcome.EndReason == relaycommon.StreamEndReasonEOF
			unfinished := writer.outcome.ExpectsTerminal && writer.outcome.Response != relaycommon.ResponseOutcomeCompleted
			if options.drawing {
				switch {
				case writer.budgetCut:
					result.failure = detectionBudgetCut
				case writer.outcome.EndReason == relaycommon.StreamEndReasonTimeout:
					result.failure = "idle_timeout"
				case writer.outcome.EndReason == relaycommon.StreamEndReasonScannerErr:
					result.failure = "stream_interrupted"
				case writer.outcome.Response == relaycommon.ResponseOutcomeFailed:
					result.failure = detectionUpstreamError
				case unfinished || !writer.terminal:
					result.failure = "missing_terminal"
				case writer.invalid || writer.outcome.HasErrors || !normalEnd:
					result.failure = detectionIncomplete
				case strings.TrimSpace(result.reply) == "":
					result.failure = "empty_output"
				case featuredMarkup(result.reply) == "":
					result.failure = "invalid_artwork"
				}
			} else if writer.budgetCut && !writer.enough {
				result.failure = detectionBudgetCut
			} else if writer.invalid || writer.outcome.HasErrors || writer.outcome.Response == relaycommon.ResponseOutcomeFailed || unfinished || !normalEnd || (!writer.terminal && !writer.enough) || strings.TrimSpace(result.reply) == "" {
				result.failure = detectionIncomplete
			}
		} else {
			result.reply = completeModelDetectionReply(writer.body.Bytes())
			if result.reply == "" || len(result.reply) > detectionTextLimit {
				var response dto.OpenAITextResponse
				result.reply, result.failure = "", detectionIncomplete
				if common.Unmarshal(writer.body.Bytes(), &response) == nil && len(response.Choices) == 1 && response.Choices[0].FinishReason == "length" {
					result.failure = detectionBudgetCut
				}
			}
		}
		if result.failure == "" && options.relaxed && !writer.enough {
			result.reply, _ = capDetectionReply(result.reply, options.expected, true)
		}
		if result.failure != "" {
			stage = relaycommon.ModelDetectionStageReplyValidation
		}
	}
	if options.drawing && result.failure == detectionUpstreamError && writer.diagnostics.Stage == relaycommon.ModelDetectionStageRequestTransport {
		result.failure = "transport_failed"
	}
	if result.diagnostics != nil && stage != "" {
		result.diagnostics.Stage = stage
	}
	return result
}

func completeModelDetectionReply(body []byte) string {
	var response dto.OpenAITextResponse
	if common.Unmarshal(body, &response) != nil || response.Error != nil || len(response.Choices) != 1 {
		return ""
	}
	choice := response.Choices[0]
	if choice.FinishReason != "stop" || choice.Message.Role != "assistant" || len(choice.Message.ParseToolCalls()) != 0 {
		return ""
	}
	text, _ := choice.Message.Content.(string)
	if strings.TrimSpace(text) == "" {
		return ""
	}
	return text
}
