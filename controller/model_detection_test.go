package controller

import (
	"bytes"
	stdgzip "compress/gzip"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/modeldetection"
	"github.com/QuantumNous/new-api/pkg/modeldetection/artwork"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/alicebob/miniredis/v2"
	gingzip "github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

type featuredRedisTestHook struct {
	before func(context.Context, redis.Cmder) error
}

func (hook featuredRedisTestHook) BeforeProcess(
	ctx context.Context,
	command redis.Cmder,
) (context.Context, error) {
	return ctx, hook.before(ctx, command)
}

func (featuredRedisTestHook) AfterProcess(context.Context, redis.Cmder) error {
	return nil
}

func (hook featuredRedisTestHook) BeforeProcessPipeline(
	ctx context.Context,
	commands []redis.Cmder,
) (context.Context, error) {
	for _, command := range commands {
		if err := hook.before(ctx, command); err != nil {
			return ctx, err
		}
	}
	return ctx, nil
}

func (featuredRedisTestHook) AfterProcessPipeline(context.Context, []redis.Cmder) error {
	return nil
}

func TestModelDetectionDrawingFrames(t *testing.T) {
	for _, size := range []int{200 << 10, 300 << 10, 8 << 20, 8<<20 + 1} {
		for _, split := range []bool{false, true} {
			writer := modelDetectionResponseWriter{options: detectionSampleOptions{drawing: true, stream: true}}
			writer.header = make(http.Header)
			writer.header.Set("Content-Type", "text/event-stream")
			content := "<html>画" + strings.Repeat("a", size-len("<html>画</html>")) + "</html>"
			chunks := []string{content}
			if split {
				chunks = []string{content[:100], content[100:]}
			}
			for _, chunk := range chunks {
				data, err := common.Marshal(gin.H{"choices": []gin.H{{"index": 0, "delta": gin.H{"content": chunk}}}})
				require.NoError(t, err)
				frame := "data: " + string(data) + "\n\n"
				pos := strings.Index(frame, "画") + 1
				_, _ = writer.Write([]byte(frame[:pos]))
				_, _ = writer.Write([]byte(frame[pos:]))
			}
			if size > 8<<20 {
				assert.True(t, writer.invalid)
				continue
			}
			require.False(t, writer.invalid)
			require.Equal(t, len(content), writer.reply.Len())
			assert.True(t, writer.reply.String() == content)
		}
	}
}

func TestModelDetectionCompleteReply(t *testing.T) {
	for _, tc := range []struct{ name, body, want string }{
		{"complete", `{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"1 2 3"}}]}`, "1 2 3"},
		{"truncated", `{"choices":[{"finish_reason":"length","message":{"role":"assistant","content":"1 2 3"}}]}`, ""},
		{"tool call", `{"choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":"1 2 3"}}]}`, ""},
		{"empty", `{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":" "}}]}`, ""},
		{"error", `{"error":{"message":"private"},"choices":[]}`, ""},
		{"invalid json", `{`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) { assert.Equal(t, tc.want, completeModelDetectionReply([]byte(tc.body))) })
	}
}

func TestDetectionTokenGroupsFollowRelayAuthorizationAndAutoOrder(t *testing.T) {
	originalMax := setting.GetMaxTokenAutoGroups()
	originalAutoGroups := setting.AutoGroups2JsonString()
	originalUsableGroups := setting.UserUsableGroups2JSONString()
	originalRatios := ratio_setting.GroupRatio2JSONString()
	require.NoError(t, setting.UpdateMaxTokenAutoGroups("5"))
	require.NoError(t, setting.UpdateAutoGroupsByJsonString(`["vip","default","unavailable"]`))
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"auto":"Auto","default":"Default","vip":"VIP"}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"vip":1}`))
	t.Cleanup(func() {
		require.NoError(t, setting.UpdateMaxTokenAutoGroups(fmt.Sprint(originalMax)))
		require.NoError(t, setting.UpdateAutoGroupsByJsonString(originalAutoGroups))
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(originalUsableGroups))
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(originalRatios))
	})

	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	for _, test := range []struct {
		name  string
		token model.Token
		want  []string
		ok    bool
	}{
		{name: "inherited", token: model.Token{}, want: []string{"default"}, ok: true},
		{name: "fixed", token: model.Token{Group: "vip"}, want: []string{"vip"}, ok: true},
		{name: "global auto order", token: model.Token{Group: "auto"}, want: []string{"vip", "default"}, ok: true},
		{name: "custom auto order", token: model.Token{Group: "auto", AutoGroups: `["default","vip","unavailable"]`}, want: []string{"default", "vip"}, ok: true},
		{name: "unauthorized fixed group", token: model.Token{Group: "unavailable"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			groups, ok := detectionTokenGroups(ctx, "default", &test.token)
			assert.Equal(t, test.ok, ok)
			assert.Equal(t, test.want, groups)
		})
	}
}

func TestModelDetectionDrawingDeadlines(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		parent, cancel := context.WithTimeout(t.Context(), 30*time.Minute)
		defer cancel()
		ctx, receive, stop := drawingIdleContext(parent, 600*time.Second)
		defer stop()
		for range 3 {
			time.Sleep(9 * time.Minute)
			synctest.Wait()
			require.NoError(t, ctx.Err())
			receive()
		}
		time.Sleep(3 * time.Minute)
		synctest.Wait()
		assert.ErrorIs(t, context.Cause(ctx), context.DeadlineExceeded)
		idle, _, closeIdle := drawingIdleContext(t.Context(), 600*time.Second)
		defer closeIdle()
		time.Sleep(601 * time.Second)
		synctest.Wait()
		assert.ErrorIs(t, context.Cause(idle), errDrawingIdle)
		stopped, _, closeStopped := drawingIdleContext(t.Context(), time.Hour)
		closeStopped()
		assert.ErrorIs(t, context.Cause(stopped), context.Canceled)
	})
}

// Isolate synthetic relay samples from the process-wide model square buckets.
func disableDetectionTestMetrics(t *testing.T) {
	t.Helper()
	setting := config.GlobalConfig.Get("perf_metrics_setting")
	previous, err := config.ConfigToMap(setting)
	require.NoError(t, err)
	require.NoError(t, config.UpdateConfigFromMap(setting, map[string]string{"enabled": "false"}))
	t.Cleanup(func() { require.NoError(t, config.UpdateConfigFromMap(setting, previous)) })
}

func TestModelDetectionDrawingFailureDiagnostics(t *testing.T) {
	disableDetectionTestMetrics(t)
	user, token := setupResponsesWSRequestTest(t)
	require.NoError(t, i18n.Init())
	previousPrice := ratio_setting.ModelPrice2JSONString()
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"gpt-4o-detection":0.002}`))
	t.Cleanup(func() { require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(previousPrice)) })
	previousBatch, previousLogs, previousCount := common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.CountToken
	previousExport, previousSecret := common.DataExportEnabled, common.SessionSecret
	previousStreamTimeout := constant.StreamingTimeout
	common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.CountToken = false, true, false
	common.DataExportEnabled, common.SessionSecret = false, "drawing-diagnostics-test-session-secret"
	constant.StreamingTimeout = 15
	t.Cleanup(func() {
		common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.CountToken = previousBatch, previousLogs, previousCount
		common.DataExportEnabled, common.SessionSecret = previousExport, previousSecret
		constant.StreamingTimeout = previousStreamTimeout
	})
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.Channel{}, &model.Ability{}, &model.UserSession{}, &model.ModelDetectionRound{}, &model.DrawingJob{}, &model.DrawingChunk{}, &model.FeaturedArtwork{}, &model.ModelDetectionArtwork{}))
	require.NoError(t, model.LOG_DB.AutoMigrate(&model.Log{}))
	require.NoError(t, model.DB.Model(user).Updates(map[string]any{"role": common.RoleCommonUser, "quota": 1000000, "setting": `{"billing_preference":"wallet_only"}`}).Error)
	service.InitHttpClient()

	output, err := os.CreateTemp(t.TempDir(), "drawing-diagnostics-*.log")
	require.NoError(t, err)
	common.LogWriterMu.Lock()
	previousWriter := gin.DefaultErrorWriter
	gin.DefaultErrorWriter = output
	common.LogWriterMu.Unlock()
	t.Cleanup(func() {
		common.LogWriterMu.Lock()
		gin.DefaultErrorWriter = previousWriter
		common.LogWriterMu.Unlock()
		require.NoError(t, output.Close())
	})

	const privateBody = `PRIVATE_DRAWING_UPSTREAM_DETAIL`
	var respond atomic.Pointer[http.HandlerFunc]
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		(*respond.Load())(w, r)
	}))
	t.Cleanup(upstream.Close)
	mapping := `{"gpt-4o-detection":"gpt-4o"}`
	statusMapping := `{"504":"429"}`
	channel := model.Channel{Name: "drawing-diagnostics-test", Type: constant.ChannelTypeOpenAI, Status: common.ChannelStatusEnabled, Group: "default", Models: "gpt-4o-detection", Key: "drawing-private-channel-key", BaseURL: &upstream.URL, ModelMapping: &mapping, StatusCodeMapping: &statusMapping}
	require.NoError(t, model.DB.Create(&channel).Error)
	require.NoError(t, model.DB.Create(&model.Ability{Group: "default", Model: "gpt-4o-detection", ChannelId: channel.Id, Enabled: true}).Error)
	session, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "drawing-diagnostics-test")
	require.NoError(t, err)
	t.Cleanup(func() {
		require.NoError(t, model.LOG_DB.Where("user_id = ?", user.Id).Delete(&model.Log{}).Error)
		require.NoError(t, model.DB.Where("owner_id = ?", user.Id).Delete(&model.ModelDetectionRound{}).Error)
		require.NoError(t, model.DB.Where("user_id = ?", user.Id).Delete(&model.UserSession{}).Error)
		require.NoError(t, model.DB.Where("channel_id = ?", channel.Id).Delete(&model.Ability{}).Error)
		require.NoError(t, model.DB.Delete(&channel).Error)
	})

	engine := gin.New()
	engine.POST("/drawing/stop", middleware.UserAuth(), StopModelDetectionDrawing)
	engine.GET("/drawing/tasks", middleware.UserAuth(), DrawingTasks)
	engine.GET("/drawing/tasks/:id", middleware.UserAuth(), DrawingTasks)
	engine.GET("/drawing/tasks/:id/:resource", middleware.UserAuth(), DrawingTasks)
	engine.POST("/drawing/run", middleware.UserAuth(), StartModelDetectionDrawing)
	engine.GET("/history/:id", middleware.UserAuth(), GetModelDetectionHistoryDetail)
	request := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+session.AccessToken)
		req.Header.Set("X-Auth-Session", session.Session.SID)
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, req)
		return response
	}
	drawingRequest := fmt.Sprintf(`{"token_id":%d,"model":"gpt-4o-detection","preset":"flamingo-bike"}`, token.Id)
	for _, tc := range []struct {
		name, stage, failure string
		status               int
		respond              http.HandlerFunc
	}{
		{"upstream status before remapping", "upstream_status", "upstream_failed", http.StatusGatewayTimeout, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusGatewayTimeout)
			_, _ = fmt.Fprint(w, `{"error":{"message":"`+privateBody+`","type":"server_error"}}`)
		}},
		{"stream truncated", "reply_validation", "stream_interrupted", http.StatusOK, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Content-Length", "1000")
			w.WriteHeader(http.StatusOK)
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_partial\",\"model\":\"gpt-4o\",\"created_at\":1710000000}}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"partial\"}\n\n")
		}},
		{"eof before terminal event", "reply_validation", "missing_terminal", http.StatusOK, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_eof\",\"model\":\"gpt-4o\",\"created_at\":1710000000}}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"partial\"}\n\n")
		}},
		{"invalid content", "reply_validation", "invalid_artwork", http.StatusOK, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"partial\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n")
		}},
		{"empty content", "reply_validation", "empty_output", http.StatusOK, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\" \"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n")
		}},
		{"output budget exhausted", "reply_validation", "budget_truncated", http.StatusOK, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_budget\",\"model\":\"gpt-4o\",\"created_at\":1710000000}}\n\n")
			_, _ = fmt.Fprintf(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":%q}\n\n", privateBody)
			_, _ = fmt.Fprint(w, "data: {\"type\":\"response.incomplete\",\"response\":{\"status\":\"incomplete\",\"incomplete_details\":{\"reason\":\"max_output_tokens\"},\"usage\":{\"input_tokens\":10,\"output_tokens\":10,\"total_tokens\":20}}}\n\ndata: [DONE]\n\n")
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			respond.Store(&tc.respond)
			queued := request(http.MethodPost, "/drawing/run", drawingRequest)
			require.Equal(t, http.StatusOK, queued.Code, queued.Body.String())
			var envelope struct {
				Data struct{ ID string } `json:"data"`
			}
			require.NoError(t, common.Unmarshal(queued.Body.Bytes(), &envelope))
			id := envelope.Data.ID
			require.True(t, validDetectionID(id), id)
			var detail *httptest.ResponseRecorder
			require.Eventually(t, func() bool {
				if _, active := activeDetectionRounds.Load(user.Id); active {
					return false
				}
				detail = request(http.MethodGet, "/history/"+id, "")
				return detail.Code == http.StatusOK && !strings.Contains(detail.Body.String(), `"execution":"running"`)
			}, 5*time.Second, 10*time.Millisecond)
			assert.Contains(t, detail.Body.String(), `"execution":"failed"`)
			assert.NotContains(t, detail.Body.String(), `"reply"`)
			if tc.failure == "stream_interrupted" {
				draft := request(http.MethodGet, "/drawing/tasks/"+id+"/code?offset=2", "")
				assert.Contains(t, draft.Body.String(), `"code":"rtial"`)
			}
			assert.Contains(t, detail.Body.String(), `"failure":"`+tc.failure+`"`)
			assert.Contains(t, detail.Body.String(), `"has_artwork":false`)
			logs, err := os.ReadFile(output.Name())
			require.NoError(t, err)
			prefix := "drawing detection failed: round=" + id + " "
			assert.Equal(t, 1, strings.Count(string(logs), prefix))
			pattern := regexp.MustCompile(fmt.Sprintf(`%srequest=(\w+) stage=%s upstream_status=%d code=%s`, prefix, tc.stage, tc.status, tc.failure))
			match := pattern.FindSubmatch(logs)
			require.Len(t, match, 2, string(logs))
			for _, private := range []string{privateBody, channel.Key, upstream.URL, string(match[1]), "upstream_status"} {
				assert.NotContains(t, queued.Body.String(), private)
				assert.NotContains(t, detail.Body.String(), private)
			}
			assert.NotContains(t, string(logs), privateBody)
			assert.NotContains(t, string(logs), channel.Key)
			assert.NotContains(t, string(logs), upstream.URL)
		})
	}
}

