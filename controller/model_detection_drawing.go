package controller

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

type drawingPreset struct {
	ID      string   `json:"id"`
	Version string   `json:"version"`
	Prompt  string   `json:"prompt"`
	Checks  []string `json:"checks"`
}

// Drawing requests can take longer than fingerprint samples while preserving the
// complete model response for the interactive preview.
const drawingSampleTimeout = 165 * time.Second

var drawingPresets = []drawingPreset{
	{"flamingo-bike", "2", "创建一个 HTML，用 SVG 绘制一只大火烈鸟和一只小火烈鸟骑双人自行车的 2D 动画，不需要任何测试。", []string{"flamingo_pair", "tandem_bike", "wheel_rotation"}},
	{"solar-eclipse", "2", "用 SVG 做一段日食循环动画，让月球从左向右掠过画面中央的太阳，依次呈现初亏、全食和复圆。", []string{"moon_direction", "occlusion", "eclipse_phases"}},
	{"metro-transfer", "2", "用 SVG 做一段双线地铁动画，让两列车分别沿直轨和弯轨驶入同一座换乘站，依次停靠后按原顺序驶离。", []string{"track_following", "station_stop", "departure_order"}},
	{"gear-train", "2", "用 SVG 做一段循环动画，让 8 齿、16 齿和 24 齿的三个齿轮依次啮合转动，最左侧齿轮顺时针匀速旋转。", []string{"tooth_counts", "opposite_rotation", "speed_ratio", "seamless_loop"}},
}

var drawingCancelMu sync.Mutex
var drawingCancels = map[string]context.CancelFunc{}

func registerDrawingCancel(id string, cancel context.CancelFunc) {
	drawingCancelMu.Lock()
	drawingCancels[id] = cancel
	drawingCancelMu.Unlock()
}

func unregisterDrawingCancel(id string) {
	drawingCancelMu.Lock()
	delete(drawingCancels, id)
	drawingCancelMu.Unlock()
}

// cancelDrawing asks the in-flight drawing round to stop. It reports whether a
// local execution was still registered; the round itself records the outcome.
func cancelDrawing(id string) bool {
	drawingCancelMu.Lock()
	cancel, ok := drawingCancels[id]
	drawingCancelMu.Unlock()
	if ok {
		cancel()
	}
	return ok
}

func ModelDetectionDrawingPresets(c *gin.Context) {
	if detectionHistoryAuthorized(c) {
		presets := make([]struct {
			drawingPreset
			RequestPrompt string `json:"request_prompt"`
		}, len(drawingPresets))
		for i, preset := range drawingPresets {
			presets[i].drawingPreset = preset
			presets[i].RequestPrompt = preset.Prompt
		}
		common.ApiSuccess(c, presets)
	}
}

func StartModelDetectionDrawing(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	payload, ok := decodeDetectionInput(c, 4096, "token_id", "model", "preset")
	var tokenID int
	var name, presetID string
	if !ok || common.Unmarshal(payload["token_id"], &tokenID) != nil || tokenID <= 0 ||
		common.Unmarshal(payload["model"], &name) != nil ||
		common.Unmarshal(payload["preset"], &presetID) != nil || name == "" || !validDetectionTargetNames("", name) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_target"})
		return
	}
	var preset drawingPreset
	for _, candidate := range drawingPresets {
		if candidate.ID == presetID {
			preset = candidate
			break
		}
	}
	if preset.ID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_preset"})
		return
	}
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	token, err := model.GetTokenByIds(tokenID, user.Id)
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	if _, err := model.ValidateUserToken(token.GetFullKey()); err != nil ||
		token.ModelLimitsEnabled && !middleware.TokenModelLimitAllows(token.GetModelLimitsMap(), name) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	requestCtx := c.Request.Context()
	target, ok := selectDetectionTarget(requestCtx, user, token, name)
	if !ok || !target.stillAvailable(requestCtx) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	release, status := acquireDetectionRound(requestCtx, user.Id)
	if release == nil {
		c.JSON(status, gin.H{"code": "detection_busy"})
		return
	}
	binding := &detectionRoundBinding{TokenID: token.Id, ChannelID: target.channel.Id, ChannelKeyIndex: target.keyIndex}
	round, snapshot := newDrawingRound(user, target, preset, time.Now(), binding)
	if err := model.CreateModelDetectionRound(requestCtx, &round); err != nil {
		release()
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "history_unavailable"})
		return
	}
	// The round runs detached from the request so an idle proxy timeout cannot
	// cancel a long drawing generation. Stop is delivered through cancelDrawing.
	runCtx, cancel := context.WithTimeout(context.Background(), detectionRoundTimeout)
	registerDrawingCancel(round.ID, cancel)
	go func() {
		defer release()
		defer unregisterDrawingCancel(round.ID)
		defer cancel()
		executeDrawingRun(runCtx, runCtx, &round, snapshot, target, preset, user, token, nil)
	}()
	common.ApiSuccess(c, gin.H{"id": round.ID})
}

