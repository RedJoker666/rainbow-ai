package controller

import (
	"context"
	"net/http"
	"slices"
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

// Drawing requests can take longer than fingerprint samples while preserving the
// complete model response for the interactive preview.
const drawingSampleTimeout = 10 * time.Minute
const drawingRoundTimeout = drawingSampleTimeout + 10*time.Second

// Scheduled benchmark runs keep the fixed baseline; the editable bank is for
// manually selected drawings and does not change the dashboard polling setup.
var drawingPresets = model.DefaultModelDetectionDrawingPresets()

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
	if !detectionHistoryAuthorized(c) {
		return
	}
	bank, err := model.ReadModelDetectionDrawingPresets(c.Request.Context())
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	type publicPreset struct {
		ID            string   `json:"id"`
		Version       string   `json:"version"`
		Title         string   `json:"title,omitempty"`
		Prompt        string   `json:"prompt"`
		RequestPrompt string   `json:"request_prompt"`
		Checks        []string `json:"checks"`
		CustomReview  bool     `json:"custom_review,omitempty"`
	}
	presets := make([]publicPreset, 0, len(bank))
	for _, preset := range bank {
		if preset.Enabled {
			presets = append(presets, publicPreset{
				ID: preset.ID, Version: preset.Version, Title: preset.Title, Prompt: preset.Prompt,
				RequestPrompt: preset.RequestPrompt(), Checks: preset.Checks, CustomReview: preset.CustomReview,
			})
		}
	}
	c.Header("Cache-Control", "private, no-store")
	common.ApiSuccess(c, presets)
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
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	requestCtx := c.Request.Context()
	bank, err := model.ReadModelDetectionDrawingPresets(requestCtx)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	index := slices.IndexFunc(bank, func(preset model.ModelDetectionDrawingPreset) bool { return preset.ID == presetID && preset.Enabled })
	if index < 0 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_preset"})
		return
	}
	preset := bank[index]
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
	target, ok := selectDetectionTarget(requestCtx, user, token, name)
	if !ok || !target.stillAvailable(requestCtx) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	release, status := acquireDetectionRound(requestCtx, user.Id, drawingRoundTimeout)
	if release == nil {
		c.JSON(status, gin.H{"code": "detection_busy"})
		return
	}
	binding := &detectionRoundBinding{TokenID: token.Id, ChannelID: target.channel.Id, ChannelKeyIndex: target.keyIndex}
	round, snapshot := newDrawingRound(user, target, preset, time.Now(), model.DetectionDrawingManual, binding)
	if err := model.CreateModelDetectionRound(requestCtx, &round); err != nil {
		release()
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "history_unavailable"})
		return
	}
	// The round runs detached from the request so an idle proxy timeout cannot
	// cancel a long drawing generation. Stop is delivered through cancelDrawing.
	runCtx, cancel := context.WithTimeout(context.Background(), drawingRoundTimeout)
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

func newDrawingRound(user *model.UserBase, target modelDetectionTarget, preset model.ModelDetectionDrawingPreset, started time.Time, source string, binding *detectionRoundBinding) (model.ModelDetectionRound, detectionSnapshot) {
	round := model.ModelDetectionRound{
		ID: common.GetUUID(), OwnerID: user.Id, Kind: model.DetectionDrawing,
		TargetGroup: target.group, TargetModel: target.model, CreatedAt: started.Unix(),
		PresetID: preset.ID, PresetVersion: preset.Version,
		Deadline:  started.Add(drawingRoundTimeout + 15*time.Second).Unix(),
		Execution: model.DetectionRunning,
	}
	snapshot := detectionSnapshot{
		Version: 2, Source: source, Binding: binding, PresetTitle: preset.Title,
		Prompt: preset.RequestPrompt(), Review: slices.Clone(preset.Checks), CustomReview: preset.CustomReview,
	}
	initial, _ := common.Marshal(snapshot)
	round.Snapshot = model.LongText(initial)
	return round, snapshot
}

func executeDrawing(ctx, parent context.Context, user *model.UserBase, target modelDetectionTarget, preset model.ModelDetectionDrawingPreset, retry func() *model.UserBase) (string, bool, string) {
	round, snapshot := newDrawingRound(user, target, preset, time.Now(), model.DetectionDrawingSitePoll, nil)
	if err := model.CreateModelDetectionRound(ctx, &round); err != nil {
		return "", false, ""
	}
	return executeDrawingRun(ctx, parent, &round, snapshot, target, preset, user, nil, retry)
}

func executeDrawingRun(ctx, parent context.Context, round *model.ModelDetectionRound, snapshot detectionSnapshot, target modelDetectionTarget, preset model.ModelDetectionDrawingPreset, user *model.UserBase, token *model.Token, retry func() *model.UserBase) (string, bool, string) {
	started := time.Unix(round.CreatedAt, 0)
	prompt := preset.RequestPrompt()
	run := func(account *model.UserBase) modelDetectionSampleResult {
		sampleCtx, cancel := context.WithTimeout(ctx, drawingSampleTimeout)
		defer cancel()
		// Use the Responses API because the upstream will not send headers for a
		// long Chat Completions generation until it is done (Cloudflare 524).
		return runModelDetectionSample(sampleCtx, account, token, &target, prompt, detectionSampleOptions{drawing: true, stream: true, responses: true})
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