func TestModelDetectionPinnedRelayAccounting(t *testing.T) {
	limits := model.DefaultDrawingSettings()
	assert.EqualValues(t, 8192, drawingTokenBudget(limits, "unknown", "prompt"))
	limits.MaxTokens = 2000
	assert.EqualValues(t, 2000, drawingTokenBudget(limits, "gpt-4o", "test"))
	limits.Models["tiny"] = model.DrawingCapacity{Context: 12, Output: 10}
	assert.Zero(t, drawingTokenBudget(limits, "tiny", "prompt"))
	user, token := setupResponsesWSRequestTest(t)
	require.False(t, token.UnlimitedQuota)
	require.NoError(t, i18n.Init())
	previousPrice := ratio_setting.ModelPrice2JSONString()
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"gpt-4o-detection":0.002}`))
	t.Cleanup(func() { require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(previousPrice)) })
	previousBatch, previousLogs, previousCount := common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.CountToken
	previousExport := common.DataExportEnabled
	previousStreamTimeout := constant.StreamingTimeout
	constant.StreamingTimeout = 15
	disableDetectionTestMetrics(t)
	common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.CountToken = false, true, false
	common.DataExportEnabled = false

	t.Cleanup(func() {
		common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.CountToken = previousBatch, previousLogs, previousCount
		common.DataExportEnabled = previousExport
		constant.StreamingTimeout = previousStreamTimeout

	})
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.Channel{}, &model.Ability{}, &model.UserSession{}, &model.ModelDetectionRound{}, &model.DrawingJob{}, &model.DrawingChunk{}, &model.FeaturedArtwork{}, &model.ModelDetectionArtwork{}))
	t.Cleanup(func() {
		require.NoError(t, model.DB.Where("owner_id = ?", user.Id).Delete(&model.ModelDetectionRound{}).Error)
	})
	previousSecret := common.SessionSecret
	common.SessionSecret = "model-detection-test-session-secret"
	t.Cleanup(func() { common.SessionSecret = previousSecret })
	require.NoError(t, model.DB.Model(user).Update("role", common.RoleCommonUser).Error)
	require.NoError(t, model.LOG_DB.AutoMigrate(&model.Log{}))
	require.NoError(t, model.DB.Model(user).Updates(map[string]any{"quota": 1000000, "setting": `{"billing_preference":"wallet_only"}`}).Error)
	service.InitHttpClient()
	var calls atomic.Int32
	var fail atomic.Bool
	var revoke atomic.Bool
	var cancelOnDispatch atomic.Bool
	cancelRoundCtx, cancelRound := context.WithCancel(context.Background())
	t.Cleanup(cancelRound)
	var selectedChannelID int
	var failDrawing atomic.Bool
	var streamingCalls atomic.Int32
	streamGate := make(chan struct{})
	drawingReply := "```html\n" + `<!doctype html><html><head><title>Animation</title></head><body><svg width="800" height="450" viewBox="0 0 800 450" role="img"><title>Animation</title><rect width="40" height="50" fill="#226699"><animateTransform attributeName="transform" type="translate" from="0 0" to="400 0" dur="2000ms"/></rect></svg></body></html>` + "\n```"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if cancelOnDispatch.Load() {
			cancelRound()
		}
		if r.URL.Path == "/v1/responses" {
			if failDrawing.Swap(false) {
				w.WriteHeader(http.StatusBadGateway)
				_, _ = fmt.Fprint(w, `{"error":{"message":"service unavailable","type":"server_error"}}`)
				return
			}

			assert.Equal(t, "Bearer first", r.Header.Get("Authorization"))
			var request dto.OpenAIResponsesRequest
			require.NoError(t, common.DecodeJson(r.Body, &request))
			assert.Equal(t, "gpt-4o", request.Model)
			assert.True(t, request.IsStream(r))
			require.NotNil(t, request.MaxOutputTokens)
			assert.Equal(t, uint(16384), *request.MaxOutputTokens)
			prompt := string(request.Input)
			for _, preset := range drawingPresets {
				if !strings.Contains(prompt, preset.Prompt) {
					continue
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = fmt.Fprint(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_drawing\",\"model\":\"gpt-4o\",\"created_at\":1710000000}}\n\n")
				chunk, err := common.Marshal(gin.H{"type": "response.output_text.delta", "delta": drawingReply})
				require.NoError(t, err)
				_, _ = fmt.Fprintf(w, "data: %s\n\n", chunk)
				_, _ = fmt.Fprint(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"usage\":{\"input_tokens\":100,\"output_tokens\":100,\"total_tokens\":200}}}\n\ndata: [DONE]\n\n")
				return
			}
			require.FailNow(t, "drawing prompt did not reach the Responses upstream")
		}
		assert.Equal(t, "/v1/chat/completions", r.URL.Path)
		assert.Equal(t, "Bearer first", r.Header.Get("Authorization"))
		var request dto.GeneralOpenAIRequest
		require.NoError(t, common.DecodeJson(r.Body, &request))
		assert.Equal(t, "gpt-4o", request.Model)
		assert.Len(t, request.Messages, 1)
		if fail.Load() {
			w.WriteHeader(500)
			_, _ = fmt.Fprint(w, `{"error":{"message":"PRIVATE_UPSTREAM_DETAIL","type":"server_error"}}`)
			return
		}
		if revoke.Load() {
			assert.NoError(t, model.DB.Model(&model.Ability{}).Where("channel_id = ?", selectedChannelID).Update("enabled", false).Error)
		}
		if request.Stream != nil && *request.Stream {
			prompt := request.Messages[0].StringContent()
			for _, preset := range drawingPresets {
				if !strings.Contains(prompt, preset.Prompt) {
					continue
				}
				assert.Equal(t, preset.RequestPrompt(), prompt)
				assert.Equal(t, uint(16384), request.GetMaxTokens())
				w.Header().Set("Content-Type", "text/event-stream")
				chunk, err := common.Marshal(gin.H{"choices": []gin.H{{"index": 0, "delta": gin.H{"role": "assistant", "content": drawingReply}, "finish_reason": "stop"}}})
				require.NoError(t, err)
				_, _ = fmt.Fprintf(w, "data: %s\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":100,\"total_tokens\":200}}\n\ndata: [DONE]\n\n", chunk)
				return
			}
			assert.Equal(t, uint(4096), request.GetMaxTokens())
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"1 2\"}}]}\n\n")
			w.(http.Flusher).Flush()
			if streamingCalls.Add(1) == 3 {
				close(streamGate)
			}
			select {
			case <-streamGate:
			case <-r.Context().Done():
				return
			}
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\" 3\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":100,\"total_tokens\":200}}\n\ndata: [DONE]\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		reply := "1 2 3"
		if revoke.Load() {
			reply = detectionHoldoutNumbers
		}
		assert.Equal(t, uint(4096), request.GetMaxTokens())
		body, err := common.Marshal(gin.H{
			"id": "sample", "object": "chat.completion", "model": "gpt-4o",
			"choices": []gin.H{{"finish_reason": "stop", "message": gin.H{"role": "assistant", "content": reply}}},
			"usage":   gin.H{"prompt_tokens": 100, "completion_tokens": 100, "total_tokens": 200},
		})
		require.NoError(t, err)
		_, _ = w.Write(body)
	}))
	t.Cleanup(upstream.Close)
	mapping := `{"gpt-4o-detection":"gpt-4o"}`
	channel := &model.Channel{Name: "detection-test", Type: constant.ChannelTypeOpenAI, Status: common.ChannelStatusEnabled, Group: "default", Models: "gpt-4o-detection,text-embedding-3-small", Key: "first\nsecond", BaseURL: &upstream.URL, ModelMapping: &mapping,
		ChannelInfo: model.ChannelInfo{IsMultiKey: true, MultiKeySize: 2, MultiKeyMode: constant.MultiKeyModePolling, MultiKeyPollingIndex: 1}}
	require.NoError(t, model.DB.Create(channel).Error)
	selectedChannelID = channel.Id
	t.Cleanup(func() {
		require.NoError(t, model.LOG_DB.Where("user_id = ?", user.Id).Delete(&model.Log{}).Error)
		require.NoError(t, model.DB.Delete(channel).Error)
	})
	for _, name := range []string{"gpt-4o-detection", "text-embedding-3-small"} {
		require.NoError(t, model.DB.Create(&model.Ability{Group: "default", Model: name, ChannelId: channel.Id, Enabled: true}).Error)
	}
	t.Cleanup(func() {
		require.NoError(t, model.DB.Where("channel_id = ?", channel.Id).Delete(&model.Ability{}).Error)
		require.NoError(t, model.DB.Where("user_id = ?", user.Id).Delete(&model.UserSession{}).Error)
	})
	target := modelDetectionTarget{group: "default", model: "gpt-4o-detection", mapped: "gpt-4o", channel: channel, key: "first", keyIndex: 0}
	base, err := model.GetUserCache(user.Id)
	require.NoError(t, err)
	session, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "detection-test")
	require.NoError(t, err)
	engine := gin.New()
	engine.GET("/models", middleware.UserAuth(), ModelDetectionModels)
	engine.GET("/model-detection/keys", middleware.UserAuth(), ModelDetectionKeyOptions)
	engine.GET("/model-detection/key-models", middleware.UserAuth(), ModelDetectionKeyModels)
	engine.POST("/run", middleware.UserAuth(), StartModelDetection)
	engine.POST("/sample/rerun", middleware.UserAuth(), RerunModelDetectionSample)
	engine.POST("/challenges", middleware.UserAuth(), PreviewModelDetection)
	engine.POST("/verify", middleware.UserAuth(), VerifyModelDetection)
	engine.GET("/drawing/presets", middleware.UserAuth(), ModelDetectionDrawingPresets)
	engine.POST("/drawing/stop", middleware.UserAuth(), StopModelDetectionDrawing)
	engine.GET("/drawing/tasks", middleware.UserAuth(), DrawingTasks)
	engine.GET("/drawing/tasks/:id", middleware.UserAuth(), DrawingTasks)
	engine.GET("/drawing/tasks/:id/:resource", middleware.UserAuth(), DrawingTasks)
	engine.POST("/drawing/run", middleware.UserAuth(), StartModelDetectionDrawing)
	engine.GET("/history/:id", middleware.UserAuth(), GetModelDetectionHistoryDetail)
	engine.GET("/history/:id/artwork", middleware.UserAuth(), GetModelDetectionArtwork)
	requestAs := func(login *service.AuthBundle, method, path, body string, headers ...[2]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+login.AccessToken)
		req.Header.Set("X-Auth-Session", login.Session.SID)
		req.Header.Set("Content-Type", "application/json")
		for _, header := range headers {
			req.Header.Set(header[0], header[1])
		}
		response := httptest.NewRecorder()

		engine.ServeHTTP(response, req)
		return response
	}
	request := func(method, path, body string) *httptest.ResponseRecorder {
		return requestAs(session, method, path, body)
	}
	options := request(http.MethodGet, "/models?group=default", "")
	require.Equal(t, http.StatusOK, options.Code, options.Body.String())
	var listed struct {
		Data []string `json:"data"`
	}
	require.NoError(t, common.Unmarshal(options.Body.Bytes(), &listed))
	assert.Equal(t, []string{"gpt-4o-detection"}, listed.Data)

	optionTokens := make([]model.Token, 101)
	for i := range optionTokens {
		optionTokens[i] = model.Token{
			UserId: user.Id, Key: fmt.Sprintf("fingerprint-option-secret-%03d", i),
			Name: "Duplicate fingerprint key", Status: common.TokenStatusEnabled,
			ExpiredTime: -1, RemainQuota: 100,
		}
	}
	require.NoError(t, model.DB.Create(&optionTokens).Error)
	invalidOwnerToken := model.Token{UserId: user.Id + 1, Key: "fingerprint-option-secret-other-owner", Name: "Other owner", Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 100}
	invalidDisabledToken := model.Token{UserId: user.Id, Key: "fingerprint-option-secret-disabled", Name: "Disabled", Status: common.TokenStatusDisabled, RemainQuota: 100}
	invalidExpiredToken := model.Token{UserId: user.Id, Key: "fingerprint-option-secret-expired", Name: "Expired", Status: common.TokenStatusEnabled, ExpiredTime: common.GetTimestamp() - 1, RemainQuota: 100}
	invalidExhaustedToken := model.Token{UserId: user.Id, Key: "fingerprint-option-secret-exhausted", Name: "Exhausted", Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 0}
	invalidTokens := []model.Token{invalidOwnerToken, invalidDisabledToken, invalidExpiredToken, invalidExhaustedToken}
	require.NoError(t, model.DB.Create(&invalidTokens).Error)
	optionIDs := make([]int, 0, len(optionTokens)+4)
	for _, token := range optionTokens {
		optionIDs = append(optionIDs, token.Id)
	}
	for _, invalidToken := range []model.Token{invalidOwnerToken, invalidDisabledToken, invalidExpiredToken, invalidExhaustedToken} {
		optionIDs = append(optionIDs, invalidToken.Id)
	}
	t.Cleanup(func() { require.NoError(t, model.DB.Unscoped().Delete(&model.Token{}, "id IN ?", optionIDs).Error) })

	firstPage := request(http.MethodGet, "/model-detection/keys?p=1&page_size=100", "")
	require.Equal(t, http.StatusOK, firstPage.Code, firstPage.Body.String())
	var keyPage struct {
		Data struct {
			Total int                  `json:"total"`
			Items []detectionKeyOption `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(firstPage.Body.Bytes(), &keyPage))
	assert.Equal(t, 102, keyPage.Data.Total)
	assert.Len(t, keyPage.Data.Items, 100)
	assert.NotContains(t, firstPage.Body.String(), "fingerprint-option-secret-")
	assert.NotContains(t, firstPage.Body.String(), "Other owner")
	assert.NotContains(t, firstPage.Body.String(), "Disabled")
	assert.NotContains(t, firstPage.Body.String(), "Expired")
	assert.NotContains(t, firstPage.Body.String(), "Exhausted")
	assert.Equal(t, keyPage.Data.Items[0].Name, keyPage.Data.Items[1].Name)
	assert.NotEqual(t, keyPage.Data.Items[0].ID, keyPage.Data.Items[1].ID)
	secondPage := request(http.MethodGet, "/model-detection/keys?p=2&page_size=100", "")
	require.Equal(t, http.StatusOK, secondPage.Code, secondPage.Body.String())
	require.NoError(t, common.Unmarshal(secondPage.Body.Bytes(), &keyPage))
	assert.Equal(t, 102, keyPage.Data.Total)
	assert.Len(t, keyPage.Data.Items, 2)
	assert.NotContains(t, secondPage.Body.String(), "fingerprint-option-secret-")
	assert.NotEqual(t, keyPage.Data.Items[0].ID, keyPage.Data.Items[1].ID)

	affinitySetting := operation_setting.GetChannelAffinitySetting()
	originalAffinitySetting := *affinitySetting
	originalAffinitySetting.Rules = append([]operation_setting.ChannelAffinityRule(nil), affinitySetting.Rules...)
	t.Cleanup(func() { *affinitySetting = originalAffinitySetting })
	affinitySetting.Enabled = true
	affinitySetting.SwitchOnSuccess = false
	affinitySetting.Rules = append([]operation_setting.ChannelAffinityRule{{
		Name: "detection-options-test", ModelRegex: []string{"^gpt-4o-detection$"},
		PathRegex:   []string{"^/model-detection/key-models$"},
		KeySources:  []operation_setting.ChannelAffinityKeySource{{Type: "request_header", Key: "X-Detection-Affinity"}},
		SessionMode: "prefer", IncludeUsingGroup: true, IncludeModelName: true, IncludeRuleName: true,
	}}, affinitySetting.Rules...)
	affinityValue := "detection-options-affinity"
	affinityHeader := [2]string{"X-Detection-Affinity", affinityValue}
	affinityRequest := httptest.NewRequest(http.MethodGet, "/model-detection/key-models", nil)
	affinityRequest.Header.Set(affinityHeader[0], affinityHeader[1])
	affinityContext, _ := gin.CreateTestContext(httptest.NewRecorder())
	affinityContext.Request = affinityRequest
	_, found := service.GetPreferredChannelByAffinity(affinityContext, "gpt-4o-detection", "default")
	assert.False(t, found)
	service.RecordChannelAffinity(affinityContext, 987654321)
	keyModels := requestAs(session, http.MethodGet, fmt.Sprintf("/model-detection/key-models?token_id=%d", token.Id), "", affinityHeader)
	require.Equal(t, http.StatusOK, keyModels.Code, keyModels.Body.String())
	var keyModelOptions struct {
		Data []string `json:"data"`
	}
	require.NoError(t, common.Unmarshal(keyModels.Body.Bytes(), &keyModelOptions))
	assert.Equal(t, []string{"gpt-4o-detection"}, keyModelOptions.Data)
	assert.Zero(t, calls.Load(), "enumerating key models must not call the upstream")
	affinityCheckRequest := httptest.NewRequest(http.MethodGet, "/model-detection/key-models", nil)
	affinityCheckRequest.Header.Set(affinityHeader[0], affinityHeader[1])
	affinityCheckContext, _ := gin.CreateTestContext(httptest.NewRecorder())
	affinityCheckContext.Request = affinityCheckRequest
	preferredID, found := service.GetPreferredChannelByAffinity(affinityCheckContext, "gpt-4o-detection", "default")
	assert.True(t, found, "enumerating key models must not clear channel affinity")
	assert.Equal(t, 987654321, preferredID)
	service.ClearCurrentChannelAffinityCache(affinityCheckContext)
	limitedToken := model.Token{
		UserId: user.Id, Key: "fingerprint-limited-models", Name: "Limited fingerprint key",
		Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 100,
		ModelLimitsEnabled: true, ModelLimits: "gpt-4o-detection",
	}
	require.NoError(t, model.DB.Create(&limitedToken).Error)
	optionIDs = append(optionIDs, limitedToken.Id)
	limitedModels := request(http.MethodGet, fmt.Sprintf("/model-detection/key-models?token_id=%d", limitedToken.Id), "")
	require.Equal(t, http.StatusOK, limitedModels.Code, limitedModels.Body.String())
	require.NoError(t, common.Unmarshal(limitedModels.Body.Bytes(), &keyModelOptions))
	assert.Equal(t, []string{"gpt-4o-detection"}, keyModelOptions.Data)
	require.NoError(t, model.DB.Model(&limitedToken).Update("model_limits", "other-model").Error)
	blockedModels := request(http.MethodGet, fmt.Sprintf("/model-detection/key-models?token_id=%d", limitedToken.Id), "")
	require.Equal(t, http.StatusOK, blockedModels.Code, blockedModels.Body.String())
	require.NoError(t, common.Unmarshal(blockedModels.Body.Bytes(), &keyModelOptions))
	assert.Empty(t, keyModelOptions.Data)
	assert.Zero(t, calls.Load(), "enumerating key models must not call the upstream")
	invalidKeyModels := request(http.MethodGet, fmt.Sprintf("/model-detection/key-models?token_id=%d", invalidTokens[0].Id), "")
	assert.Equal(t, http.StatusForbidden, invalidKeyModels.Code)
	for _, invalidToken := range []model.Token{invalidTokens[1], invalidTokens[2], invalidTokens[3]} {
		response := request(http.MethodGet, fmt.Sprintf("/model-detection/key-models?token_id=%d", invalidToken.Id), "")
		assert.Equal(t, http.StatusForbidden, response.Code)
	}

	preview := request(http.MethodPost, "/challenges", "")
	require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
	var previewResponse struct {
		Data struct {
			Preview    string            `json:"preview"`
			Challenges []lmfpd.Challenge `json:"challenges"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(preview.Body.Bytes(), &previewResponse))
	require.Len(t, previewResponse.Data.Challenges, 3)
	require.Zero(t, calls.Load())
	runInput := detectionRunInput{TokenID: token.Id, Model: "gpt-4o-detection", Preview: previewResponse.Data.Preview, Options: detectionOptions{Auto: true, Relaxed: true}}
	incompatiblePriority := int64(1_000_000)
	incompatibleChannel := &model.Channel{
		Name: "detection-incompatible-priority", Type: constant.ChannelTypeAnthropic,
		Status: common.ChannelStatusEnabled, Group: "default", Models: "gpt-4o-detection",
		Key: "incompatible-test-key", Priority: &incompatiblePriority,
	}
	require.NoError(t, model.DB.Create(incompatibleChannel).Error)
	require.NoError(t, incompatibleChannel.AddAbilities(model.DB))
	model.InitChannelCache()
	incompatibleBody, err := common.Marshal(runInput)
	require.NoError(t, err)
	incompatibleResponse := request(http.MethodPost, "/run", string(incompatibleBody))
	assert.Equal(t, http.StatusForbidden, incompatibleResponse.Code, incompatibleResponse.Body.String())
	assert.Zero(t, calls.Load(), "an incompatible normally selected channel must not fall back to another target")
	require.NoError(t, model.DB.Where("channel_id = ?", incompatibleChannel.Id).Delete(&model.Ability{}).Error)
	require.NoError(t, model.DB.Delete(incompatibleChannel).Error)
	model.InitChannelCache()
	for _, modelName := range []string{"missing-model", "text-embedding-3-small"} {
		invalid := runInput
		invalid.Model = modelName
		body, err := common.Marshal(invalid)
		require.NoError(t, err)
		assert.Equal(t, http.StatusForbidden, request(http.MethodPost, "/run", string(body)).Code)
	}
	bad := runInput
	bad.Preview += "x"
	badBody, err := common.Marshal(bad)
	require.NoError(t, err)
	assert.Equal(t, http.StatusBadRequest, request(http.MethodPost, "/run", string(badBody)).Code)
	require.Zero(t, calls.Load())
	inputBytes, err := common.Marshal(runInput)
	require.NoError(t, err)
	input := string(inputBytes)

	round := request(http.MethodPost, "/run", input)
	require.Equal(t, http.StatusOK, round.Code, round.Body.String())
	assert.Equal(t, "text/event-stream; charset=utf-8", round.Header().Get("Content-Type"))
	assert.NotContains(t, round.Body.String(), token.Key)
	assert.NotContains(t, round.Body.String(), `"binding"`)
	assert.NotContains(t, round.Body.String(), fmt.Sprintf(`"token_id":%d`, token.Id))
	var events []detectionSampleEvent
	var report detectionReport
	for frame := range strings.SplitSeq(strings.TrimSpace(round.Body.String()), "\n\n") {
		header, data, found := strings.Cut(frame, "\ndata: ")
		require.True(t, found, frame)
		switch header {
		case "event: sample":
			var sample detectionSampleEvent
			require.NoError(t, common.UnmarshalJsonStr(data, &sample))
			events = append(events, sample)
		case "event: report":
			require.NoError(t, common.UnmarshalJsonStr(data, &report))
		default:
			t.Fatalf("unexpected detection event: %s", header)
		}
	}
	require.Len(t, events, 9)
	assert.Len(t, map[string]struct{}{events[0].Prompt: {}, events[1].Prompt: {}, events[2].Prompt: {}}, 3)
	for i := range 3 {
		queued, running, returned := events[i], events[3+2*i], events[4+2*i]
		assert.Equal(t, []string{"queued", "running", "returned"}, []string{queued.State, running.State, returned.State})
		assert.Equal(t, []int{i + 1, i + 1, i + 1}, []int{queued.Index, running.Index, returned.Index})
		assert.Equal(t, previewResponse.Data.Challenges[i].Prompt, queued.Prompt)
		assert.Equal(t, queued.Prompt, running.Prompt)
		assert.Equal(t, queued.Prompt, returned.Prompt)
		assert.Equal(t, queued.Expected, returned.Expected)
		assert.Equal(t, "1 2 3", returned.Reply)
		assert.Equal(t, 3, returned.Parsed)
	}
	assert.Equal(t, "no_samples", report.Status)
	assert.True(t, report.EvidenceInsufficient)
	assert.Equal(t, modeldetection.ReferenceRevision, report.Revision)
	persistedRound, err := model.GetOwnedModelDetectionRound(context.Background(), report.RoundID, user.Id)
	require.NoError(t, err)
	var boundSnapshot detectionSnapshot
	require.NoError(t, common.UnmarshalJsonStr(string(persistedRound.Snapshot), &boundSnapshot))
	require.NotNil(t, boundSnapshot.Binding)
	assert.Equal(t, token.Id, boundSnapshot.Binding.TokenID)
	assert.Equal(t, channel.Id, boundSnapshot.Binding.ChannelID)
	assert.Equal(t, 0, boundSnapshot.Binding.ChannelKeyIndex)
	publicRound := request(http.MethodGet, "/history/"+report.RoundID, "")
	require.Equal(t, http.StatusOK, publicRound.Code)
	assert.NotContains(t, publicRound.Body.String(), `"binding"`)
	assert.NotContains(t, publicRound.Body.String(), fmt.Sprintf(`"token_id":%d`, token.Id))
	var after model.User
	var afterToken model.Token
	require.NoError(t, model.DB.First(&after, user.Id).Error)
	require.NoError(t, model.DB.First(&afterToken, token.Id).Error)
	assert.Less(t, after.Quota, 1000000)
	assert.Equal(t, token.Id, afterToken.Id)
	assert.Equal(t, 3, int(calls.Load()))
	fail.Store(true)
	result := runModelDetectionSample(context.Background(), base, nil, &target, "Return integers", detectionSampleOptions{})
	assert.Equal(t, detectionUpstreamError, result.failure)
	assert.Empty(t, result.reply)
	require.NoError(t, model.DB.First(&after, user.Id).Error)
	// Failed requests refund their reservation and never retry another key.
	var logs []model.Log
	require.NoError(t, model.LOG_DB.Where("user_id = ?", user.Id).Find(&logs).Error)
	charged := 0
	for _, entry := range logs {
		if entry.Type == model.LogTypeConsume {
			charged += entry.Quota
			assert.Equal(t, token.Id, entry.TokenId)
			assert.NotContains(t, entry.Content, token.Key)
		}
		assert.NotContains(t, entry.Content, "PRIVATE_UPSTREAM_DETAIL")
		for _, event := range events {
			assert.NotContains(t, entry.Content, event.Prompt)
			if event.Reply != "" {
				assert.NotContains(t, entry.Content, event.Reply)
			}
		}
	}
	require.Eventually(t, func() bool {
		return model.DB.First(&after, user.Id).Error == nil && after.Quota == 1000000-charged
	}, time.Second, time.Millisecond)
	assert.Equal(t, 4, int(calls.Load()))
	var stored model.Channel
	require.NoError(t, model.DB.First(&stored, channel.Id).Error)
	assert.Equal(t, common.ChannelStatusEnabled, stored.Status)
	assert.Equal(t, 1, stored.ChannelInfo.MultiKeyPollingIndex)

	fail.Store(false)
	require.NoError(t, model.DB.Model(user).Update("quota", 0).Error)
	exhausted := request(http.MethodPost, "/run", input)
	require.Equal(t, http.StatusOK, exhausted.Code)
	assert.Contains(t, exhausted.Body.String(), `"state":"failed"`)
	assert.Equal(t, 3, strings.Count(exhausted.Body.String(), `"failure":"insufficient_quota"`))
	assert.Equal(t, int32(4), calls.Load())

	require.NoError(t, model.DB.Model(user).Update("quota", 1000000).Error)
	revoke.Store(true)
	revoked := request(http.MethodPost, "/run", input)
	require.Equal(t, http.StatusOK, revoked.Code)
	_, reportData, hasReport := strings.Cut(revoked.Body.String(), "event: report\ndata: ")
	require.True(t, hasReport)
	var partialReport detectionReport
	require.NoError(t, common.UnmarshalJsonStr(strings.TrimSpace(reportData), &partialReport))
	require.Equal(t, "partial", partialReport.Status)
	require.NotEmpty(t, partialReport.Candidates)
	persisted := request(http.MethodGet, "/history/"+partialReport.RoundID, "")
	require.Equal(t, http.StatusOK, persisted.Code)
	assert.Contains(t, persisted.Body.String(), `"status":"partial"`)
	assert.Contains(t, persisted.Body.String(), modeldetection.ReferenceRevision)
	assert.NotContains(t, persisted.Body.String(), detectionHoldoutNumbers)
	assert.Equal(t, 2, strings.Count(revoked.Body.String(), `"failure":"target_unavailable"`))
	assert.Equal(t, int32(5), calls.Load())

	revoke.Store(false)
	require.NoError(t, model.DB.Model(&model.Ability{}).Where("channel_id = ?", channel.Id).Update("enabled", true).Error)
	cancelled := httptest.NewRecorder()
	cancelRequest := httptest.NewRequest(http.MethodPost, "/run", strings.NewReader(input)).WithContext(cancelRoundCtx)
	cancelRequest.Header.Set("Authorization", "Bearer "+session.AccessToken)
	cancelRequest.Header.Set("X-Auth-Session", session.Session.SID)
	cancelRequest.Header.Set("Content-Type", "application/json")
	cancelOnDispatch.Store(true)
	engine.ServeHTTP(cancelled, cancelRequest)
	assert.Equal(t, int32(6), calls.Load())
	assert.NotContains(t, cancelled.Body.String(), "event: report")

	cancelOnDispatch.Store(false)
	runInput.Options = detectionOptions{Stream: true, Parallel: true, Relaxed: true}
	parallelBody, err := common.Marshal(runInput)
	require.NoError(t, err)
	streamed := request(http.MethodPost, "/run", string(parallelBody))
	require.Equal(t, http.StatusOK, streamed.Code, streamed.Body.String())
	require.EqualValues(t, 3, streamingCalls.Load())
	assert.EqualValues(t, 9, calls.Load())
	assert.Contains(t, streamed.Body.String(), "event: complete")
	assert.NotContains(t, streamed.Body.String(), "event: report")
	var evidence []detectionEvidence
	partial := make(map[int]bool)
	for frame := range strings.SplitSeq(streamed.Body.String(), "\n\n") {
		data, ok := strings.CutPrefix(frame, "event: sample\ndata: ")
		if !ok {
			continue
		}
		var sample detectionSampleEvent
		require.NoError(t, common.UnmarshalJsonStr(data, &sample))
		if sample.State == "running" && sample.Reply == "1 2" {
			partial[sample.Index] = true
		}
		if sample.State == "returned" {
			assert.True(t, partial[sample.Index])
			assert.Equal(t, "1 2 3", sample.Reply)
			evidence = append(evidence, detectionEvidence{Index: sample.Index, Reply: sample.Reply, Proof: sample.Proof})
		}
	}
	require.Len(t, evidence, 3, streamed.Body.String())
	verifyBody := gin.H{"group": "default", "model": runInput.Model, "preview": runInput.Preview, "relaxed": true, "evidence": evidence}
	payload, err := common.Marshal(verifyBody)
	require.NoError(t, err)
	secondSession, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "detection-second-session")
	require.NoError(t, err)
	unbound := requestAs(secondSession, http.MethodPost, "/verify", string(payload))
	assert.Equal(t, http.StatusBadRequest, unbound.Code)
	assert.Contains(t, unbound.Body.String(), `"code":"invalid_preview"`)
	roundID, _, found := strings.Cut(evidence[0].Proof, ".")
	require.True(t, found)
	mixed := append([]detectionEvidence(nil), evidence...)
	otherRound := strings.Repeat("a", 32)
	if otherRound == roundID {
		otherRound = strings.Repeat("b", 32)
	}
	identity, err := service.ParseAccessToken(session.AccessToken)
	require.NoError(t, err)
	mixed[1].Proof = otherRound + "." + detectionEvidenceProof(identity, runInput, otherRound, mixed[1].Index, mixed[1].Reply)
	verifyBody["evidence"] = mixed
	mixedPayload, err := common.Marshal(verifyBody)
	require.NoError(t, err)
	mixedResult := request(http.MethodPost, "/verify", string(mixedPayload))
	assert.Equal(t, http.StatusBadRequest, mixedResult.Code)
	assert.Contains(t, mixedResult.Body.String(), `"code":"invalid_evidence"`)
	verifyBody["evidence"] = evidence
	pending, err := model.GetOwnedModelDetectionRound(t.Context(), roundID, user.Id)
	require.NoError(t, err)
	assert.Equal(t, model.DetectionAwaiting, pending.Result)
	verifyUntil := pending.VerifyUntil
	require.NoError(t, model.DB.Model(&pending).Update("verify_until", time.Now().Unix()-1).Error)
	expired := request(http.MethodPost, "/verify", string(payload))
	assert.Equal(t, http.StatusBadRequest, expired.Code)
	assert.Contains(t, expired.Body.String(), `"code":"invalid_evidence"`)
	require.NoError(t, model.DB.Model(&pending).Update("verify_until", verifyUntil).Error)
	verified := request(http.MethodPost, "/verify", string(payload))
	require.Equal(t, http.StatusOK, verified.Code, verified.Body.String())
	assert.Contains(t, verified.Body.String(), `"status":"no_samples"`)
	assert.JSONEq(t, verified.Body.String(), request(http.MethodPost, "/verify", string(payload)).Body.String())
	storedRounds, err := model.ListModelDetectionRounds(context.Background(), model.ModelDetectionFilter{OwnerID: user.Id}, model.ModelDetectionCursor{}, 20)
	require.NoError(t, err)
	require.Len(t, storedRounds, 5)
	var executions []string
	for _, stored := range storedRounds {
		executions = append(executions, stored.Execution)
		detail, err := model.GetModelDetectionRound(context.Background(), stored.ID)
		require.NoError(t, err)
		for _, challenge := range previewResponse.Data.Challenges {
			assert.NotContains(t, detail.Snapshot, challenge.Prompt)
		}
		assert.NotContains(t, detail.Snapshot, `"reply"`)
		assert.NotContains(t, detail.Snapshot, `"proof"`)
	}
	assert.ElementsMatch(t, []string{model.DetectionCompleted, model.DetectionFailed, model.DetectionCompleted, model.DetectionCancelled, model.DetectionCompleted}, executions)
	evidence[0].Reply += " 99"
	payload, err = common.Marshal(verifyBody)
	require.NoError(t, err)
	assert.Equal(t, http.StatusBadRequest, request(http.MethodPost, "/verify", string(payload)).Code)
	assert.EqualValues(t, 9, calls.Load(), "verification must only score existing replies")

	presets := request(http.MethodGet, "/drawing/presets", "")
	require.Equal(t, http.StatusOK, presets.Code)
	assert.Contains(t, presets.Body.String(), `"id":"flamingo-bike"`)
	var presetEnvelope struct {
		Data []struct {
			ID            string `json:"id"`
			RequestPrompt string `json:"request_prompt"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(presets.Body.Bytes(), &presetEnvelope))
	require.Len(t, presetEnvelope.Data, 4)
	assert.Equal(t, "flamingo-bike", presetEnvelope.Data[0].ID)
	for i, preset := range drawingPresets {
		assert.Equal(t, preset.RequestPrompt(), presetEnvelope.Data[i].RequestPrompt)
		assert.Contains(t, presetEnvelope.Data[i].RequestPrompt, preset.Title)
		for _, check := range preset.Requirements() {
			assert.Contains(t, presetEnvelope.Data[i].RequestPrompt, check)
		}
	}
	for _, body := range []string{
		`{"token_id":0,"model":"gpt-4o-detection","preset":"flamingo-bike"}`,
		fmt.Sprintf(`{"token_id":%d,"model":"text-embedding-3-small","preset":"flamingo-bike"}`, token.Id),
		fmt.Sprintf(`{"token_id":%d,"model":"gpt-4o-detection","preset":"unknown"}`, token.Id),
		fmt.Sprintf(`{"token_id":%d,"model":"gpt-4o-detection","preset":"flamingo-bike","prompt":"injected"}`, token.Id),
		fmt.Sprintf(`{"token_id":%d,"model":"gpt-4o-detection","preset":"flamingo-bike","source":"site_poll"}`, token.Id),
		`{"group":"default","model":"gpt-4o-detection","preset":"flamingo-bike"}`,
	} {
		assert.GreaterOrEqual(t, request(http.MethodPost, "/drawing/run", body).Code, 400)
	}
	assert.Equal(t, http.StatusForbidden, request(http.MethodPost, "/drawing/run", fmt.Sprintf(`{"token_id":%d,"model":"gpt-4o-detection","preset":"flamingo-bike"}`, invalidTokens[0].Id)).Code)
	assert.EqualValues(t, 9, calls.Load())
	var beforeDrawing model.User
	require.NoError(t, model.DB.First(&beforeDrawing, user.Id).Error)
	drawingRequest := fmt.Sprintf(`{"token_id":%d,"model":"gpt-4o-detection","preset":"flamingo-bike"}`, token.Id)
	readDrawingID := func(res *httptest.ResponseRecorder) string {
		require.Equal(t, http.StatusOK, res.Code, res.Body.String())
		var envelope struct {
			Data struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &envelope))
		require.Len(t, envelope.Data.ID, 32)
		t.Cleanup(func() {
			require.NoError(t, model.DB.Delete(&model.ModelDetectionArtwork{}, "round_id = ?", envelope.Data.ID).Error)
		})
		return envelope.Data.ID
	}
	waitDrawing := func(id string) *httptest.ResponseRecorder {
		for range 500 {
			res := request(http.MethodGet, "/history/"+id, "")
			if !strings.Contains(res.Body.String(), `"execution":"running"`) {
				return res
			}
			time.Sleep(10 * time.Millisecond)
		}
		return request(http.MethodGet, "/history/"+id, "")
	}
	submit := func(body string) *httptest.ResponseRecorder {
		return requestAs(session, http.MethodPost, "/drawing/run", body, [2]string{"Idempotency-Key", "deduplicate"})
	}
	artID := readDrawingID(submit(drawingRequest))
	assert.Equal(t, artID, readDrawingID(submit(drawingRequest)))
	assert.Equal(t, http.StatusConflict, submit(strings.Replace(drawingRequest, "flamingo-bike", "solar-eclipse", 1)).Code)
	legacyGIF := []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")
	require.NoError(t, model.DB.Create(&model.ModelDetectionArtwork{RoundID: artID, PNG: legacyGIF}).Error)
	waitDrawing(artID)
	status := request(http.MethodGet, "/drawing/tasks/"+artID, "")
	assert.Contains(t, status.Body.String(), `"stage":"completed"`)
	assert.NotContains(t, status.Body.String(), "<svg")
	assert.NotContains(t, status.Body.String(), "token_id")
	code := request(http.MethodGet, "/drawing/tasks/"+artID+"/code?download=true", "")
	assert.Equal(t, featuredMarkup(drawingReply), code.Body.String())
	artResponse := request(http.MethodGet, "/history/"+artID+"/artwork", "")
	require.Equal(t, http.StatusOK, artResponse.Code)
	assert.Equal(t, "image/gif", artResponse.Header().Get("Content-Type"))
	assert.Equal(t, legacyGIF, artResponse.Body.Bytes())
	detail := request(http.MethodGet, "/history/"+artID, "").Body.String()
	assert.Contains(t, detail, `"result":"html"`)
	var savedDrawing struct {
		Data struct {
			Snapshot detectionSnapshot `json:"snapshot"`
		} `json:"data"`
	}
	require.NoError(t, common.UnmarshalJsonStr(detail, &savedDrawing))
	assert.Equal(t, presetEnvelope.Data[0].RequestPrompt, savedDrawing.Data.Snapshot.Prompt)
	htmlArtID := readDrawingID(request(http.MethodPost, "/drawing/run", drawingRequest))
	htmlDetail := waitDrawing(htmlArtID)
	require.Equal(t, http.StatusOK, htmlDetail.Code, htmlDetail.Body.String())
	assert.Contains(t, htmlDetail.Body.String(), `"result":"html"`)
	var savedHTML struct {
		Data struct {
			Snapshot detectionSnapshot `json:"snapshot"`
		} `json:"data"`
	}
	require.NoError(t, common.UnmarshalJsonStr(htmlDetail.Body.String(), &savedHTML))
	assert.Equal(t, featuredMarkup(drawingReply), savedHTML.Data.Snapshot.Reply)
	storedDrawing, err := model.GetModelDetectionRound(t.Context(), htmlArtID)
	require.NoError(t, err)
	assert.Contains(t, storedDrawing.Snapshot, `"source":"manual"`)
	assert.NotContains(t, htmlDetail.Body.String(), `"source"`)
	assert.NotContains(t, htmlDetail.Body.String(), `"has_artwork":false`)
	assert.NotContains(t, htmlDetail.Body.String(), "Drawing is unavailable.")
	assert.Equal(t, http.StatusNotFound, request(http.MethodGet, "/history/"+htmlArtID+"/artwork", "").Code)
	var afterDrawing model.User
	require.NoError(t, model.DB.First(&afterDrawing, user.Id).Error)
	assert.Equal(t, 2000, beforeDrawing.Quota-afterDrawing.Quota)
	assert.EqualValues(t, 11, calls.Load())
	activeDetectionRounds.Store(user.Id, struct{}{})
	queuedID := readDrawingID(request(http.MethodPost, "/drawing/run", drawingRequest))
	activeDetectionRounds.Delete(user.Id)
	assert.Contains(t, request(http.MethodGet, "/drawing/tasks/"+queuedID, "").Body.String(), `"stage":"queued"`)
	require.NoError(t, model.DB.Model(token).Update("status", common.TokenStatusDisabled).Error)
	require.NoError(t, dispatchDrawings(t.Context(), time.Now()))
	assert.Contains(t, request(http.MethodGet, "/drawing/tasks/"+queuedID, "").Body.String(), "target_unavailable")
	require.NoError(t, model.DB.Model(token).Update("status", common.TokenStatusEnabled).Error)
	assert.EqualValues(t, 11, calls.Load())

	previousRateLimit := setting.ModelRequestRateLimitEnabled
	previousGroupLimits := setting.ModelRequestRateLimitGroup2JSONString()
	t.Cleanup(func() {
		setting.ModelRequestRateLimitEnabled = previousRateLimit
		require.NoError(t, setting.UpdateModelRequestRateLimitGroupByJSONString(previousGroupLimits))
	})
	setting.ModelRequestRateLimitEnabled = true
	require.NoError(t, setting.UpdateModelRequestRateLimitGroupByJSONString(`{"default":[1,1]}`))
	waitDrawing(readDrawingID(request(http.MethodPost, "/drawing/run", drawingRequest)))
	limitedID := readDrawingID(request(http.MethodPost, "/drawing/run", drawingRequest))
	limitedDetail := waitDrawing(limitedID)
	require.Equal(t, http.StatusOK, limitedDetail.Code)
	assert.Contains(t, limitedDetail.Body.String(), `"execution":"failed"`)
	assert.Contains(t, limitedDetail.Body.String(), `"failure":"rate_limited"`)
	assert.EqualValues(t, 12, calls.Load())
	require.NoError(t, model.DB.First(&afterDrawing, user.Id).Error)
	assert.Equal(t, 3000, beforeDrawing.Quota-afterDrawing.Quota)

	setting.ModelRequestRateLimitEnabled = false
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.SystemTask{}, &model.SystemTaskLock{}, &model.AuthFlow{}, &model.TwoFA{}, &model.PasskeyCredential{}))
	common.OptionMapRWMutex.Lock()
	if common.OptionMap == nil {
		common.OptionMap = make(map[string]string)
	}
	oldPolling := common.OptionMap[model.ModelDetectionSettingsOption]
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[model.ModelDetectionSettingsOption] = oldPolling
		common.OptionMapRWMutex.Unlock()
		require.NoError(t, model.DB.Where(&model.Option{Key: model.ModelDetectionSettingsOption}).Delete(&model.Option{}).Error)
	})
	selected := []model.ModelDetectionTarget{{TargetGroup: "default", TargetModel: "gpt-4o-detection"}}
	settings := model.ModelDetectionSettings{Display: &selected, Poll: selected, Enabled: true, IntervalMinutes: 15}
	data, err := common.Marshal(settings)
	require.NoError(t, err)
	engine.GET("/settings", middleware.AdminAuth(), GetModelDetectionSettings)
	engine.PUT("/settings", middleware.AdminAuth(), UpdateModelDetectionSettings)
	assert.Equal(t, http.StatusForbidden, request(http.MethodGet, "/settings", "").Code)
	assert.Equal(t, http.StatusForbidden, request(http.MethodPut, "/settings", string(data)).Code)
	admin := *user
	admin.Id, admin.Username, admin.AffCode, admin.Role = 0, "detection-admin", "polr", common.RoleAdminUser
	admin.Password, err = common.Password2Hash("test-only-password-for-detection")
	require.NoError(t, err)
	previousPasswordLogin := common.PasswordLoginEnabled
	common.PasswordLoginEnabled = true
	t.Cleanup(func() { common.PasswordLoginEnabled = previousPasswordLogin })
	require.NoError(t, model.LOG_DB.AutoMigrate(&model.AuditLog{}))
	require.NoError(t, model.DB.Create(&admin).Error)
	t.Cleanup(func() {
		require.NoError(t, model.DB.Where("user_id = ?", admin.Id).Delete(&model.AuthFlow{}).Error)
		require.NoError(t, model.DB.Where("user_id = ?", admin.Id).Delete(&model.UserSession{}).Error)
		require.NoError(t, model.DB.Where("owner_id = ?", admin.Id).Delete(&model.ModelDetectionRound{}).Error)
		require.NoError(t, model.DB.Unscoped().Delete(&admin).Error)
	})
	adminSession, err := service.CreateLoginSession(admin.Id, "password", "127.0.0.1", "polling-test")
	require.NoError(t, err)
	for _, suffix := range []string{"", "/code", "/code?download=true"} {
		assert.Equal(t, http.StatusNotFound, requestAs(adminSession, http.MethodGet, "/drawing/tasks/"+artID+suffix, "").Code)
	}
	assert.Equal(t, http.StatusNotFound, requestAs(adminSession, http.MethodPost, "/drawing/stop", `{"id":"`+artID+`"}`).Code)
	assert.NotContains(t, requestAs(adminSession, http.MethodGet, "/drawing/tasks", "").Body.String(), artID)
	t.Run("settings follow the current group registry", func(t *testing.T) {
		originalRatios := ratio_setting.GroupRatio2JSONString()
		t.Cleanup(func() { require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(originalRatios)) })
		retired := model.Ability{Group: "retired-detection", Model: "legacy-model", ChannelId: selectedChannelID, Enabled: true}
		require.NoError(t, model.DB.Create(&retired).Error)
		t.Cleanup(func() { require.NoError(t, model.DB.Delete(&retired).Error) })
		getTargets := func() []model.ModelDetectionTarget {
			t.Helper()
			req := httptest.NewRequest(http.MethodGet, "/settings", nil)
			req.Header.Set("Authorization", "Bearer "+adminSession.AccessToken)
			req.Header.Set("X-Auth-Session", adminSession.Session.SID)
			res := httptest.NewRecorder()
			engine.ServeHTTP(res, req)
			require.Equal(t, http.StatusOK, res.Code, res.Body.String())
			var response struct {
				Data struct {
					Targets []model.ModelDetectionTarget `json:"targets"`
				} `json:"data"`
			}
			require.NoError(t, common.Unmarshal(res.Body.Bytes(), &response))
			return response.Data.Targets
		}
		retiredTarget := model.ModelDetectionTarget{TargetGroup: retired.Group, TargetModel: retired.Model}
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"retired-detection":1}`))
		assert.Contains(t, getTargets(), retiredTarget)
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1}`))
		targets := getTargets()
		assert.Contains(t, targets, selected[0])
		assert.NotContains(t, targets, retiredTarget)
	})
	adminIdentity, err := service.ParseAccessToken(adminSession.AccessToken)
	require.NoError(t, err)
	writeSettings := func(body []byte, proof string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, "/settings", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+adminSession.AccessToken)
		req.Header.Set("X-Auth-Session", adminSession.Session.SID)
		req.Header.Set("X-Security-Proof", proof)
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		return res
	}
	assert.Contains(t, writeSettings(data, "").Body.String(), "SECURITY_PROOF_REQUIRED")
	spoofed := append(bytes.Clone(data[:len(data)-1]), []byte(`,"polling_admin_id":123}`)...)
	assert.Equal(t, http.StatusBadRequest, writeSettings(spoofed, "").Code)
	proof := issueSecurityEnrollmentProof(t, adminIdentity, service.VerificationOperation{Scope: service.VerificationScopeDetectionPolling, Context: data}, service.VerificationMethodPassword)
	changed := settings
	changed.IntervalMinutes = 16
	changedData, err := common.Marshal(changed)
	require.NoError(t, err)
	assert.Contains(t, writeSettings(changedData, proof).Body.String(), "SECURITY_PROOF_CONTEXT_MISMATCH")
	saved := writeSettings(data, proof)
	require.Equal(t, http.StatusOK, saved.Code, saved.Body.String())
	assert.Contains(t, writeSettings(data, proof).Body.String(), "SECURITY_PROOF_CONSUMED")
	assert.Equal(t, 15*time.Minute, (modelDetectionPollHandler{}).Interval())
	runPoll := func() model.SystemTaskStatus {
		task, err := model.CreateSystemTask(model.SystemTaskTypeModelDetection, nil, nil)
		require.NoError(t, err)
		t.Cleanup(func() { require.NoError(t, model.DB.Delete(&model.SystemTask{}, task.ID).Error) })
		claimed, ok, err := model.ClaimSystemTask(task.ID, task.Type, "poll-test", time.Now().Add(time.Minute).Unix())
		require.NoError(t, err)
		require.True(t, ok)
		(modelDetectionPollHandler{}).Run(t.Context(), claimed, "poll-test")
		result, err := model.GetSystemTaskByTaskID(task.TaskID)
		require.NoError(t, err)
		return result.Status
	}
	assert.Equal(t, model.SystemTaskStatusSucceeded, runPoll())
	assert.EqualValues(t, 16, calls.Load())
	var afterPoll model.User
	require.NoError(t, model.DB.First(&afterPoll, user.Id).Error)
	assert.Equal(t, afterDrawing.Quota, afterPoll.Quota)
	var chargedAdmin model.User
	require.NoError(t, model.DB.First(&chargedAdmin, admin.Id).Error)
	assert.Equal(t, 4000, admin.Quota-chargedAdmin.Quota)
	var reports, works int64
	require.NoError(t, model.DB.Model(&model.ModelDetectionRound{}).Where("owner_id = ? AND kind = ? AND execution = ?", admin.Id, model.DetectionFingerprint, model.DetectionCompleted).Count(&reports).Error)
	require.NoError(t, model.DB.Model(&model.ModelDetectionRound{}).Where("owner_id = ? AND kind = ? AND has_artwork = ?", admin.Id, model.DetectionDrawing, true).Count(&works).Error)
	assert.EqualValues(t, 1, reports)
	assert.EqualValues(t, 1, works)
	t.Cleanup(func() {
		require.NoError(t, model.DB.Where("round_id IN (?)", model.DB.Model(&model.ModelDetectionRound{}).Select("id").Where("owner_id = ?", admin.Id)).Delete(&model.ModelDetectionArtwork{}).Error)
	})
	assert.Equal(t, model.SystemTaskStatusSucceeded, runPoll())
	assert.EqualValues(t, 20, calls.Load())
	var drawings []model.ModelDetectionRound
	require.NoError(t, model.DB.Where("owner_id = ? AND kind = ?", admin.Id, model.DetectionDrawing).Find(&drawings).Error)
	require.Len(t, drawings, 2)
	for _, round := range drawings {
		assert.Contains(t, string(round.Snapshot), `"source":"site_poll"`)
	}
	assert.ElementsMatch(t, []string{"flamingo-bike", "solar-eclipse"}, []string{drawings[0].PresetID, drawings[1].PresetID})
	failDrawing.Store(true)
	assert.Equal(t, model.SystemTaskStatusSucceeded, runPoll())
	assert.EqualValues(t, 25, calls.Load(), "only site drawings retry upstream failures once")
	small := model.DefaultDrawingSettings()
	small.MaxBytes = 128
	require.NoError(t, model.SaveDrawingOption(t.Context(), model.DrawingSettingsOption, model.DefaultDrawingSettings(), small))
	assert.Equal(t, model.SystemTaskStatusFailed, runPoll())
	assert.EqualValues(t, 29, calls.Load(), "a local size cutoff must not be retried")
	require.NoError(t, model.SaveDrawingOption(t.Context(), model.DrawingSettingsOption, small, model.DefaultDrawingSettings()))
	require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", admin.Id).Update("role", common.RoleCommonUser).Error)
	assert.Equal(t, model.SystemTaskStatusFailed, runPoll())
	assert.EqualValues(t, 29, calls.Load(), "revoked administrator")
	require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", admin.Id).Update("role", admin.Role).Error)
	settings.Enabled = false
	data, err = common.Marshal(settings)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, writeSettings(data, "").Code)
	assert.False(t, (modelDetectionPollHandler{}).Enabled())
	assert.Equal(t, model.SystemTaskStatusFailed, runPoll())
	assert.EqualValues(t, 29, calls.Load())

	resampleBody, err := common.Marshal(gin.H{
		"group": "default", "model": runInput.Model, "preview": runInput.Preview,
		"index": 1, "relaxed": true, "round_id": report.RoundID,
	})
	require.NoError(t, err)
	resampled := request(http.MethodPost, "/sample/rerun", string(resampleBody))
	require.Equal(t, http.StatusOK, resampled.Code, resampled.Body.String())
	assert.EqualValues(t, 30, calls.Load(), "resampling must dispatch exactly one request")
	assert.NotContains(t, resampled.Body.String(), token.Key)
	assert.NotContains(t, resampled.Body.String(), `"binding"`)
	var resampledRound model.ModelDetectionRound
	require.NoError(t, model.DB.First(&resampledRound, "id = ?", report.RoundID).Error)
	var resampledSnapshot detectionSnapshot
	require.NoError(t, common.UnmarshalJsonStr(string(resampledRound.Snapshot), &resampledSnapshot))
	require.NotNil(t, resampledSnapshot.Binding)
	assert.Equal(t, token.Id, resampledSnapshot.Binding.TokenID)
	assert.Equal(t, channel.Id, resampledSnapshot.Binding.ChannelID)
	assert.Equal(t, 0, resampledSnapshot.Binding.ChannelKeyIndex)
	var resampleLogs []model.Log
	require.NoError(t, model.LOG_DB.Where("user_id = ? AND type = ?", user.Id, model.LogTypeConsume).Find(&resampleLogs).Error)
	require.NotEmpty(t, resampleLogs)
	assert.Equal(t, token.Id, resampleLogs[len(resampleLogs)-1].TokenId)
	assert.NotContains(t, resampleLogs[len(resampleLogs)-1].Content, token.Key)

	callsBeforeDeniedResamples := calls.Load()
	foreignOwner := requestAs(adminSession, http.MethodPost, "/sample/rerun", string(resampleBody))
	assert.NotEqual(t, http.StatusOK, foreignOwner.Code)
	assert.NotContains(t, foreignOwner.Body.String(), token.Key)
	assert.NotContains(t, foreignOwner.Body.String(), `"binding"`)
	assert.Equal(t, callsBeforeDeniedResamples, calls.Load())

	replacementKeyBody, err := common.Marshal(gin.H{
		"group": "default", "model": runInput.Model, "preview": runInput.Preview,
		"index": 1, "relaxed": true, "round_id": report.RoundID, "token_id": limitedToken.Id,
	})
	require.NoError(t, err)
	replacementKey := request(http.MethodPost, "/sample/rerun", string(replacementKeyBody))
	assert.Equal(t, http.StatusBadRequest, replacementKey.Code)
	assert.Equal(t, callsBeforeDeniedResamples, calls.Load())

	legacySnapshot := resampledSnapshot
	legacySnapshot.Binding = nil
	legacyBytes, err := common.Marshal(legacySnapshot)
	require.NoError(t, err)
	legacyRound := resampledRound
	legacyRound.ID = strings.Repeat("c", 32)
	legacyRound.Snapshot = model.LongText(legacyBytes)
	require.NoError(t, model.CreateModelDetectionRound(t.Context(), &legacyRound))
	legacyBody, err := common.Marshal(gin.H{
		"group": "default", "model": runInput.Model, "preview": runInput.Preview,
		"index": 1, "relaxed": true, "round_id": legacyRound.ID,
	})
	require.NoError(t, err)
	legacy := request(http.MethodPost, "/sample/rerun", string(legacyBody))
	assert.Equal(t, http.StatusBadRequest, legacy.Code)
	assert.Equal(t, callsBeforeDeniedResamples, calls.Load())

	require.NoError(t, model.DB.Model(&token).Updates(map[string]any{
		"model_limits_enabled": true, "model_limits": "other-model",
	}).Error)
	revokedPermission := request(http.MethodPost, "/sample/rerun", string(resampleBody))
	assert.Equal(t, http.StatusForbidden, revokedPermission.Code)
	assert.NotContains(t, revokedPermission.Body.String(), token.Key)
	assert.NotContains(t, revokedPermission.Body.String(), `"binding"`)
	assert.Equal(t, callsBeforeDeniedResamples, calls.Load())
	require.NoError(t, model.DB.Model(&token).Updates(map[string]any{
		"model_limits_enabled": false, "model_limits": "",
	}).Error)

	require.NoError(t, model.DB.Model(channel).Update("status", common.ChannelStatusManuallyDisabled).Error)
	disabledTarget := request(http.MethodPost, "/sample/rerun", string(resampleBody))
	assert.Equal(t, http.StatusForbidden, disabledTarget.Code)
	assert.Equal(t, callsBeforeDeniedResamples, calls.Load())
	require.NoError(t, model.DB.Model(channel).Update("status", common.ChannelStatusEnabled).Error)
}

func TestModelDetectionArtworkValidation(t *testing.T) {
	const opening = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">`
	for _, tc := range []struct{ name, svg string }{
		{"exceeds input limit", opening + strings.Repeat(" ", artwork.InputLimit) + `</svg>`},
		{"exceeds node limit", opening + strings.Repeat(`<rect width="1" height="1"/>`, 384) + `</svg>`},
		{"outside allowed elements", opening + `<title>Caption</title><rect width="4" height="4"/></svg>`},
		{"outside allowed attributes", opening + `<rect width="4" height="4" class="custom"/></svg>`},
		{"disallowed external references", opening + `<rect width="4" height="4" fill="url(https://example.invalid/gradient)"/></svg>`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data, err := artwork.Render(t.Context(), tc.svg)
			require.ErrorIs(t, err, artwork.ErrInvalidSVG)
			assert.Empty(t, data)
		})
	}

	t.Run("renders animated artwork with clipping and reused local shapes", func(t *testing.T) {
		const reply = `<html><body><svg viewBox="0 0 800 450">
<defs><clipPath id="viewport"><rect width="800" height="450"/></clipPath>
<circle id="wheel" r="20" fill="#224466"/></defs>
<g clip-path="url(#viewport)"><use href="#wheel" x="30" y="100"/>
<use href="#wheel" x="95" y="100"/>
<animateTransform attributeName="transform" type="translate" from="0 0" to="650 0" dur="2s" repeatCount="indefinite"/>
</g></svg></body></html>`
		data, err := artwork.RenderAnimation(t.Context(), reply)
		require.NoError(t, err)
		frames, err := gif.DecodeAll(bytes.NewReader(data))
		require.NoError(t, err)
		require.Greater(t, len(frames.Image), 1)
		assert.NotEqual(t, frames.Image[0].Pix, frames.Image[len(frames.Image)-1].Pix)
	})

	for _, tc := range []struct{ name, svg, diagnostic string }{
		{"multiple SVGs in a wrapper", `<div><svg></svg><svg></svg></div>`, "svg_multiple_roots"},
		{"active SVG content", `<svg viewBox="0 0 800 450"><script>PRIVATE_CONTENT</script><rect width="40" height="50"/></svg>`, "svg_active_content"},
		{"CSS animation", `<svg viewBox="0 0 800 450"><style>.PRIVATE_CONTENT { animation: move 2s infinite }</style><rect width="40" height="50"/></svg>`, "svg_embedded_style"},
		{"external image in an SVG", `<svg viewBox="0 0 800 450"><image href="https://example.invalid/PRIVATE_CONTENT"/></svg>`, "svg_image"},
		{"unbounded viewBox", `<svg viewBox="0 0 100000 450"><rect width="40" height="50"/></svg>`, "svg_viewport"},
		{"unsupported animation options", `<svg viewBox="0 0 800 450"><rect width="40" height="50"><animateTransform attributeName="transform" type="translate" from="0" to="20" dur="2s" begin="PRIVATE_CONTENT"/></rect></svg>`, "svg_motion_options"},
		{"inline CSS", `<svg viewBox="0 0 800 450"><rect width="40" height="50" style="fill:PRIVATE_CONTENT"/></svg>`, "svg_inline_style"},
		{"external shape reference", `<svg viewBox="0 0 800 450"><use href="https://example.invalid/PRIVATE_CONTENT#shape"/></svg>`, "svg_unsupported_attribute"},
		{"recursive shape reference", `<svg viewBox="0 0 800 450"><g id="group"><use href="#group"/></g></svg>`, "svg_invalid_reference"},
		{"nested clipping reference", `<svg viewBox="0 0 800 450"><defs><clipPath id="clip"><rect width="10" height="10" clip-path="url(#clip)"/></clipPath></defs><rect width="10" height="10" clip-path="url(#clip)"/></svg>`, "svg_clip_nesting"},
		{"missing local shape target", `<svg viewBox="0 0 800 450"><use href="#missing"/></svg>`, "svg_invalid_reference"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data, err := artwork.RenderAnimation(t.Context(), tc.svg)
			require.ErrorIs(t, err, artwork.ErrInvalidSVG)
			assert.ErrorContains(t, err, tc.diagnostic)
			assert.NotContains(t, err.Error(), "PRIVATE_CONTENT")
			assert.Empty(t, data)
		})
	}
}