func StopModelDetectionDrawing(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	payload, ok := decodeDetectionInput(c, 1024, "id")
	var id string
	if !ok || common.Unmarshal(payload["id"], &id) != nil || !validDetectionID(id) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_id"})
		return
	}
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	if _, err := model.GetOwnedModelDetectionRound(c.Request.Context(), id, user.Id); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"code": "not_found"})
		return
	}
	common.ApiSuccess(c, gin.H{"cancelled": cancelDrawing(id)})
}

func newDrawingRound(user *model.UserBase, target modelDetectionTarget, preset drawingPreset, started time.Time, binding *detectionRoundBinding) (model.ModelDetectionRound, detectionSnapshot) {
	round := model.ModelDetectionRound{
		ID: common.GetUUID(), OwnerID: user.Id, Kind: model.DetectionDrawing,
		TargetGroup: target.group, TargetModel: target.model, CreatedAt: started.Unix(),
		PresetID: preset.ID, PresetVersion: preset.Version,
		Deadline:  started.Add(detectionRoundTimeout + 15*time.Second).Unix(),
		Execution: model.DetectionRunning,
	}
	snapshot := detectionSnapshot{Version: 2, Binding: binding, Prompt: preset.Prompt, Review: preset.Checks}
	initial, _ := common.Marshal(snapshot)
	round.Snapshot = model.LongText(initial)
	return round, snapshot
}

func executeDrawing(ctx, parent context.Context, user *model.UserBase, target modelDetectionTarget, preset drawingPreset, retry func() *model.UserBase) (string, bool, string) {
	round, snapshot := newDrawingRound(user, target, preset, time.Now(), nil)
	if err := model.CreateModelDetectionRound(ctx, &round); err != nil {
		return "", false, ""
	}
	return executeDrawingRun(ctx, parent, &round, snapshot, target, preset, user, nil, retry)
}

func executeDrawingRun(ctx, parent context.Context, round *model.ModelDetectionRound, snapshot detectionSnapshot, target modelDetectionTarget, preset drawingPreset, user *model.UserBase, token *model.Token, retry func() *model.UserBase) (string, bool, string) {
	started := time.Unix(round.CreatedAt, 0)
	prompt := preset.Prompt
	run := func(account *model.UserBase) modelDetectionSampleResult {
		sampleCtx, cancel := context.WithTimeout(ctx, drawingSampleTimeout)
		defer cancel()
		return runModelDetectionSample(sampleCtx, account, token, &target, prompt, detectionSampleOptions{diagnostics: true})
	}
	result := run(user)
	if result.failure == detectionUpstreamError && retry != nil && ctx.Err() == nil {
		if account := retry(); account != nil && target.stillAvailable(ctx) {
			result = run(account)
		}
	}
	var raster []byte
	switch {
	case result.failure != "":
		round.Execution, round.Failure = model.DetectionFailed, result.failure
	default:
		round.Execution, round.Result = model.DetectionCompleted, "html"
		round.HasArtwork = true
		snapshot.Reply = result.reply
	}
	diagnostics := result.diagnostics
	if parentErr := parent.Err(); parentErr != nil {
		round.Execution, round.Result, round.Failure = model.DetectionCancelled, "", "cancelled"
		round.HasArtwork = false
		snapshot.Reply = ""
		raster = nil
		diagnostics.Stage = relaycommon.ModelDetectionStageLocalCancel
		if parentErr == context.DeadlineExceeded {
			diagnostics.Stage = relaycommon.ModelDetectionStageLocalTimeout
		}
	}
	if round.Failure != "" {
		logger.LogWarn(ctx, common.LogText("drawing detection failed: round=%s request=%s stage=%s upstream_status=%d code=%s",
			round.ID, diagnostics.RequestID, diagnostics.Stage, diagnostics.UpstreamStatus, round.Failure))
	}
	snapshot.Elapsed = time.Since(started).Milliseconds()
	if !finishDetectionRound(*round, snapshot, raster) {
		return "", false, ""
	}
	return round.ID, round.Result == "html", round.Failure
}