func TestModelDetectionAnonymousHistory(t *testing.T) {
	for input, want := range map[string]string{"rising": "r***g", "小明": "小***", "张": "***", "": "", "张三丰": "张***丰"} {
		assert.Equal(t, want, model.MaskDetectionAuthor(input))
	}
	user, _ := setupResponsesWSRequestTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserSession{}, &model.ModelDetectionRound{}, &model.DrawingJob{}, &model.DrawingChunk{}, &model.FeaturedArtwork{}, &model.ModelDetectionArtwork{}))
	secret := common.SessionSecret
	common.SessionSecret = "model-detection-history-test-secret"
	t.Cleanup(func() { common.SessionSecret = secret })
	other := *user
	other.Id = 0
	other.Username = "second-history-reader"
	other.AffCode = "hist"
	other.Role = common.RoleCommonUser
	require.NoError(t, model.DB.Create(&other).Error)
	t.Cleanup(func() { require.NoError(t, model.DB.Unscoped().Delete(&other).Error) })
	admin := other
	admin.Id, admin.Username, admin.AffCode, admin.Role = 0, "history-admin", "hadm", common.RoleAdminUser
	require.NoError(t, model.DB.Create(&admin).Error)
	t.Cleanup(func() { require.NoError(t, model.DB.Unscoped().Delete(&admin).Error) })
	sessions := make([]*service.AuthBundle, 3)
	for i, id := range []int{user.Id, other.Id, admin.Id} {
		var err error
		sessions[i], err = service.CreateLoginSession(id, "password", "127.0.0.1", "history-test")
		require.NoError(t, err)
		t.Cleanup(func() { require.NoError(t, model.DB.Where("user_id = ?", id).Delete(&model.UserSession{}).Error) })
	}
	ctx := t.Context()
	now := time.Now().Unix()
	makeRound := func(i int, owner int, group string, kind string, timestamp int64) model.ModelDetectionRound {
		round := model.ModelDetectionRound{ID: fmt.Sprintf("219cc2b2fa%022x", i), OwnerID: owner, TargetGroup: group, TargetModel: "test-model", Kind: kind, CreatedAt: timestamp, Deadline: now + 100, Execution: model.DetectionRunning}
		require.NoError(t, model.CreateModelDetectionRound(ctx, &round))
		t.Cleanup(func() {
			require.NoError(t, model.DB.Delete(&model.ModelDetectionArtwork{}, "round_id = ?", round.ID).Error)
			require.NoError(t, model.DB.Delete(&model.ModelDetectionRound{}, "id = ?", round.ID).Error)
		})
		return round
	}
	finish := func(round model.ModelDetectionRound, state string, report bool, png []byte) {
		round.Execution, round.EndedAt, round.HasReport = state, now, report
		round.Snapshot = `{"version":1,"owner_id":123,"proof":"PRIVATE_PROOF","reply":"PRIVATE_REPLY","samples":[{"index":1,"parsed":60,"prompt":"PRIVATE_PROMPT"}]}`
		if report {
			round.Snapshot = `{"version":1,"report":{"used":3,"candidates":[{"display_name":"Reference A","probability":0.8}]}}`
		}
		changed, err := model.FinishModelDetectionRound(ctx, round, png)
		require.NoError(t, err)
		require.True(t, changed)
		changed, err = model.FinishModelDetectionRound(ctx, round, png)
		require.NoError(t, err)
		assert.False(t, changed)
	}
	first := makeRound(1, user.Id, "history-a", model.DetectionFingerprint, now-8*86400)
	finish(first, model.DetectionCompleted, true, nil)
	for i := 2; i <= 50; i++ {
		finish(makeRound(i, user.Id, "history-a", model.DetectionFingerprint, now), model.DetectionCompleted, false, nil)
	}
	for i := 100; i < 125; i++ {
		finish(makeRound(i, user.Id, "history-a", model.DetectionDrawing, now), model.DetectionCompleted, false, nil)
	}
	failed := makeRound(51, other.Id, "history-a", model.DetectionFingerprint, now)
	finish(failed, model.DetectionFailed, false, nil)
	drawing := makeRound(52, other.Id, "history-b", model.DetectionDrawing, now)
	png := append([]byte("\x89PNG\r\n\x1a\n"), "fixture bytes"...)
	finish(drawing, model.DetectionCompleted, false, png)
	expired := makeRound(54, other.Id, "history-b", model.DetectionDrawing, now-31*86400)
	finish(expired, model.DetectionCompleted, false, png)
	deleted, err := model.DeleteExpiredDetectionArtworks(ctx, now-30*86400)
	require.NoError(t, err)
	assert.EqualValues(t, 1, deleted)
	expiredDetail, err := model.GetModelDetectionRound(ctx, expired.ID)
	require.NoError(t, err)
	assert.False(t, expiredDetail.HasArtwork)
	assert.Empty(t, expiredDetail.Snapshot)
	interrupted := makeRound(53, other.Id, "history-b", model.DetectionDrawing, now)
	require.NoError(t, model.DB.Model(&interrupted).Update("deadline", now-1).Error)
	automatic := makeRound(55, admin.Id, "history-b", model.DetectionDrawing, now)
	automatic.Execution, automatic.EndedAt, automatic.Result = model.DetectionCompleted, now, "html"
	automatic.Snapshot = `{"version":2,"source":"site_poll","reply":"<html>art</html>","binding":{"channel_id":42}}`
	automatic.HasArtwork = true
	changed, err := model.FinishModelDetectionRound(ctx, automatic, nil)
	require.NoError(t, err)
	require.True(t, changed)
	engine := gin.New()
	engine.Use(middleware.UserAuth())
	engine.GET("/history", ListModelDetectionHistory)
	engine.GET("/overview", GetModelDetectionOverview)
	engine.GET("/history/:id", GetModelDetectionHistoryDetail)
	engine.GET("/history/:id/artwork", GetModelDetectionArtwork)
	read := func(path string, session *service.AuthBundle) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if session != nil {
			req.Header.Set("Authorization", "Bearer "+session.AccessToken)
			req.Header.Set("X-Auth-Session", session.Session.SID)
		}
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		return res
	}
	for _, path := range []string{"/history?kind=fingerprint", "/overview", "/history/" + first.ID, "/history/" + drawing.ID + "/artwork"} {
		assert.Equal(t, http.StatusUnauthorized, read(path, nil).Code)
	}
	path := "/history?kind=fingerprint&group=history-a&limit=1"
	left, right := read(path, sessions[0]), read(path, sessions[1])
	require.Equal(t, http.StatusOK, left.Code, left.Body.String())
	require.Equal(t, http.StatusOK, right.Code, right.Body.String())
	// The same global result is personalized only by ownership.
	assert.Contains(t, left.Body.String(), failed.ID)
	assert.Contains(t, left.Body.String(), `"author":"s***r"`)
	assert.NotContains(t, left.Body.String(), other.Username)
	assert.NotContains(t, left.Body.String(), `"mine":true`)
	assert.Contains(t, right.Body.String(), `"mine":true`)
	assert.Contains(t, right.Body.String(), failed.ID)
	assert.JSONEq(t, left.Body.String(), read(path+"&scope=all", sessions[0]).Body.String())
	assert.JSONEq(t, right.Body.String(), read(path+"&scope=all", sessions[1]).Body.String())
	var page struct {
		Data struct {
			Items []model.ModelDetectionSummary `json:"items"`
			Next  string                        `json:"next"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(left.Body.Bytes(), &page))
	require.Len(t, page.Data.Items, 1)
	assert.Equal(t, failed.ID, page.Data.Items[0].ID)
	require.NotEmpty(t, page.Data.Next)
	assert.NotContains(t, read(path+"&scope=mine", sessions[0]).Body.String(), failed.ID)
	assert.Contains(t, read(path+"&scope=mine", sessions[1]).Body.String(), failed.ID)
	assert.Equal(t, http.StatusBadRequest, read(path+"&owner_id=1", sessions[1]).Code)
	// Only the report and safe summaries are shared.
	detail := read("/history/"+first.ID, sessions[0])
	require.Equal(t, http.StatusOK, detail.Code, detail.Body.String())
	for _, forbidden := range []string{"owner_id", "PRIVATE_PROOF", "PRIVATE_REPLY", "PRIVATE_PROMPT", "channel_id"} {
		assert.NotContains(t, detail.Body.String(), forbidden)
	}
	assert.Contains(t, read("/history/"+first.ID, sessions[1]).Body.String(), "Reference A")
	assert.NotContains(t, read("/history/"+failed.ID, sessions[0]).Body.String(), "PRIVATE_")
	assert.NotContains(t, read("/history/"+drawing.ID, sessions[0]).Body.String(), "PRIVATE_REPLY")
	poll := read("/history/"+automatic.ID, sessions[0]).Body.String()
	assert.Contains(t, poll, "art")
	assert.NotContains(t, poll, admin.Username)
	assert.Contains(t, poll, `"system":true`)
	assert.NotContains(t, poll, "channel_id")
	assert.NotContains(t, read("/history?kind=drawing&scope=mine", sessions[2]).Body.String(), automatic.ID)
	assert.Contains(t, read("/history/"+expired.ID, sessions[0]).Body.String(), `"has_artwork":false`)
	legacy := read("/history/"+drawing.ID, sessions[1])
	require.Equal(t, http.StatusOK, legacy.Code)
	assert.Contains(t, legacy.Body.String(), `"version":1`)
	assert.NotContains(t, legacy.Body.String(), `"source"`)
	image := read("/history/"+drawing.ID+"/artwork", sessions[1])
	assert.Equal(t, http.StatusOK, image.Code)
	assert.Equal(t, "image/png", image.Header().Get("Content-Type"))
	assert.Equal(t, png, image.Body.Bytes())
	assert.Equal(t, png, read("/history/"+drawing.ID+"/artwork", sessions[0]).Body.Bytes())
	assert.Contains(t, read("/history/"+interrupted.ID, sessions[1]).Body.String(), `"execution":"interrupted"`)
	assert.Equal(t, http.StatusOK, read("/history/"+interrupted.ID, sessions[0]).Code)
	// Lanes include all owners, including requests in the same second.
	overview := read("/overview?limit=1", sessions[0])
	require.Equal(t, http.StatusOK, overview.Code, overview.Body.String())
	for _, field := range []string{`"rankings"`, `"polling"`, `"interval_minutes"`} {
		assert.NotContains(t, overview.Body.String(), field)
	}
	for _, field := range []string{`"items"`, `"groups"`, `"since"`, `"until"`} {
		assert.Contains(t, overview.Body.String(), field)
	}
	assert.NotContains(t, overview.Body.String(), "PRIVATE_REPLY")
	var cards struct {
		Data struct {
			Items []model.ModelDetectionTargetOverview `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(overview.Body.Bytes(), &cards))
	require.Len(t, cards.Data.Items, 1)
	card := cards.Data.Items[0]
	require.Len(t, card.Fingerprint, 20)
	assert.Equal(t, fmt.Sprintf("219cc2b2fa%022x", 32), card.Fingerprint[0].ID)
	assert.Equal(t, fmt.Sprintf("219cc2b2fa%022x", 51), card.Fingerprint[19].ID)
	require.Len(t, card.Drawing, 20)
	assert.Equal(t, fmt.Sprintf("219cc2b2fa%022x", 105), card.Drawing[0].ID)
	assert.Equal(t, fmt.Sprintf("219cc2b2fa%022x", 124), card.Drawing[19].ID)
	require.NotNil(t, card.Report)
	assert.Equal(t, first.ID, card.Report.ID)
	assert.Equal(t, model.ModelDetectionStats{Fingerprint: 50, Drawing: 25, Total: 75, Completed: 74, Failed: 1}, card.Stats)
	assert.NotContains(t, read("/overview?limit=1", sessions[1]).Body.String(), "Reference A")
	for _, viewer := range sessions {
		assert.Contains(t, read("/overview?limit=1", viewer).Body.String(), failed.ID)
	}
	assert.Contains(t, read("/history/"+failed.ID, sessions[1]).Body.String(), `"newer":""`)
	assert.Contains(t, read("/history/"+failed.ID, sessions[1]).Body.String(), fmt.Sprintf(`"older":"219cc2b2fa%022x"`, 50))
	assert.Contains(t, read("/history/"+first.ID, sessions[1]).Body.String(), `"older":""`)
	assert.Contains(t, read("/history/"+failed.ID+"?kind=fingerprint&scope=mine", sessions[1]).Body.String(), `"older":""`)
	assert.Contains(t, read(path+"&cursor="+page.Data.Next, sessions[0]).Body.String(), fmt.Sprintf("219cc2b2fa%022x", 50))
	assert.Contains(t, read("/overview?search=TEST-M&limit=1", sessions[2]).Body.String(), "history-b")
	assert.NotContains(t, read("/overview?search=%25", sessions[2]).Body.String(), "history-b")
	missing := model.ModelDetectionSummary{OwnerID: 9999999}
	require.NoError(t, model.AttributeDetections(ctx, user.Id, &missing))
	assert.Empty(t, missing.Author)
	display := []model.ModelDetectionTarget{{TargetGroup: "history-new", TargetModel: "unprobed"}}
	config, err := common.Marshal(model.ModelDetectionSettings{Display: &display, IntervalMinutes: 20})
	require.NoError(t, err)
	common.OptionMapRWMutex.Lock()
	previous := common.OptionMap
	common.OptionMap = map[string]string{model.ModelDetectionSettingsOption: string(config)}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previous
		common.OptionMapRWMutex.Unlock()
	})
	var visible struct {
		Data struct {
			Groups []model.ModelDetectionOverviewTotals `json:"groups"`
			Items  []model.ModelDetectionTargetOverview `json:"items"`
		} `json:"data"`
	}
	for _, viewer := range sessions {
		response := read("/overview?limit=1", viewer)
		require.Equal(t, http.StatusOK, response.Code)
		require.NoError(t, common.Unmarshal(response.Body.Bytes(), &visible))
		require.Len(t, visible.Data.Items, 1)
		assert.Equal(t, "unprobed", visible.Data.Items[0].TargetModel)
		require.Len(t, visible.Data.Groups, 1)
		assert.Equal(t, "history-new", visible.Data.Groups[0].Group)
	}
	_, err = model.RevokeUserSession(admin.Id, sessions[2].Session.SID, "test")
	require.NoError(t, err)
	for _, path := range []string{"/overview", "/history?kind=drawing", "/history/" + first.ID, "/history/" + drawing.ID + "/artwork"} {
		assert.Equal(t, http.StatusUnauthorized, read(path, sessions[2]).Code)
	}
}

func TestModelDetectionRelaxedReplyWaitsForCompleteNumber(t *testing.T) {
	text, capped := capDetectionReply("1 2", 2, false)
	assert.False(t, capped)
	assert.Equal(t, "1 2", text)
	text, capped = capDetectionReply("1 23 4", 2, false)
	assert.True(t, capped)
	assert.Equal(t, "1 23", text)
}

func TestModelDetectionInputAndRoundExclusion(t *testing.T) {
	engine := gin.New()
	engine.POST("/run", func(c *gin.Context) {
		c.Set("id", 1)
		c.Set("session_id", "test")
		c.Set("auth_version", int64(1))
		c.Set("session_version", int64(1))
	}, StartModelDetection)
	for _, body := range []string{
		`{}`,
		`{"group":"default"}`,
		`{"group":"default","model":"gpt-4o","api_key":"secret"}`,
		`{"group":"default","model":"gpt-4o","endpoint":"external"}`,
		`{"group":"default","model":"gpt-4o","channel_id":42}`,
		`{"group":"default","model":"gpt-4o","prompt":"injected"}`,
		`{"group":"default","model":"gpt-4o","reply":"injected"}`,
		`{"group":1,"model":"gpt-4o"}`,
		`{"group":"default","model":"gpt-4o"} {}`,
	} {
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, httptest.NewRequest("POST", "/run", strings.NewReader(body)))
		assert.Equal(t, http.StatusBadRequest, response.Code, body)
	}
	response := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(response)
	c.Request = httptest.NewRequest("GET", "/models?group=default", nil)
	ModelDetectionModels(c)
	assert.Equal(t, http.StatusUnauthorized, response.Code)
	release, status := acquireDetectionRound(context.Background(), 994411, detectionRoundTimeout)
	require.NotNil(t, release)
	require.Zero(t, status)
	second, status := acquireDetectionRound(context.Background(), 994411, detectionRoundTimeout)
	assert.Nil(t, second)
	assert.Equal(t, http.StatusConflict, status)
	release()
	release, status = acquireDetectionRound(context.Background(), 994411, detectionRoundTimeout)
	require.NotNil(t, release)
	assert.Zero(t, status)
	release()
}

// Pinned upstream MIT holdout sample, gpt-5.4 group-2 probe-1.
const detectionHoldoutNumbers = "247, 319, 84, 356, 142, 271, 198, 65, 333, 117, 289, 154, 302, 91, 214, 348, 126, 275, 183, 58, 321, 169, 295, 104, 236, 341, 149, 287, 72, 311, 191, 134, 264, 99, 327, 176, 251, 61, 307, 145, 282, 109, 223, 338, 157, 293, 86, 316, 204, 131, 273, 67, 325, 188, 244, 113, 299, 152, 335, 95, 218, 284, 124, 343, 179, 266, 78, 314, 197, 138, 258, 102, 329, 163, 291, 54, 305, 147, 239, 119, 350, 186, 278, 88, 322, 171, 296, 107, 227, 340, 156, 281, 74, 312, 193, 132, 269, 97, 331, 181, 246, 115, 303, 151, 337, 83, 216, 286, 128, 345, 174, 261, 69, 318, 201, 141, 255, 105, 324, 167, 292, 56, 309, 144, 233, 121, 352, 184, 276, 89, 320, 173, 297, 111, 229, 339, 158, 283, 76, 313, 195, 136, 267, 101, 330, 178, 242, 114, 301, 153, 336, 81, 219, 288, 127, 344, 172, 263, 71, 317, 199, 139, 257, 103, 326, 164, 294, 57, 308, 146, 234, 123, 351, 187, 277, 87, 323, 168, 298, 108, 225, 342, 159, 280, 73, 310, 192, 133, 268, 98, 332, 182, 241, 116, 304, 148, 334, 82, 217, 285, 129, 346, 175, 262, 68, 315, 202, 143, 256, 106, 328, 166, 290, 59, 306, 150, 232, 122, 349, 185, 274, 85, 355, 170, 300, 112, 228, 347, 160, 279, 77, 354, 194, 135, 265, 100, 353, 177, 243, 118, 260, 155, 250, 79, 231, 270, 125, 345, 162, 240, 93, 215, 296, 130, 337, 180, 253, 64, 324, 196, 140, 259, 110, 287, 165, 235, 92, 343, 120, 272, 53, 319, 190, 137, 245, 94, 329, 161, 226, 80, 352, 203, 146, 283, 96, 338, 189, 252, 66"

func TestModelDetectionLocalBankAnalysis(t *testing.T) {
	detector, err := modeldetection.Load()
	require.NoError(t, err)
	challenges, err := lmfpd.GenerateChallenges(3)
	require.NoError(t, err)
	require.Len(t, challenges, 3)
	assert.NotEqual(t, challenges[0].Prompt, challenges[1].Prompt)
	numbers := detectionHoldoutNumbers
	for count := 1; count <= 3; count++ {
		outputs := make([]lmfpd.Output, count)
		for i := range outputs {
			outputs[i] = lmfpd.Output{Text: numbers, ExpectedCount: 294}
		}
		analysis, err := detector.Analyze(outputs, false)
		require.NoError(t, err)
		require.NotNil(t, analysis)
		assert.Equal(t, count, analysis.UsedOutputs)
		assert.True(t, analysis.Evidence.Insufficient)
		assert.NotEmpty(t, analysis.Results)
	}
	set := detectionChallengeSet{Challenges: []lmfpd.Challenge{
		{ExpectedCount: 294}, {ExpectedCount: 294}, {ExpectedCount: 294},
	}}
	input := detectionRunInput{Options: detectionOptions{Relaxed: true}}
	full := scoreDetection(detector, input, set, [3]string{numbers, numbers, numbers})
	require.Equal(t, "scored", full.Status)
	require.Greater(t, len(full.Candidates), 8)
	var total float64
	for _, candidate := range full.Candidates {
		require.NotNil(t, candidate.Probability)
		total += *candidate.Probability
	}
	assert.InDelta(t, 1, total, 1e-9)
	partial := scoreDetection(detector, input, set, [3]string{numbers})
	require.Equal(t, "partial", partial.Status)
	require.NotEmpty(t, partial.Candidates)
	assert.Nil(t, partial.Candidates[0].Probability)

	_, err = detector.Analyze(nil, false)
	assert.Error(t, err)
}

func TestModelDetectionDrawingPresetDatabase(t *testing.T) {
	disableDetectionTestMetrics(t)
	db, dialect := openTaskDialectDatabase(t, &model.Option{}, &model.User{}, &model.UserSession{}, &model.ModelDetectionRound{}, &model.DrawingJob{}, &model.DrawingChunk{}, &model.FeaturedArtwork{}, &model.Token{}, &model.Channel{}, &model.Ability{}, &model.Log{}, &model.SystemTask{})
	// Audit writes intentionally use the physical log table name.
	require.NoError(t, db.Table("audit_logs").AutoMigrate(&model.AuditLog{}))
	t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable("audit_logs")) })
	oldDB, oldLogDB := model.DB, model.LOG_DB
	oldDialect, oldLogDialect := common.MainDatabaseType(), common.LogDatabaseType()
	oldRedis, oldCache, oldSecret := common.RedisEnabled, common.MemoryCacheEnabled, common.SessionSecret
	oldMaster := common.IsMasterNode
	t.Setenv("LOG_SQL_DSN", "")
	model.DB = db
	common.SetMainDatabaseType(dialect)
	// Configure dialect-specific quoting (including the relay token key) using
	// the real shared-log initialization, without migrating unrelated tables.
	common.IsMasterNode = false
	require.NoError(t, model.InitLogDB())
	common.IsMasterNode = oldMaster
	common.RedisEnabled, common.MemoryCacheEnabled, common.SessionSecret = false, false, "drawing-preset-database-test-secret"
	common.OptionMapRWMutex.Lock()
	oldOptions := common.OptionMap
	common.OptionMap = make(map[string]string)
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		model.DB = oldDB
		common.SetMainDatabaseType(oldDialect)
		common.IsMasterNode = false
		require.NoError(t, model.InitLogDB())
		common.IsMasterNode = oldMaster
		model.LOG_DB = oldLogDB
		common.SetLogDatabaseType(oldLogDialect)
		common.RedisEnabled, common.MemoryCacheEnabled, common.SessionSecret = oldRedis, oldCache, oldSecret
		common.OptionMapRWMutex.Lock()
		common.OptionMap = oldOptions
		common.OptionMapRWMutex.Unlock()
	})
	require.NoError(t, i18n.Init())
	viewer := model.User{Username: "drawing-preset-viewer", AffCode: "prst", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", Quota: 1000000, Setting: `{"billing_preference":"wallet_only"}`}
	require.NoError(t, db.Create(&viewer).Error)
	viewerSession, err := service.CreateLoginSession(viewer.Id, "password", "127.0.0.1", "drawing-presets")
	require.NoError(t, err)
	const publicPath = "/api/user/model-detection/drawing/presets"
	const managePath = "/api/option/model-detection/drawing/presets"
	const runPath = "/api/user/model-detection/drawing/run"
	engine := gin.New()
	engine.GET(publicPath, middleware.UserAuth(), ModelDetectionDrawingPresets)
	engine.POST(runPath, middleware.UserAuth(), StartModelDetectionDrawing)
	engine.GET("/history/:id", middleware.UserAuth(), GetModelDetectionHistoryDetail)
	const executionPath = "/api/option/model-detection/drawing/execution"
	engine.GET(executionPath, middleware.AdminAuth(), DrawingExecutionSettings)
	engine.PUT(executionPath, middleware.AdminAuth(), DrawingExecutionSettings)
	engine.GET(managePath, middleware.AdminAuth(), GetModelDetectionDrawingPresets)
	engine.PUT(managePath, middleware.AdminAuth(), UpdateModelDetectionDrawingPresets)
	engine.GET("/api/option/", middleware.RootAuth(), GetOptions)
	engine.PUT("/api/option/", middleware.RootAuth(), UpdateOption)
	request := func(method, path, body, access, sid, origin, contentType string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "https://gateway.example"+path, strings.NewReader(body))
		if access != "" {
			req.Header.Set("Authorization", "Bearer "+access)
			req.Header.Set("X-Auth-Session", sid)
		}
		if path == executionPath {
			req.Header.Set("If-Match", model.DrawingVersion(model.DefaultDrawingSettings()))
		}
		req.Header.Set("Content-Type", contentType)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		return res
	}
	res := request(http.MethodGet, publicPath, "", viewerSession.AccessToken, viewerSession.Session.SID, "", "")
	require.Equal(t, http.StatusOK, res.Code, res.Body.String())
	var public struct {
		Data []struct {
			ID, Version, Title string
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(res.Body.Bytes(), &public))
	require.Len(t, public.Data, 4)
	assert.Equal(t, "flamingo-bike", public.Data[0].ID)
	assert.Equal(t, "2", public.Data[0].Version)
	assert.Equal(t, "Flamingos on a tandem bicycle", public.Data[0].Title)

	admin := model.User{Username: "drawing-preset-admin", AffCode: "prad", Role: common.RoleAdminUser, Status: common.UserStatusEnabled}
	require.NoError(t, db.Create(&admin).Error)
	adminSession, err := service.CreateLoginSession(admin.Id, "password", "127.0.0.1", "drawing-presets")
	require.NoError(t, err)
	root := model.User{Username: "drawing-preset-root", AffCode: "prrt", Role: common.RoleRootUser, Status: common.UserStatusEnabled}
	require.NoError(t, db.Create(&root).Error)
	rootSession, err := service.CreateLoginSession(root.Id, "password", "127.0.0.1", "drawing-presets")
	require.NoError(t, err)
	managed := func(res *httptest.ResponseRecorder) []model.ModelDetectionDrawingPreset {
		t.Helper()
		require.Equal(t, http.StatusOK, res.Code, res.Body.String())
		var envelope struct {
			Success bool `json:"success"`
			Data    struct {
				Presets []model.ModelDetectionDrawingPreset `json:"presets"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &envelope))
		require.True(t, envelope.Success, res.Body.String())
		return envelope.Data.Presets
	}
	encode := func(value any) string {
		t.Helper()
		data, err := common.Marshal(value)
		require.NoError(t, err)
		return string(data)
	}
	editable := func(presets []model.ModelDetectionDrawingPreset) []drawingPresetInput {
		inputs := make([]drawingPresetInput, 0, len(presets))
		for _, preset := range presets {
			inputs = append(inputs, drawingPresetInput{preset.DrawingMetadata, preset.ID, preset.Title, preset.Prompt, preset.Checks, common.GetPointer(preset.Enabled)})
		}
		return inputs
	}
	put := func(body string) *httptest.ResponseRecorder {
		return request(http.MethodPut, managePath, body, adminSession.AccessToken, adminSession.Session.SID, "https://gateway.example", "application/json")
	}
	defaults := managed(request(http.MethodGet, managePath, "", adminSession.AccessToken, adminSession.Session.SID, "", ""))
	require.Len(t, defaults, 4)
	settings := model.DefaultDrawingSettings()
	assert.Equal(t, model.DrawingSettings{Seconds: 1800, IdleSeconds: 600, MaxBytes: 8 << 20, UserLimit: 1, InstanceLimit: 8, Queue: true, Drafts: true, RetentionDays: 30, Models: map[string]model.DrawingCapacity{}}, settings)
	save := func(value any) *httptest.ResponseRecorder {
		return request(http.MethodPut, executionPath, encode(value), adminSession.AccessToken, adminSession.Session.SID, "", "application/json")
	}
	assert.Equal(t, http.StatusForbidden, request(http.MethodPut, executionPath, encode(settings), viewerSession.AccessToken, viewerSession.Session.SID, "", "application/json").Code)
	invalid := settings
	invalid.MaxBytes = 1 << 40
	assert.Equal(t, http.StatusBadRequest, save(invalid).Code)
	invalid = settings
	invalid.IdleSeconds = settings.Seconds + 1
	assert.Equal(t, http.StatusBadRequest, save(invalid).Code)
	changed := settings
	changed.MaxBytes = 1000000
	assert.Equal(t, http.StatusOK, save(changed).Code)
	assert.Equal(t, http.StatusConflict, save(settings).Code)
	stored, err := model.ReadDrawingSettings(t.Context())
	require.NoError(t, err)
	assert.Equal(t, changed, stored)
	assert.Equal(t, 8<<20, settings.MaxBytes)
	newPreset := drawingPresetInput{Title: " Ring ", Prompt: "Draw one animated ring", Checks: []string{" Ring rotates "}, Enabled: common.GetPointer(true)}
	newBody := encode(gin.H{"presets": append(editable(defaults), newPreset)})
	assert.Equal(t, http.StatusForbidden, request(http.MethodPut, managePath, newBody, viewerSession.AccessToken, viewerSession.Session.SID, "", "application/json").Code)
	assert.Equal(t, http.StatusUnauthorized, request(http.MethodPut, managePath, newBody, "", "", "", "application/json").Code)
	assert.Equal(t, http.StatusForbidden, request(http.MethodPut, managePath, newBody, adminSession.AccessToken, adminSession.Session.SID, "https://untrusted.example", "application/json").Code)
	assert.Equal(t, http.StatusBadRequest, request(http.MethodPut, managePath, newBody, adminSession.AccessToken, adminSession.Session.SID, "", "text/plain").Code)
	for _, invalidSession := range []map[string]any{
		{"expires_at": time.Now().Add(-time.Minute).Unix()},
		{"status": model.UserSessionStatusRevoked, "revoked_at": time.Now().Unix()},
	} {
		session, err := service.CreateLoginSession(admin.Id, "password", "127.0.0.1", "drawing-presets")
		require.NoError(t, err)
		require.NoError(t, db.Model(&model.UserSession{}).Where("sid = ?", session.Session.SID).Updates(invalidSession).Error)
		assert.Equal(t, http.StatusUnauthorized, request(http.MethodPut, managePath, newBody, session.AccessToken, session.Session.SID, "", "application/json").Code)
	}
	assert.Equal(t, defaults, managed(request(http.MethodGet, managePath, "", adminSession.AccessToken, adminSession.Session.SID, "", "")))
	created := managed(put(newBody))
	require.Len(t, created, 5)
	assert.Equal(t, defaults, created[:4])
	ring := created[4]
	assert.True(t, validDetectionID(ring.ID))
	assert.NotEmpty(t, ring.Version)
	assert.LessOrEqual(t, len(ring.Version), 24)
	assert.Equal(t, "Ring", ring.Title)
	assert.Equal(t, []string{"Ring rotates"}, ring.Checks)
	assert.True(t, ring.CustomReview)
	assert.Equal(t, created, managed(request(http.MethodGet, managePath, "", adminSession.AccessToken, adminSession.Session.SID, "", "")))
	var audit model.AuditLog
	require.NoError(t, db.Table("audit_logs").Where("action = ?", "model_detection.drawing_presets.update").Take(&audit).Error)
	auditJSON := encode(audit)
	assert.Contains(t, auditJSON, "preset_count")
	assert.NotContains(t, auditJSON, ring.Prompt)
	const optionPath = "/api/option/"
	optionKey := model.ModelDetectionDrawingPresetsOption
	assert.NotContains(t, request(http.MethodGet, optionPath, "", rootSession.AccessToken, rootSession.Session.SID, "", "").Body.String(), optionKey)
	generalWrite := request(http.MethodPut, optionPath, encode(gin.H{"key": optionKey, "value": "null"}), rootSession.AccessToken, rootSession.Session.SID, "", "application/json")
	assert.Contains(t, generalWrite.Body.String(), `"success":false`)
	if dialect == common.DatabaseTypeMySQL {
		// The default MySQL option collation considers this spelling equal to
		// the protected option key, even though Go does not.
		aliasWrite := request(http.MethodPut, optionPath, encode(gin.H{"key": "ModelDetectiónDrawingPresets", "value": "null"}), rootSession.AccessToken, rootSession.Session.SID, "", "application/json")
		assert.Contains(t, aliasWrite.Body.String(), `"success":false`)
	}

	// Record the exact prompt admitted by the real drawing route, then edit the
	// bank and read the original drawing by its existing history ID.
	const drawingModel = "gpt-4o-drawing-preset-test"
	previousPrice := ratio_setting.ModelPrice2JSONString()
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"`+drawingModel+`":0.002}`))
	t.Cleanup(func() { require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(previousPrice)) })
	oldBatch, oldExport, oldRateLimit, oldCount, oldStreamTimeout := common.BatchUpdateEnabled, common.DataExportEnabled, setting.ModelRequestRateLimitEnabled, constant.CountToken, constant.StreamingTimeout
	common.BatchUpdateEnabled, common.DataExportEnabled, setting.ModelRequestRateLimitEnabled, constant.CountToken = false, false, false, false
	constant.StreamingTimeout = 15
	t.Cleanup(func() {
		common.BatchUpdateEnabled, common.DataExportEnabled, setting.ModelRequestRateLimitEnabled, constant.CountToken = oldBatch, oldExport, oldRateLimit, oldCount
		constant.StreamingTimeout = oldStreamTimeout
	})
	var upstreamCalls atomic.Int32
	upstreamPrompt := make(chan string, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		var input dto.OpenAIResponsesRequest
		if common.DecodeJson(r.Body, &input) == nil {
			var items []struct {
				Content any `json:"content"`
			}
			if common.Unmarshal(input.Input, &items) == nil && len(items) == 1 {
				if text, ok := items[0].Content.(string); ok {
					select {
					case upstreamPrompt <- text:
					default:
					}
				}
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_preset\",\"model\":\"gpt-4o\",\"created_at\":1710000000}}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"<html>ring</html>\"}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"usage\":{\"input_tokens\":10,\"output_tokens\":10,\"total_tokens\":20}}}\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(upstream.Close)
	service.InitHttpClient()
	mapping := `{"` + drawingModel + `":"gpt-4o"}`
	channel := model.Channel{Name: "preset-bank", Type: constant.ChannelTypeOpenAI, Status: common.ChannelStatusEnabled, Group: "default", Models: drawingModel, Key: "test-key", BaseURL: &upstream.URL, ModelMapping: &mapping}
	require.NoError(t, db.Create(&channel).Error)
	require.NoError(t, db.Create(&model.Ability{Group: "default", Model: drawingModel, ChannelId: channel.Id, Enabled: true}).Error)
	token := model.Token{UserId: viewer.Id, Name: "drawing-presets", Key: "drawing-preset-user-token", Status: common.TokenStatusEnabled, ExpiredTime: -1, UnlimitedQuota: true}
	require.NoError(t, db.Create(&token).Error)
	run := func(presetID string, extra bool) *httptest.ResponseRecorder {
		value := gin.H{"token_id": token.Id, "model": drawingModel, "preset": presetID}
		if extra {
			value["prompt"] = "not the saved prompt"
		}
		return request(http.MethodPost, runPath, encode(value), viewerSession.AccessToken, viewerSession.Session.SID, "", "application/json")
	}
	queued := run(ring.ID, false)
	require.Equal(t, http.StatusOK, queued.Code, queued.Body.String())
	var admitted struct {
		Data struct{ ID string } `json:"data"`
	}
	require.NoError(t, common.Unmarshal(queued.Body.Bytes(), &admitted))
	require.True(t, validDetectionID(admitted.Data.ID))
	round, err := model.GetOwnedModelDetectionRound(context.Background(), admitted.Data.ID, viewer.Id)
	require.NoError(t, err)
	assert.Greater(t, round.Deadline-round.CreatedAt, int64(10*60))
	select {
	case got := <-upstreamPrompt:
		assert.Equal(t, ring.RequestPrompt(), got)
	case <-time.After(5 * time.Second):
		t.Fatal("drawing did not reach the configured upstream")
	}
	require.Eventually(t, func() bool { _, active := activeDetectionRounds.Load(viewer.Id); return !active }, 5*time.Second, 10*time.Millisecond)
	inputs := editable(created)
	inputs[4].Title, inputs[4].Prompt, inputs[4].Checks = "Second ring", "Draw two rings", []string{"Two rings"}
	edited := managed(put(encode(gin.H{"presets": inputs})))
	assert.Equal(t, ring.ID, edited[4].ID)
	assert.NotEqual(t, ring.Version, edited[4].Version)
	history := request(http.MethodGet, "/history/"+admitted.Data.ID, "", viewerSession.AccessToken, viewerSession.Session.SID, "", "")
	require.Equal(t, http.StatusOK, history.Code, history.Body.String())
	var detail struct {
		Data struct {
			Round    model.ModelDetectionSummary `json:"round"`
			Snapshot detectionSnapshot           `json:"snapshot"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(history.Body.Bytes(), &detail))
	assert.Equal(t, model.DetectionCompleted, detail.Data.Round.Execution, history.Body.String())
	assert.Equal(t, ring.Version, detail.Data.Round.PresetVersion)
	assert.Equal(t, ring.Title, detail.Data.Snapshot.PresetTitle)
	assert.Equal(t, ring.RequestPrompt(), detail.Data.Snapshot.Prompt)
	assert.Equal(t, ring.InputVersion(), detail.Data.Snapshot.InputVersion)
	assert.NotContains(t, defaults[0].RequestPrompt(), "wheel_rotation")
	assert.Contains(t, defaults[0].RequestPrompt(), "车轮")
	assert.NotContains(t, ring.RequestPrompt(), "Three.js")
	three := ring
	three.Technology = "three"
	three.Checks = []string{}
	assert.Contains(t, three.RequestPrompt(), "THREE")
	assert.NotContains(t, three.RequestPrompt(), "核对项")
	assert.NotEqual(t, ring.InputVersion(), three.InputVersion())
	assert.ErrorIs(t, model.SaveDrawingOption(t.Context(), optionKey, created, defaults), model.ErrDrawingConflict)
	assert.Equal(t, ring.Checks, detail.Data.Snapshot.Review)
	assert.True(t, detail.Data.Snapshot.CustomReview)
	inputs = editable(edited)
	*inputs[4].Enabled = false
	disabled := managed(put(encode(gin.H{"presets": inputs})))
	assert.Equal(t, edited[4].Version, disabled[4].Version)
	assert.NotContains(t, request(http.MethodGet, publicPath, "", viewerSession.AccessToken, viewerSession.Session.SID, "", "").Body.String(), ring.ID)
	assert.Contains(t, run(ring.ID, false).Body.String(), `"code":"invalid_preset"`)
	assert.Contains(t, run("missing", false).Body.String(), `"code":"invalid_preset"`)
	assert.Contains(t, run(defaults[0].ID, true).Body.String(), `"code":"invalid_target"`)
	assert.EqualValues(t, 1, upstreamCalls.Load())
	assert.Equal(t, http.StatusOK, request(http.MethodGet, "/history/"+admitted.Data.ID, "", viewerSession.AccessToken, viewerSession.Session.SID, "", "").Code)

	for _, tc := range []struct {
		name string
		edit func([]drawingPresetInput) any
	}{
		{"missing existing", func(rows []drawingPresetInput) any { return rows[:4] }},
		{"duplicate id", func(rows []drawingPresetInput) any { return append(rows, rows[0]) }},
		{"unknown id", func(rows []drawingPresetInput) any { rows[4].ID = "unknown"; return rows }},
		{"long id", func(rows []drawingPresetInput) any { rows[4].ID = strings.Repeat("x", 49); return rows }},
		{"empty title", func(rows []drawingPresetInput) any { rows[4].Title = " "; return rows }},
		{"long title", func(rows []drawingPresetInput) any { rows[4].Title = strings.Repeat("题", 81); return rows }},
		{"long prompt", func(rows []drawingPresetInput) any { rows[4].Prompt = strings.Repeat("x", 4001); return rows }},
		{"long encoded prompt", func(rows []drawingPresetInput) any { rows[4].Prompt = strings.Repeat("\x01", 4000); return rows }},
		{"too many presets", func(rows []drawingPresetInput) any {
			for len(rows) < 33 {
				rows = append(rows, newPreset)
			}
			return rows
		}},
		{"too many checks", func(rows []drawingPresetInput) any {
			rows[4].Checks = strings.Fields(strings.Repeat("check ", 13))
			return rows
		}},
		{"long check", func(rows []drawingPresetInput) any {
			rows[4].Checks = []string{strings.Repeat("题", 121)}
			return rows
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := put(encode(gin.H{"presets": tc.edit(editable(disabled))}))
			assert.Equal(t, http.StatusBadRequest, res.Code, res.Body.String())
		})
	}
	assert.Equal(t, http.StatusBadRequest, put(strings.Replace(newBody, `"enabled":true`, `"version":"overwrite","enabled":true`, 1)).Code)
	assert.Equal(t, http.StatusBadRequest, put(strings.Replace(newBody, "animated", "\xff", 1)).Code)
	assert.Equal(t, disabled, managed(request(http.MethodGet, managePath, "", adminSession.AccessToken, adminSession.Session.SID, "", "")))

	inputs = editable(disabled)
	for i := range inputs {
		*inputs[i].Enabled = false
	}
	checks := make([]string, 12)
	for i := range checks {
		checks[i] = strings.Repeat("图", 120)
	}
	for len(inputs) < 32 {
		inputs = append(inputs, drawingPresetInput{Title: "Maximum-sized prompt", Prompt: strings.Repeat("a", 4000), Checks: checks, Enabled: common.GetPointer(false)})
	}
	maximal := managed(put(encode(gin.H{"presets": inputs})))
	require.Len(t, maximal, 32)
	assert.Equal(t, maximal, managed(request(http.MethodGet, managePath, "", adminSession.AccessToken, adminSession.Session.SID, "", "")))
	empty := request(http.MethodGet, publicPath, "", viewerSession.AccessToken, viewerSession.Session.SID, "", "")
	assert.Equal(t, http.StatusOK, empty.Code)
	assert.Contains(t, empty.Body.String(), `"data":[]`)
	for _, corrupt := range []string{"", "null", `[{"id":"flamingo-bike","version":"2"}]`} {
		require.NoError(t, model.UpdateOptionsBulk(map[string]string{optionKey: corrupt}))
		assert.Equal(t, http.StatusServiceUnavailable, request(http.MethodGet, publicPath, "", viewerSession.AccessToken, viewerSession.Session.SID, "", "").Code)
		assert.Equal(t, http.StatusServiceUnavailable, put(newBody).Code)
	}
}

// Keep session-bound validation on the normal middleware entry point.
func TestModelDetectionRejectsAnonymousSession(t *testing.T) {
	engine := gin.New()
	engine.POST("/run", middleware.UserAuth(), StartModelDetection)
	engine.POST("/challenges", middleware.UserAuth(), PreviewModelDetection)
	engine.POST("/verify", middleware.UserAuth(), VerifyModelDetection)
	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest("POST", "/run", strings.NewReader(`{"token_id":1,"model":"gpt-4o"}`)))
	assert.Equal(t, http.StatusUnauthorized, response.Code)
}

func TestFeaturedArtworkContent(t *testing.T) {
	const document = `<!DOCTYPE html><html><body><script>let s="</html>"</script><canvas></canvas></body></html>`
	const vector = `<svg viewBox="0 0 128 128"><svg><path d="M1 1"/></svg><circle r="6"/></svg>`
	now := time.Now().Unix()
	round := model.ModelDetectionRound{ID: common.GetUUID(), OwnerID: 5, TargetGroup: "GPT-PRO 企业组", TargetModel: "artist", CreatedAt: now,
		Kind: model.DetectionDrawing, Execution: model.DetectionCompleted, HasArtwork: true, Result: "html"}
	for _, tc := range []struct{ name, reply, want string }{
		{"document", "Intro\n```HTML\n" + document + "\n```\nPrivate ending", document},
		{"unfenced", "说明：" + document + "\n附言", document},
		{"svg", "```svg\r\n" + vector + "\r\n```", vector},
		{"empty", "", ""}, {"no page", "plain text", ""}, {"empty page", "<html><body></body></html>", ""},
		{"truncated", "<html><canvas>", ""}, {"oversized", "<html>" + strings.Repeat("x", model.MaxDrawingBytes) + "</html>", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data, err := common.Marshal(detectionSnapshot{Version: 2, Prompt: "private prompt", Reply: tc.reply, Binding: &detectionRoundBinding{TokenID: 123}})
			require.NoError(t, err)
			round.Snapshot = model.LongText(data)
			item, err := featuredCandidate(round, nil, 5, now)
			if tc.want == "" {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tc.want, string(item.HTML))
			assert.Empty(t, item.Image)
			version := featuredContentVersion(item)
			assert.NotEmpty(t, version)
			item.HTML += "!"
			assert.NotEqual(t, version, featuredContentVersion(item))
		})
	}
	round.Result, round.Snapshot = "rendered", `{"version":1,"prompt":"private prompt"}`
	frame := image.NewPaletted(image.Rect(0, 0, 5, 4), color.Palette{color.White, color.Black})
	var still, animation bytes.Buffer
	require.NoError(t, png.Encode(&still, frame))
	require.NoError(t, gif.Encode(&animation, frame, nil))
	for format, raw := range map[string][]byte{"png": still.Bytes(), "gif": animation.Bytes()} {
		item, err := featuredCandidate(round, raw, 5, now)
		require.NoError(t, err)
		assert.Equal(t, format, item.Format)
		assert.Equal(t, raw, item.Image)
		assert.Empty(t, item.HTML)
		cover, err := featuredCover(item, "")
		require.NoError(t, err)
		assert.Equal(t, "image/png", http.DetectContentType(cover))
		_, err = featuredCover(item, base64.StdEncoding.EncodeToString(still.Bytes()))
		assert.Error(t, err, "raster covers always come from the original")
	}
	for _, bad := range [][]byte{nil, []byte(vector), still.Bytes()[:16], make([]byte, artwork.PNGMax+1)} {
		_, err := featuredCandidate(round, bad, 5, now)
		assert.Error(t, err)
	}
	round.Result = "html"
	_, err := featuredCandidate(round, still.Bytes(), 5, now)
	assert.Error(t, err, "a stale raster cannot substitute for a missing HTML reply")
}

func TestFeaturedArtworkGallery(t *testing.T) {
	viewer, _ := setupResponsesWSRequestTest(t)
	mainDB, logDB := model.DB, model.LOG_DB
	require.NoError(t, mainDB.AutoMigrate(&model.Option{}, &model.UserSession{}, &model.ModelDetectionRound{}, &model.DrawingJob{}, &model.DrawingChunk{}, &model.FeaturedArtwork{}, &model.ModelDetectionArtwork{}, &model.UserAccessToken{}, &model.Ability{}, &model.Channel{}))
	require.NoError(t, logDB.AutoMigrate(&model.AuditLog{}, &model.Log{}))
	require.NoError(t, model.MigrateFeaturedArtworks(mainDB))
	// Even when using the external test DSNs, never leave a published gallery,
	// test accounts or expired history behind for a later test run.
	db := mainDB.Begin()
	require.NoError(t, db.Error)
	model.DB, model.LOG_DB = db, db
	t.Cleanup(func() {
		if model.LOG_DB != db {
			assert.NoError(t, model.LOG_DB.Rollback().Error)
		}
		model.DB, model.LOG_DB = mainDB, logDB
		assert.NoError(t, db.Rollback().Error)
	})
	if logDB != mainDB {
		model.LOG_DB = logDB.Begin()
		require.NoError(t, model.LOG_DB.Error)
	}
	secret := common.SessionSecret
	common.SessionSecret = "featured-test-fixture-only"
	t.Cleanup(func() { common.SessionSecret = secret })
	require.NoError(t, i18n.Init())
	admin := model.User{Username: "gallery-curator", AffCode: "art1", Role: common.RoleAdminUser, Status: common.UserStatusEnabled, Group: "default", Quota: 1000}
	other := model.User{Username: "other-curator", AffCode: "art2", Role: common.RoleAdminUser, Status: common.UserStatusEnabled, Group: "default", Quota: 1000}
	require.NoError(t, db.Create(&admin).Error)
	require.NoError(t, db.Create(&other).Error)
	login := func(id int) *service.AuthBundle {
		t.Helper()
		s, err := service.CreateLoginSession(id, "password", "127.0.0.1", "gallery")
		require.NoError(t, err)
		return s
	}
	member, curator, second := login(viewer.Id), login(admin.Id), login(other.Id)
	const history = "/api/user/model-detection/history"
	const gallery = "/api/user/model-detection/featured"
	const manage = "/api/option/model-detection/featured"
	const models = "/api/user/model-detection/models"
	engine := gin.New()
	engine.Use(
		middleware.SkipGzipForFeaturedMedia(),
		gingzip.Gzip(gingzip.DefaultCompression),
	)
	viewerRoutes := engine.Group("/api/user")
	viewerRoutes.Use(middleware.DisableCache(), middleware.UserAuth())
	viewerRoutes.GET("/model-detection/models", ModelDetectionModels)
	viewerRoutes.GET("/model-detection/history", ListModelDetectionHistory)
	viewerRoutes.GET("/model-detection/history/:id", GetModelDetectionHistoryDetail)
	viewerRoutes.GET("/model-detection/history/:id/artwork", GetModelDetectionArtwork)
	viewerRoutes.GET("/model-detection/featured", ListFeaturedArtworks)
	viewerRoutes.GET("/model-detection/featured/:id/content", GetFeaturedArtworkContent)
	viewerRoutes.GET("/model-detection/featured/:id/cover", GetFeaturedArtworkCover)
	engine.GET(manage, middleware.AdminAuth(), ListManagedFeaturedArtworks)
	engine.POST(manage+"/preview", middleware.AdminAuth(), PreviewFeaturedArtwork)
	engine.POST(manage, middleware.AdminAuth(), PublishFeaturedArtwork)
	engine.PUT(manage+"/layout", middleware.AdminAuth(), LayoutFeaturedArtworks)
	engine.PUT(manage+"/:id", middleware.AdminAuth(), UpdateFeaturedArtwork)
	request := func(s *service.AuthBundle, method, path string, body any, origin ...string) *httptest.ResponseRecorder {
		t.Helper()
		payload, err := common.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequest(method, "https://test.example"+path, bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		if len(origin) != 0 {
			req.Header.Set("Origin", origin[0])
		}
		if s != nil {
			req.Header.Set("Authorization", "Bearer "+s.AccessToken)
			if s.Session.SID != "" {
				req.Header.Set("X-Auth-Session", s.Session.SID)
			}
		}
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		return res
	}
	now := time.Now().Unix()
	const content = `<html><body><canvas></canvas></body></html>`
	const group = "GPT-PRO 企业组"
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	t.Cleanup(upstream.Close)
	channel := model.Channel{Name: "gallery", Group: group, Models: "test-artist", Status: common.ChannelStatusEnabled,
		Type: constant.ChannelTypeOpenAI, Key: "test-only", BaseURL: &upstream.URL}
	require.NoError(t, db.Create(&channel).Error)
	require.NoError(t, db.Create(&model.Ability{Group: group, Model: channel.Models, ChannelId: channel.Id, Enabled: true}).Error)
	groupURL := models + "?group=" + url.QueryEscape(group)
	require.Equal(t, http.StatusForbidden, request(member, "GET", groupURL, nil).Code)
	makeRound := func(owner int, source, target string) model.ModelDetectionRound {
		t.Helper()
		snapshot := detectionSnapshot{Version: 2, Source: source, Prompt: "private prompt", PresetTitle: "internal preset", Review: []string{"private checklist"}, Binding: &detectionRoundBinding{ChannelID: channel.Id}, Reply: "private intro\n```html\n" + content + "\n```\nprivate ending"}
		if source == "" {
			snapshot.Version = 1
		}
		raw, err := common.Marshal(snapshot)
		require.NoError(t, err)
		return model.ModelDetectionRound{ID: common.GetUUID(), OwnerID: owner, TargetGroup: target, TargetModel: "test-artist", CreatedAt: now, EndedAt: now,
			Kind: model.DetectionDrawing, Execution: model.DetectionCompleted, HasArtwork: true, Result: "html", Snapshot: model.LongText(raw)}
	}
	own := makeRound(admin.Id, "", group)
	poll := makeRound(other.Id, "site_poll", group)
	manual := makeRound(other.Id, "manual", group)
	unknown := makeRound(other.Id, "", group)
	failed, expired, empty, fingerprint := makeRound(admin.Id, "manual", group), makeRound(admin.Id, "manual", group), makeRound(admin.Id, "manual", group), makeRound(admin.Id, "manual", group)
	failed.Execution, expired.CreatedAt, empty.Snapshot, fingerprint.Kind = "failed", now-31*86400, "", "fingerprint"
	rounds := []model.ModelDetectionRound{own, poll, manual, unknown, failed, expired, empty, fingerprint, makeRound(admin.Id, "manual", "gpt-pro 企业组"), makeRound(admin.Id, "manual", group+" "), makeRound(admin.Id, "manual", "default")}
	require.NoError(t, db.Create(&rounds).Error)
	historyItems := func(s *service.AuthBundle) map[string]curatedDrawing {
		t.Helper()
		res := request(s, http.MethodGet, history+"?kind=drawing", nil)
		require.Equal(t, http.StatusOK, res.Code, res.Body.String())
		assert.NotContains(t, res.Body.String(), "private")
		assert.NotContains(t, res.Body.String(), "site_poll")
		var list struct {
			Data struct{ Items []curatedDrawing }
		}
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &list))
		entries := make(map[string]curatedDrawing)
		for _, item := range list.Data.Items {
			entries[item.ID] = item
		}
		return entries
	}
	items := historyItems(curator)
	require.Len(t, items, len(rounds)-1)
	for _, item := range items {
		assert.Equal(t, item.ID != failed.ID && item.ID != expired.ID && item.ID != empty.ID, item.Feature.Eligible, item.ID)
	}
	others := historyItems(second)
	assert.True(t, others[manual.ID].Feature.Eligible)
	assert.True(t, others[unknown.ID].Feature.Eligible)
	assert.True(t, others[own.ID].Feature.Eligible)
	assert.NotContains(t, request(curator, http.MethodGet, history+"/"+poll.ID, nil).Body.String(), "site_poll")
	assert.Len(t, historyItems(member), len(rounds)-1)
	memberWork := makeRound(viewer.Id, "manual", group)
	require.NoError(t, db.Create(&memberWork).Error)
	memberPage := request(member, http.MethodGet, history+"?kind=drawing", nil)
	assert.Contains(t, memberPage.Body.String(), memberWork.ID)
	assert.NotContains(t, memberPage.Body.String(), `"feature"`)
	assert.True(t, historyItems(curator)[memberWork.ID].Feature.Eligible)
	require.NoError(t, db.Delete(&memberWork).Error)

	t.Run("live session and current role are required", func(t *testing.T) {
		key, err := common.GenerateRandomCharsKey(43)
		require.NoError(t, err)
		key = model.AccessTokenPrefix + key
		pat := &model.UserAccessToken{Name: "gallery test", TokenHash: model.AccessTokenFingerprint(key), TokenHint: model.AccessTokenHint(key)}
		require.NoError(t, pat.SetScopes([]string{"profile:read", "option:write"}))
		require.NoError(t, model.CreateUserAccessToken(admin.Id, pat, service.AccessTokenMaxPerUser))
		revoked, stale := login(admin.Id), login(admin.Id)
		_, err = model.RevokeUserSession(admin.Id, revoked.Session.SID, "test")
		require.NoError(t, err)
		require.NoError(t, db.Model(&model.UserSession{}).Where("sid = ?", stale.Session.SID).Update("expires_at", now-1).Error)
		for _, route := range []struct{ method, path string }{
			{"GET", gallery}, {"GET", gallery + "/" + own.ID + "/cover"}, {"GET", gallery + "/" + own.ID + "/content"},
			{"GET", manage}, {"POST", manage + "/preview"}, {"POST", manage}, {"PUT", manage + "/layout"}, {"PUT", manage + "/" + own.ID},
		} {
			for _, session := range []*service.AuthBundle{nil, revoked, stale} {
				assert.Equal(t, http.StatusUnauthorized, request(session, route.method, route.path, nil).Code, route.path)
			}
			denied := request(&service.AuthBundle{AccessToken: key}, route.method, route.path, nil)
			assert.Equal(t, http.StatusForbidden, denied.Code, route.path)
			assert.Contains(t, denied.Body.String(), "AUTH_SESSION_REQUIRED")
			if strings.HasPrefix(route.path, manage) {
				assert.Equal(t, http.StatusForbidden, request(member, route.method, route.path, nil).Code)
				if route.method != "GET" {
					assert.Equal(t, http.StatusForbidden, request(curator, route.method, route.path, nil, "https://another.example").Code)
				}
			}
		}
		for _, session := range []*service.AuthBundle{nil, revoked, stale} {
			for _, suffix := range []string{"cover", "content"} {
				req := httptest.NewRequest(http.MethodGet, "https://test.example"+gallery+"/"+own.ID+"/"+suffix, nil)
				if session != nil {
					req.Header.Set("Authorization", "Bearer "+session.AccessToken)
					req.Header.Set("X-Auth-Session", session.Session.SID)
				}
				req.Header.Set("If-None-Match", "*")
				req.Header.Set("Accept-Encoding", "gzip")
				res := httptest.NewRecorder()
				engine.ServeHTTP(res, req)
				assert.Equal(t, http.StatusUnauthorized, res.Code, suffix)
				assert.NotEqual(t, http.StatusNotModified, res.Code, suffix)
				assert.Empty(t, res.Header().Get("ETag"), suffix)
				assert.Empty(t, res.Header().Get("Content-Encoding"), suffix)
				assert.Contains(t, res.Header().Get("Cache-Control"), "no-store", suffix)
				assert.NotContains(t, res.Body.String(), "\x89PNG", suffix)
				assert.NotContains(t, res.Body.String(), "<canvas>", suffix)
			}
		}
		require.NoError(t, db.Model(&other).Update("role", common.RoleCommonUser).Error)
		assert.Equal(t, http.StatusForbidden, request(second, "GET", manage, nil).Code)
		assert.Equal(t, http.StatusForbidden, request(second, "POST", manage+"/preview", gin.H{"round_id": poll.ID}).Code)
		require.NoError(t, db.Model(&other).Update("role", common.RoleAdminUser).Error)
	})
	previousRedisEnabled, previousRedis := common.RedisEnabled, common.RDB
	redisServer := miniredis.RunT(t)
	redisClient := redis.NewClient(&redis.Options{Addr: redisServer.Addr()})
	common.RedisEnabled, common.RDB = true, redisClient
	t.Cleanup(func() {
		_ = redisClient.Close()
		common.RedisEnabled, common.RDB = previousRedisEnabled, previousRedis
	})

	for _, row := range []model.ModelDetectionRound{manual, unknown, rounds[8], rounds[9], rounds[10]} {
		assert.Equal(t, http.StatusOK, request(curator, "POST", manage+"/preview", gin.H{"round_id": row.ID}).Code)
	}
	for _, row := range rounds[4:8] {
		assert.Equal(t, http.StatusNotFound, request(curator, "POST", manage+"/preview", gin.H{"round_id": row.ID}).Code, row.ID)
		assert.Equal(t, http.StatusNotFound, request(curator, "POST", manage, gin.H{"revision": 0, "round_id": row.ID, "title": "test", "version": "invalid"}).Code)
	}
	preview := func(roundID string) (string, int64) {
		t.Helper()
		res := request(curator, "POST", manage+"/preview", gin.H{"round_id": roundID})
		require.Equal(t, http.StatusOK, res.Code, res.Body.String())
		var decoded struct {
			Data struct {
				Version, Content, Group, Model string
				Revision                       int64
			}
		}
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &decoded))
		assert.Equal(t, content, decoded.Data.Content)
		assert.Equal(t, group, decoded.Data.Group)
		assert.Equal(t, own.TargetModel, decoded.Data.Model)
		assert.NotContains(t, res.Body.String(), "private")
		assert.NotContains(t, res.Body.String(), "binding")
		return decoded.Data.Version, decoded.Data.Revision
	}
	version, revision := preview(own.ID)
	require.Zero(t, revision)
	input := gin.H{"round_id": own.ID, "version": version, "revision": revision, "title": "  First  "}
	t.Run("reject overrides and stale previews atomically", func(t *testing.T) {
		for _, field := range []string{"owner_id", "group", "source", "model", "html", "code", "content", "image", "url", "Title"} {
			input[field] = "injected"
			assert.Equal(t, http.StatusBadRequest, request(curator, "POST", manage, input).Code, field)
			delete(input, field)
		}
		for _, title := range []any{" ", strings.Repeat("字", 81), nil, 42} {
			input["title"] = title
			assert.Equal(t, http.StatusBadRequest, request(curator, "POST", manage, input).Code)
		}
		input["title"] = "  First  "
		var imageBuffer bytes.Buffer
		require.NoError(t, png.Encode(&imageBuffer, image.NewRGBA(image.Rect(0, 0, 961, 2))))
		for _, bad := range []string{"invalid", base64.StdEncoding.EncodeToString([]byte("<svg/>")), base64.StdEncoding.EncodeToString(imageBuffer.Bytes()), strings.Repeat("x", 701<<10)} {
			input["cover"] = bad
			assert.Equal(t, http.StatusBadRequest, request(curator, "POST", manage, input).Code)
		}
		delete(input, "cover")
		require.NoError(t, db.Model(&own).UpdateColumn("snapshot", `{"version":1,"reply":"<html>different</html>"}`).Error)
		assert.Equal(t, http.StatusConflict, request(curator, "POST", manage, input).Code)
		require.NoError(t, db.Model(&model.ModelDetectionRound{}).Where("id = ?", own.ID).UpdateColumn("snapshot", rounds[0].Snapshot).Error)
		assert.JSONEq(t, `{"success":true,"message":"","data":{"default_id":"","items":[]}}`, request(member, "GET", gallery, nil).Body.String())
	})
	var imageBuffer bytes.Buffer
	require.NoError(t, png.Encode(&imageBuffer, image.NewRGBA(image.Rect(0, 0, 3, 2))))
	input["cover"] = base64.StdEncoding.EncodeToString(append(imageBuffer.Bytes(), "private suffix"...))
	publish := func(input gin.H) string {
		t.Helper()
		res := request(curator, "POST", manage, input)
		require.Equal(t, http.StatusOK, res.Code, res.Body.String())
		var result struct{ Data struct{ ID string } }
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &result))
		require.Len(t, result.Data.ID, 32)
		return result.Data.ID
	}
	id := publish(input)
	assert.NotEqual(t, own.ID, id)
	assert.Equal(t, id, historyItems(curator)[own.ID].Feature.ID)
	assert.Equal(t, http.StatusConflict, request(curator, "POST", manage, input).Code)
	assert.Equal(t, http.StatusConflict, request(curator, "POST", manage+"/preview", gin.H{"round_id": own.ID}).Code)
	assert.Equal(t, http.StatusOK, request(member, "GET", history+"/"+own.ID, nil).Code)
	assert.Equal(t, http.StatusNotFound, request(member, "GET", history+"/"+own.ID+"/artwork", nil).Code)
	assert.Len(t, historyItems(member), len(rounds)-1)
	listing := request(member, "GET", gallery, nil)
	assert.JSONEq(t, fmt.Sprintf(`{"success":true,"message":"","data":{"default_id":%q,"items":[{"id":%q,"title":"First","author":"g***r","created_at":%d,"group":"GPT-PRO 企业组","model":"test-artist","format":"html","has_cover":true}]}}`, id, id, own.CreatedAt), listing.Body.String())
	publishedKey := featuredCacheKey("list", "1")
	require.True(t, redisServer.Exists(publishedKey))
	cached, err := redisServer.Get(publishedKey)
	require.NoError(t, err)
	for _, private := range []string{"round_id", "owner_id", "source", "can_publish", "private prompt", "private ending", "<canvas>"} {
		assert.NotContains(t, cached, private)
	}
	// A hit must come from the revision entry, without reading the full list.
	require.NoError(t, db.Model(&model.FeaturedArtwork{}).Where("id = ?", id).UpdateColumn("title", "Uncommitted shadow").Error)
	hit := request(member, "GET", gallery, nil)
	assert.Contains(t, hit.Body.String(), `"title":"First"`)
	assert.NotContains(t, hit.Body.String(), "Uncommitted shadow")
	require.NoError(t, db.Model(&model.FeaturedArtwork{}).Where("id = ?", id).UpdateColumn("title", "First").Error)
	page := request(member, "GET", gallery+"/"+id+"/content", nil)
	assert.JSONEq(t, fmt.Sprintf(`{"success":true,"message":"","data":{"format":"html","content":%q}}`, content), page.Body.String())
	assert.Contains(t, page.Header().Get("Content-Type"), "application/json")
	cover := request(member, "GET", gallery+"/"+id+"/cover", nil)
	assert.Equal(t, "image/png", cover.Header().Get("Content-Type"))
	_, err = png.Decode(bytes.NewReader(cover.Body.Bytes()))
	require.NoError(t, err)
	assert.NotContains(t, cover.Body.String(), "private suffix")
	assert.Equal(t, "private, no-store", listing.Header().Get("Cache-Control"))
	assert.Empty(t, listing.Header().Get("ETag"))
	assert.Equal(t, "private, no-store", page.Header().Get("Cache-Control"))
	assert.NotEmpty(t, page.Header().Get("ETag"))
	assert.Equal(t, "nosniff", page.Header().Get("X-Content-Type-Options"))
	assert.Equal(t,
		"private, no-cache, must-revalidate",
		cover.Header().Get("Cache-Control"),
	)
	assert.NotEmpty(t, cover.Header().Get("ETag"))
	assert.Equal(t, "nosniff", cover.Header().Get("X-Content-Type-Options"))
	coverETag := cover.Header().Get("ETag")
	contentETag := page.Header().Get("ETag")
	assert.NotEqual(t, coverETag, contentETag)
	assert.Equal(t, featuredMediaETag(id, true), coverETag)
	assert.Equal(t, featuredMediaETag(id, false), contentETag)

	conditional := func(path, ifNoneMatch string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "https://test.example"+path, nil)
		req.Header.Set("Authorization", "Bearer "+member.AccessToken)
		req.Header.Set("X-Auth-Session", member.Session.SID)
		req.Header.Set("If-None-Match", ifNoneMatch)
		req.Header.Set("Accept-Encoding", "gzip")
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		return res
	}
	for _, target := range []struct {
		name        string
		path        string
		etag        string
		cachePolicy string
	}{
		{"cover", gallery + "/" + id + "/cover", coverETag, "private, no-cache, must-revalidate"},
		{"content", gallery + "/" + id + "/content", contentETag, "private, no-store"},
	} {
		for _, candidate := range []struct {
			name  string
			value string
		}{
			{"exact", target.etag},
			{"weak", strings.TrimPrefix(target.etag, "W/")},
			{"list", `W/"stale-tag", ` + target.etag},
			{"wildcard", "*"},
		} {
			t.Run("conditional "+target.name+" "+candidate.name, func(t *testing.T) {
				res := conditional(target.path, candidate.value)
				assert.Equal(t, http.StatusNotModified, res.Code, res.Body.String())
				assert.Empty(t, res.Body.Bytes())
				assert.Equal(t, target.etag, res.Header().Get("ETag"))
				assert.Equal(t, target.cachePolicy, res.Header().Get("Cache-Control"))
				assert.Equal(t, "nosniff", res.Header().Get("X-Content-Type-Options"))
				assert.Empty(t, res.Header().Get("Content-Encoding"))
				assert.Equal(t, "Accept-Encoding", res.Header().Get("Vary"))
				if target.name == "cover" {
					assert.Empty(t, res.Header().Get("Pragma"))
					assert.Empty(t, res.Header().Get("Expires"))
				}
			})
		}
	}
	for _, mismatch := range []struct {
		name string
		path string
		etag string
	}{
		{"cover version", gallery + "/" + id + "/cover", `W/"featured-v0-cover"`},
		{"cover cross-resource", gallery + "/" + id + "/cover", contentETag},
		{"content version", gallery + "/" + id + "/content", `W/"featured-v0-content"`},
		{"content cross-resource", gallery + "/" + id + "/content", coverETag},
	} {
		t.Run("conditional mismatch "+mismatch.name, func(t *testing.T) {
			res := conditional(mismatch.path, mismatch.etag)
			assert.Equal(t, http.StatusOK, res.Code, res.Body.String())
			assert.NotEmpty(t, res.Body.Bytes())
			assert.NotEqual(t, mismatch.etag, res.Header().Get("ETag"))
		})
	}

	encoded := func(path, ifNoneMatch string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "https://test.example"+path, nil)
		req.Header.Set("Authorization", "Bearer "+member.AccessToken)
		req.Header.Set("X-Auth-Session", member.Session.SID)
		req.Header.Set("Accept-Encoding", "gzip")
		if ifNoneMatch != "" {
			req.Header.Set("If-None-Match", ifNoneMatch)
		}
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		return res
	}
	t.Run("production gzip and cache headers", func(t *testing.T) {
		fullCover := encoded(gallery+"/"+id+"/cover", "")
		require.Equal(t, http.StatusOK, fullCover.Code, fullCover.Body.String())
		assert.Equal(t, cover.Body.Bytes(), fullCover.Body.Bytes())
		assert.Empty(t, fullCover.Header().Get("Content-Encoding"))
		assert.Equal(t, "Accept-Encoding", fullCover.Header().Get("Vary"))
		assert.Equal(t, coverETag, fullCover.Header().Get("ETag"))
		assert.Equal(t, "private, no-cache, must-revalidate", fullCover.Header().Get("Cache-Control"))
		assert.Empty(t, fullCover.Header().Get("Pragma"))
		assert.Empty(t, fullCover.Header().Get("Expires"))
		assert.Equal(t, "nosniff", fullCover.Header().Get("X-Content-Type-Options"))

		notModifiedCover := encoded(gallery+"/"+id+"/cover", coverETag)
		require.Equal(t, http.StatusNotModified, notModifiedCover.Code)
		assert.Empty(t, notModifiedCover.Body.Bytes())
		assert.Empty(t, notModifiedCover.Header().Get("Content-Encoding"))
		assert.Equal(t, coverETag, notModifiedCover.Header().Get("ETag"))
		assert.Equal(t, "private, no-cache, must-revalidate", notModifiedCover.Header().Get("Cache-Control"))
		assert.Empty(t, notModifiedCover.Header().Get("Pragma"))
		assert.Empty(t, notModifiedCover.Header().Get("Expires"))

		fullContent := encoded(gallery+"/"+id+"/content", "")
		require.Equal(t, http.StatusOK, fullContent.Code)
		assert.Equal(t, "gzip", fullContent.Header().Get("Content-Encoding"))
		assert.Equal(t, "Accept-Encoding", fullContent.Header().Get("Vary"))
		assert.Equal(t, "private, no-store", fullContent.Header().Get("Cache-Control"))
		assert.Equal(t, contentETag, fullContent.Header().Get("ETag"))
		reader, err := stdgzip.NewReader(bytes.NewReader(fullContent.Body.Bytes()))
		require.NoError(t, err)
		decoded, err := io.ReadAll(reader)
		require.NoError(t, err)
		require.NoError(t, reader.Close())
		assert.Equal(t, page.Body.String(), string(decoded))

		notModifiedContent := encoded(gallery+"/"+id+"/content", contentETag)
		require.Equal(t, http.StatusNotModified, notModifiedContent.Code)
		assert.Empty(t, notModifiedContent.Body.Bytes())
		assert.Empty(t, notModifiedContent.Header().Get("Content-Encoding"))
		assert.Equal(t, "Accept-Encoding", notModifiedContent.Header().Get("Vary"))
		assert.Equal(t, contentETag, notModifiedContent.Header().Get("ETag"))
		assert.Equal(t, "private, no-store", notModifiedContent.Header().Get("Cache-Control"))

		fullList := encoded(gallery, "")
		require.Equal(t, http.StatusOK, fullList.Code)
		assert.Equal(t, "gzip", fullList.Header().Get("Content-Encoding"))
		assert.Equal(t, "Accept-Encoding", fullList.Header().Get("Vary"))
		assert.Equal(t, "private, no-store", fullList.Header().Get("Cache-Control"))
		assert.Empty(t, fullList.Header().Get("ETag"))
		listReader, err := stdgzip.NewReader(bytes.NewReader(fullList.Body.Bytes()))
		require.NoError(t, err)
		listBody, err := io.ReadAll(listReader)
		require.NoError(t, err)
		require.NoError(t, listReader.Close())
		assert.Equal(t, listing.Body.String(), string(listBody))

		unknownID := strings.Repeat("f", 32)
		missingContent := encoded(gallery+"/"+unknownID+"/content", "")
		assert.Equal(t, http.StatusNotFound, missingContent.Code)
		assert.Equal(t, "gzip", missingContent.Header().Get("Content-Encoding"))
		assert.Equal(t, "private, no-store", missingContent.Header().Get("Cache-Control"))
		assert.Empty(t, missingContent.Header().Get("ETag"))
		missingCover := encoded(gallery+"/"+unknownID+"/cover", "")
		assert.Equal(t, http.StatusNotFound, missingCover.Code)
		assert.Empty(t, missingCover.Header().Get("Content-Encoding"))
		assert.Equal(t, "private, no-store", missingCover.Header().Get("Cache-Control"))
		assert.Empty(t, missingCover.Header().Get("ETag"))

		invalidQuery := encoded(gallery+"/"+id+"/cover?unexpected=1", "*")
		assert.Equal(t, http.StatusBadRequest, invalidQuery.Code)
		assert.Equal(t, "private, no-store", invalidQuery.Header().Get("Cache-Control"))
		assert.Empty(t, invalidQuery.Header().Get("ETag"))
		assert.NotEqual(t, http.StatusNotModified, invalidQuery.Code)
	})

	t.Run("conditional hit skips media sources", func(t *testing.T) {
		require.True(t, redisServer.Del(featuredCacheKey("cover", id)))
		require.True(t, redisServer.Del(featuredCacheKey("content", id)))
		const callbackName = "test:featured-conditional-must-not-read-media"
		require.NoError(t, db.Callback().Query().After("gorm:query").Register(
			callbackName,
			func(tx *gorm.DB) {
				for _, field := range tx.Statement.Selects {
					if field == "id, format, cover" ||
						field == "id, format, html, image" {
						tx.AddError(errors.New("conditional request read media columns"))
						return
					}
				}
			},
		))
		coverHit := conditional(gallery+"/"+id+"/cover", coverETag)
		contentHit := conditional(gallery+"/"+id+"/content", contentETag)
		require.NoError(t, db.Callback().Query().Remove(callbackName))
		assert.Equal(t, http.StatusNotModified, coverHit.Code, coverHit.Body.String())
		assert.Equal(t, http.StatusNotModified, contentHit.Code, contentHit.Body.String())
		assert.Empty(t, coverHit.Body.Bytes())
		assert.Empty(t, contentHit.Body.Bytes())
		assert.Equal(t, http.StatusOK,
			request(member, http.MethodGet, gallery+"/"+id+"/cover", nil).Code)
		assert.Equal(t, http.StatusOK,
			request(member, http.MethodGet, gallery+"/"+id+"/content", nil).Code)
	})

	t.Run("published media cache verifies visibility and degrades safely", func(t *testing.T) {
		coverKey := featuredCacheKey("cover", id)
		contentKey := featuredCacheKey("content", id)
		require.True(t, redisServer.Exists(coverKey))
		require.True(t, redisServer.Exists(contentKey))
		assert.Greater(t, redisServer.TTL(coverKey), 29*time.Minute)
		assert.LessOrEqual(t, redisServer.TTL(coverKey), featuredResourceCacheTTL)
		assert.Greater(t, redisServer.TTL(contentKey), 29*time.Minute)
		assert.LessOrEqual(t, redisServer.TTL(contentKey), featuredResourceCacheTTL)
		cachedCover, err := redisServer.Get(coverKey)
		require.NoError(t, err)
		assert.Equal(t, cover.Body.Bytes(), []byte(cachedCover))
		cachedContent, err := redisServer.Get(contentKey)
		require.NoError(t, err)
		assert.NotContains(t, cachedContent, "private prompt")

		originalContent, err := model.GetFeaturedArtwork(t.Context(), id, false)
		require.NoError(t, err)
		originalCover, err := model.GetFeaturedArtwork(t.Context(), id, true)
		require.NoError(t, err)
		var alternate bytes.Buffer
		require.NoError(t, png.Encode(&alternate, image.NewRGBA(image.Rect(0, 0, 4, 3))))
		require.NoError(t, db.Model(&model.FeaturedArtwork{}).Where("id = ?", id).
			Updates(map[string]any{
				"html":  "<html><body>database fallback</body></html>",
				"cover": alternate.Bytes(),
			}).Error)
		hitPage := request(member, http.MethodGet, gallery+"/"+id+"/content", nil)
		hitCover := request(member, http.MethodGet, gallery+"/"+id+"/cover", nil)
		assert.Equal(t, page.Body.String(), hitPage.Body.String())
		assert.Equal(t, cover.Body.Bytes(), hitCover.Body.Bytes())
		require.NoError(t, db.Model(&model.FeaturedArtwork{}).Where("id = ?", id).
			Updates(map[string]any{
				"html":  originalContent.HTML,
				"cover": originalCover.Cover,
			}).Error)

		require.True(t, redisServer.Del(contentKey))
		expired := request(member, http.MethodGet, gallery+"/"+id+"/content", nil)
		assert.Equal(t, page.Body.String(), expired.Body.String())
		require.True(t, redisServer.Exists(contentKey))

		redisServer.Set(coverKey, "corrupt cover")
		redisServer.Set(contentKey, `{"format":"html","content":}`)
		corruptPage := request(member, http.MethodGet, gallery+"/"+id+"/content", nil)
		corruptCover := request(member, http.MethodGet, gallery+"/"+id+"/cover", nil)
		assert.Equal(t, page.Body.String(), corruptPage.Body.String())
		assert.Equal(t, cover.Body.Bytes(), corruptCover.Body.Bytes())
		repairedCover, err := redisServer.Get(coverKey)
		require.NoError(t, err)
		assert.NotEqual(t, "corrupt cover", repairedCover)

		previousEnabled := common.RedisEnabled
		common.RedisEnabled = false
		disabledPage := request(member, http.MethodGet, gallery+"/"+id+"/content", nil)
		disabledCover := request(member, http.MethodGet, gallery+"/"+id+"/cover", nil)
		common.RedisEnabled = previousEnabled
		assert.Equal(t, page.Body.String(), disabledPage.Body.String())
		assert.Equal(t, cover.Body.Bytes(), disabledCover.Body.Bytes())

		installHook := func(
			before func(context.Context, redis.Cmder) error,
		) func() {
			client := redis.NewClient(&redis.Options{
				Addr:       redisServer.Addr(),
				MaxRetries: -1,
			})
			client.AddHook(featuredRedisTestHook{before: before})
			common.RDB = client
			return func() {
				common.RDB = redisClient
				_ = client.Close()
			}
		}
		resourceCommand := func(command redis.Cmder, name string, kind string) bool {
			arguments := command.Args()
			if command.Name() != name || len(arguments) < 2 {
				return false
			}
			key, ok := arguments[1].(string)
			return ok && strings.HasPrefix(
				key,
				featuredCacheKey(kind, ""),
			)
		}

		require.True(t, redisServer.Del(coverKey))
		restoreReadFailure := installHook(func(
			_ context.Context,
			command redis.Cmder,
		) error {
			if resourceCommand(command, "get", "cover") {
				return errors.New("fixture read failure")
			}
			return nil
		})
		readFailed := request(member, http.MethodGet, gallery+"/"+id+"/cover", nil)
		restoreReadFailure()
		assert.Equal(t, cover.Body.Bytes(), readFailed.Body.Bytes())
		assert.False(t, redisServer.Exists(coverKey))

		restoreWriteFailure := installHook(func(
			_ context.Context,
			command redis.Cmder,
		) error {
			if resourceCommand(command, "set", "cover") {
				return errors.New("fixture write failure")
			}
			return nil
		})
		writeFailed := request(member, http.MethodGet, gallery+"/"+id+"/cover", nil)
		restoreWriteFailure()
		assert.Equal(t, cover.Body.Bytes(), writeFailed.Body.Bytes())
		assert.False(t, redisServer.Exists(coverKey))

		previousTimeout := featuredCacheTimeout
		featuredCacheTimeout = 10 * time.Millisecond
		restoreTimeout := installHook(func(
			ctx context.Context,
			command redis.Cmder,
		) error {
			if resourceCommand(command, "get", "cover") {
				<-ctx.Done()
				return ctx.Err()
			}
			return nil
		})
		timedOut := request(member, http.MethodGet, gallery+"/"+id+"/cover", nil)
		restoreTimeout()
		featuredCacheTimeout = previousTimeout
		assert.Equal(t, cover.Body.Bytes(), timedOut.Body.Bytes())
		assert.False(t, redisServer.Exists(coverKey))

		var databaseLog bytes.Buffer
		previousLogger := db.Logger
		db.Logger = gormlogger.New(log.New(&databaseLog, "", 0), gormlogger.Config{
			SlowThreshold:             time.Second,
			LogLevel:                  gormlogger.Warn,
			IgnoreRecordNotFoundError: true,
			Colorful:                  false,
		})
		defer func() { db.Logger = previousLogger }()
		var serverLog bytes.Buffer
		common.LogWriterMu.Lock()
		previousErrorWriter := gin.DefaultErrorWriter
		gin.DefaultErrorWriter = &serverLog
		common.LogWriterMu.Unlock()
		defer func() {
			common.LogWriterMu.Lock()
			gin.DefaultErrorWriter = previousErrorWriter
			common.LogWriterMu.Unlock()
		}()
		callbackName := "test:featured-visibility-failure"
		require.NoError(t, db.Callback().Query().After("gorm:query").Register(
			callbackName,
			func(tx *gorm.DB) {
				for _, field := range tx.Statement.Selects {
					if strings.Contains(field, "has_cover") {
						tx.AddError(errors.New("fixture visibility failure"))
						return
					}
				}
			},
		))
		defer db.Callback().Query().Remove(callbackName)
		unavailable := request(member, http.MethodGet, gallery+"/"+id+"/content", nil)
		assert.Equal(t, http.StatusServiceUnavailable, unavailable.Code, unavailable.Body.String())
		combinedLogs := databaseLog.String() + serverLog.String()
		assert.NotContains(t, combinedLogs, member.AccessToken)
		assert.NotContains(t, combinedLogs, member.Session.SID)
		assert.NotContains(t, combinedLogs, "private prompt")
		assert.NotContains(t, combinedLogs, "<canvas>")
		assert.NotContains(t, unavailable.Body.String(), "private prompt")
		assert.NotContains(t, unavailable.Body.String(), "<canvas>")
	})

	version, revision = preview(poll.ID)
	require.EqualValues(t, 1, revision)
	pollID := publish(gin.H{"round_id": poll.ID, "revision": revision, "title": "Second", "version": version})
	assert.Equal(t, http.StatusNotFound, request(member, "GET", gallery+"/"+pollID+"/cover", nil).Code)
	missingCover := encoded(gallery+"/"+pollID+"/cover", "*")
	assert.Equal(t, http.StatusNotFound, missingCover.Code)
	assert.NotEqual(t, http.StatusNotModified, missingCover.Code)
	assert.Empty(t, missingCover.Header().Get("ETag"))
	assert.Empty(t, missingCover.Header().Get("Content-Encoding"))
	assert.Equal(t, "private, no-store", missingCover.Header().Get("Cache-Control"))
	for _, invalid := range [][]string{{id}, {pollID, pollID}, {id, own.ID}} {
		assert.Equal(t, http.StatusBadRequest, request(curator, "PUT", manage+"/layout", gin.H{"revision": 2, "ids": invalid, "default_id": invalid[0]}).Code)
	}
	assert.Equal(t, http.StatusOK, request(curator, "PUT", manage+"/layout", gin.H{"revision": 2, "ids": []string{pollID, id}, "default_id": id}).Code)
	assert.Equal(t, http.StatusConflict, request(curator, "PUT", manage+"/"+id, gin.H{"revision": 2, "title": "stale"}).Code)
	assert.Equal(t, http.StatusOK, request(curator, "PUT", manage+"/"+id, gin.H{"revision": 3, "title": "Retained", "published": false}).Code)
	for _, suffix := range []string{"cover", "content"} {
		assert.Equal(t, http.StatusNotFound, request(member, "GET", gallery+"/"+id+"/"+suffix, nil).Code)
		withdrawn := conditional(gallery+"/"+id+"/"+suffix, "*")
		assert.Equal(t, http.StatusNotFound, withdrawn.Code, suffix)
		assert.NotEqual(t, http.StatusNotModified, withdrawn.Code, suffix)
		assert.Empty(t, withdrawn.Header().Get("ETag"), suffix)
		assert.Empty(t, withdrawn.Header().Get("Content-Encoding"), suffix)
		assert.Equal(t, "private, no-store", withdrawn.Header().Get("Cache-Control"), suffix)
		assert.NotContains(t, withdrawn.Body.String(), "<canvas>", suffix)
	}
	assert.NotContains(t, request(member, "GET", gallery, nil).Body.String(), id)
	assert.Contains(t, request(curator, "GET", history+"/"+own.ID, nil).Body.String(), "private prompt")
	_, err = model.DeleteExpiredDetectionArtworks(t.Context(), now+1)
	require.NoError(t, err)
	cleared := request(curator, "GET", history+"/"+own.ID, nil)
	assert.NotContains(t, cleared.Body.String(), "private prompt")
	assert.Equal(t, http.StatusOK, request(member, "GET", gallery+"/"+pollID+"/content", nil).Code)
	managed := request(second, "GET", manage, nil)
	require.Equal(t, http.StatusOK, managed.Code)
	assert.Contains(t, managed.Body.String(), `"can_publish":true`)
	assert.Contains(t, managed.Body.String(), `"title":"Retained"`)
	assert.NotContains(t, managed.Body.String(), own.ID)
	assert.Equal(t, http.StatusOK, request(second, "PUT", manage+"/"+id, gin.H{"revision": 4, "published": true}).Code)
	assert.Equal(t, http.StatusConflict, request(curator, "PUT", manage+"/"+id, gin.H{"revision": 4, "published": true}).Code)
	assert.JSONEq(t, page.Body.String(), request(member, "GET", gallery+"/"+id+"/content", nil).Body.String())
	assert.Equal(t, http.StatusForbidden, request(member, "GET", groupURL, nil).Code)
	assert.Zero(t, calls.Load(), "viewing and curating must not send new model requests")

	t.Run("public list cache follows committed revisions", func(t *testing.T) {
		type publicList struct {
			Data struct {
				Items     []featuredCard `json:"items"`
				DefaultID string         `json:"default_id"`
			} `json:"data"`
		}
		public := func() publicList {
			t.Helper()
			res := request(member, http.MethodGet, gallery, nil)
			require.Equal(t, http.StatusOK, res.Code, res.Body.String())
			var decoded publicList
			require.NoError(t, common.Unmarshal(res.Body.Bytes(), &decoded))
			return decoded
		}
		cacheRaw := func(revision int64) string {
			t.Helper()
			raw, err := redisServer.Get(
				featuredCacheKey("list", fmt.Sprint(revision)),
			)
			require.NoError(t, err)
			return raw
		}

		currentRevision, err := model.FeaturedGalleryRevision(t.Context())
		require.NoError(t, err)
		before := public()
		require.Len(t, before.Data.Items, 2)
		require.True(t, redisServer.Exists(
			featuredCacheKey("list", fmt.Sprint(currentRevision)),
		))

		rename := request(curator, http.MethodPut, manage+"/"+id, gin.H{
			"revision": currentRevision,
			"title":    "Cached rename",
		})
		require.Equal(t, http.StatusOK, rename.Code, rename.Body.String())
		currentRevision++
		renamed := public()
		assert.Equal(t, "Cached rename", renamed.Data.Items[1].Title)
		assert.NotContains(t, cacheRaw(currentRevision), "can_publish")

		layout := request(curator, http.MethodPut, manage+"/layout", gin.H{
			"revision":   currentRevision,
			"ids":        []string{id, pollID},
			"default_id": pollID,
		})
		require.Equal(t, http.StatusOK, layout.Code, layout.Body.String())
		currentRevision++
		reordered := public()
		require.Len(t, reordered.Data.Items, 2)
		assert.Equal(t, id, reordered.Data.Items[0].ID)
		assert.Equal(t, pollID, reordered.Data.Items[1].ID)
		assert.Equal(t, pollID, reordered.Data.DefaultID)

		withdraw := request(curator, http.MethodPut, manage+"/"+pollID, gin.H{
			"revision":  currentRevision,
			"published": false,
		})
		require.Equal(t, http.StatusOK, withdraw.Code, withdraw.Body.String())
		currentRevision++
		afterWithdraw := public()
		require.Len(t, afterWithdraw.Data.Items, 1)
		assert.Equal(t, id, afterWithdraw.Data.Items[0].ID)
		assert.Equal(t, id, afterWithdraw.Data.DefaultID)

		republish := request(curator, http.MethodPut, manage+"/"+pollID, gin.H{
			"revision":  currentRevision,
			"published": true,
		})
		require.Equal(t, http.StatusOK, republish.Code, republish.Body.String())
		currentRevision++
		republished := public()
		require.Len(t, republished.Data.Items, 2)
		assert.Equal(t, id, republished.Data.DefaultID)

		for _, itemID := range []string{pollID, id} {
			change := request(curator, http.MethodPut, manage+"/"+itemID, gin.H{
				"revision":  currentRevision,
				"published": false,
			})
			require.Equal(t, http.StatusOK, change.Code, change.Body.String())
			currentRevision++
		}
		empty := public()
		assert.Empty(t, empty.Data.Items)
		assert.Empty(t, empty.Data.DefaultID)
		assert.Contains(t, cacheRaw(currentRevision), `"items":[]`)
		assert.Contains(t, cacheRaw(currentRevision), `"default_id":""`)
		emptyKey := featuredCacheKey("list", fmt.Sprint(currentRevision))
		assert.Greater(t, redisServer.TTL(emptyKey), 4*time.Minute)
		assert.LessOrEqual(t, redisServer.TTL(emptyKey), featuredListCacheTTL)
		assert.NotContains(t, cacheRaw(currentRevision), "round_id")
		assert.NotContains(t, cacheRaw(currentRevision), "owner_id")
		assert.NotContains(t, cacheRaw(currentRevision), "can_publish")
		assert.NotContains(t, cacheRaw(currentRevision), "private prompt")

		revisionBeforeRollback := currentRevision
		invalid := request(curator, http.MethodPut, manage+"/layout", gin.H{
			"revision":   currentRevision,
			"ids":        []string{id, id},
			"default_id": id,
		})
		assert.Equal(t, http.StatusBadRequest, invalid.Code, invalid.Body.String())
		unchanged, err := model.FeaturedGalleryRevision(t.Context())
		require.NoError(t, err)
		assert.Equal(t, revisionBeforeRollback, unchanged)
		assert.Empty(t, public().Data.Items)
		assert.True(t, redisServer.Exists(
			featuredCacheKey("list", fmt.Sprint(revisionBeforeRollback)),
		))
		assert.False(t, redisServer.Exists(
			featuredCacheKey("list", fmt.Sprint(revisionBeforeRollback+1)),
		))

		storeFeaturedListCache(
			t.Context(),
			[]featuredCard{{
				ID: id, Title: "Late old response", Model: own.TargetModel,
				Group: group, Format: "html", HasCover: true,
			}},
			id,
			revisionBeforeRollback-1,
		)
		latest := public()
		assert.Empty(t, latest.Data.Items)
		assert.NotContains(
			t,
			cacheRaw(revisionBeforeRollback),
			"Late old response",
		)
		assert.Contains(
			t,
			cacheRaw(revisionBeforeRollback-1),
			"Late old response",
		)

		var managed struct {
			Data struct {
				Items []managedFeaturedCard `json:"items"`
			} `json:"data"`
		}
		res := request(curator, http.MethodGet, manage, nil)
		require.Equal(t, http.StatusOK, res.Code, res.Body.String())
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &managed))
		require.Len(t, managed.Data.Items, 2)
		for _, item := range managed.Data.Items {
			assert.NotContains(t, cacheRaw(revisionBeforeRollback), item.ID)
		}
		assert.Contains(t, res.Body.String(), `"can_publish":true`)
	})
	var logs []model.AuditLog
	require.NoError(t, model.LOG_DB.Where("category = ?", model.AuditCategoryOperation).Find(&logs).Error)
	require.NotEmpty(t, logs)
	data, err := common.Marshal(logs)
	require.NoError(t, err)
	assert.Contains(t, string(data), "model_detection.featured.publish")
	for kind, secret := range map[string]string{"viewer": member.AccessToken, "curator": curator.AccessToken, "session": curator.Session.SID, "prompt": "private prompt", "markup": "canvas", "round": own.ID, "cover": "iVBORw0KGgo", "version": version} {
		assert.False(t, bytes.Contains(data, []byte(secret)), "unexpected %s in audit", kind)
	}
	var count int64
	require.NoError(t, db.Model(&model.ModelDetectionRound{}).Count(&count).Error)
	assert.EqualValues(t, len(rounds), count)
	require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&count).Error)
	assert.Zero(t, count)
	for _, actor := range []*model.User{viewer, &admin, &other} {
		var current model.User
		require.NoError(t, db.First(&current, actor.Id).Error)
		assert.Equal(t, actor.Quota, current.Quota)
	}
}
