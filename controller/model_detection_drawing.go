package controller

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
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
const drawingSaveGrace = 30 * time.Second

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
		model.DrawingMetadata
		InputVersion  string   `json:"input_version"`
		Works         int64    `json:"works"`
		ID            string   `json:"id"`
		Version       string   `json:"version"`
		Title         string   `json:"title,omitempty"`
		Prompt        string   `json:"prompt"`
		RequestPrompt string   `json:"request_prompt"`
		Checks        []string `json:"checks"`
		CustomReview  bool     `json:"custom_review,omitempty"`
	}
	counts, err := model.DrawingWorkCounts(c.Request.Context())
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	presets := make([]publicPreset, 0, len(bank))
	for _, preset := range bank {
		if preset.Enabled {
			presets = append(presets, publicPreset{
				DrawingMetadata: preset.DrawingMetadata, InputVersion: preset.InputVersion(), Works: counts[preset.ID], ID: preset.ID, Version: preset.Version, Title: preset.Title, Prompt: preset.Prompt,
				RequestPrompt: preset.RequestPrompt(), Checks: preset.Requirements(), CustomReview: true,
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
	submission := c.GetHeader("Idempotency-Key")
	version := c.GetHeader("X-Drawing-Version")
	if submission == "" {
		submission = common.GetUUID()
	} else if !drawingSubmission.MatchString(submission) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_submission"})
		return
	}
	matches := func(job model.DrawingJob) bool {
		return job.TokenID == tokenID && job.TargetModel == name && job.PresetID == presetID && (version == "" || job.InputVersion == version)
	}
	existing, err := model.FindDrawingSubmission(requestCtx, user.Id, submission)
	if err == nil {
		if !matches(existing) {
			c.JSON(http.StatusConflict, gin.H{"code": "submission_conflict"})
			return
		}
		common.ApiSuccess(c, existing)
		return
	}
	if !model.IsModelDetectionMissing(err) {
		detectionHistoryError(c, err)
		return
	}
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
	if version := c.GetHeader("X-Drawing-Version"); version != "" && version != preset.InputVersion() {
		c.JSON(http.StatusConflict, gin.H{"code": "preset_changed"})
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
	target, ok := selectDetectionTarget(requestCtx, user, token, name)
	if !ok || !target.stillAvailable(requestCtx) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	settings, err := model.ReadDrawingSettings(requestCtx)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	if drawingTokenBudget(settings, target.mapped, preset.RequestPrompt()) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_budget"})
		return
	}
	plan, err := common.Marshal(model.DrawingPlan{DrawingSettings: settings, ChannelID: target.channel.Id, KeyIndex: target.keyIndex, Mapped: target.mapped})
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	job := model.DrawingJob{ID: common.GetUUID(), OwnerID: user.Id, Submission: submission, TokenID: tokenID, TargetModel: name, TargetGroup: target.group, PresetID: preset.ID, InputVersion: preset.InputVersion(), Title: preset.Title, Settings: model.LongText(plan), Stage: "queued", CreatedAt: time.Now().Unix()}
	reserved := reserveDrawing(settings.InstanceLimit)
	_, busy := activeDetectionRounds.Load(user.Id)
	saved, err := model.SubmitDrawing(requestCtx, job, reserved && !busy)
	if err != nil || saved.ID != job.ID || !reserved {
		if reserved {
			releaseDrawing()
		}
		if errors.Is(err, model.ErrDrawingBusy) {
			c.JSON(http.StatusConflict, gin.H{"code": "detection_busy"})
			return
		}
		if err != nil {
			detectionHistoryError(c, err)
			return
		}
		if !matches(saved) {
			c.JSON(http.StatusConflict, gin.H{"code": "submission_conflict"})
			return
		}
		common.ApiSuccess(c, saved)
		return
	}
	launchDrawing(context.Background(), &job, settings, user, token, target, preset)
	common.ApiSuccess(c, job)
}

var drawingSubmission = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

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
	job, err := model.StopDrawingJob(c.Request.Context(), user.Id, id)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	if job.StopRequested && job.EndedAt == 0 {
		cancelDrawing(id)
	}
	common.ApiSuccess(c, gin.H{"cancelled": job.Stage == model.DetectionCancelled, "job": job})
}

func newDrawingRound(user *model.UserBase, target modelDetectionTarget, preset model.ModelDetectionDrawingPreset, started time.Time, source string, binding *detectionRoundBinding, settings model.DrawingSettings) (model.ModelDetectionRound, detectionSnapshot) {
	round := model.ModelDetectionRound{
		ID: common.GetUUID(), OwnerID: user.Id, Kind: model.DetectionDrawing, Source: source,
		TargetGroup: target.group, TargetModel: target.model, CreatedAt: started.Unix(),
		PresetID: preset.ID, PresetVersion: preset.Version,
		Deadline:  started.Add(time.Duration(settings.Seconds)*time.Second + drawingSaveGrace).Unix(),
		Execution: model.DetectionRunning,
	}
	snapshot := detectionSnapshot{
		Version: 2, Source: source, Binding: binding, PresetTitle: preset.Title,
		Prompt: preset.RequestPrompt(), Review: preset.Requirements(), CustomReview: true,
		InputVersion: preset.InputVersion(), TemplateVersion: model.DrawingTemplateVersion, Technology: preset.Technology,
	}
	initial, _ := common.Marshal(snapshot)
	round.Snapshot = model.LongText(initial)
	return round, snapshot
}

func executeDrawing(ctx context.Context, user *model.UserBase, target modelDetectionTarget, preset model.ModelDetectionDrawingPreset, retry func() *model.UserBase, settings model.DrawingSettings) (string, bool, string) {
	round, snapshot := newDrawingRound(user, target, preset, time.Now(), model.DetectionDrawingSitePoll, nil, settings)
	if err := model.CreateModelDetectionRound(ctx, &round); err != nil {
		return "", false, ""
	}
	return executeDrawingRun(ctx, nil, &round, snapshot, target, user, nil, retry, settings)
}

func executeDrawingRun(ctx context.Context, job *model.DrawingJob, round *model.ModelDetectionRound, snapshot detectionSnapshot, target modelDetectionTarget, user *model.UserBase, token *model.Token, retry func() *model.UserBase, settings model.DrawingSettings) (string, bool, string) {
	started := time.Now()
	var pending strings.Builder
	lastSave := started
	flush := func() error {
		if job == nil || pending.Len() == 0 {
			return nil
		}
		saveCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := model.AppendDrawing(saveCtx, job, pending.String()); err != nil {
			return err
		}
		pending.Reset()
		lastSave = time.Now()
		return nil
	}
	progress := func(delta string) error {
		if job == nil {
			return nil
		}
		pending.WriteString(delta)
		if job.Bytes == 0 || pending.Len() >= 32<<10 || time.Since(lastSave) >= 400*time.Millisecond {
			return flush()
		}
		return nil
	}
	run := func(account *model.UserBase) modelDetectionSampleResult {
		return runModelDetectionSample(ctx, account, token, &target, snapshot.Prompt, detectionSampleOptions{settings: settings, drawing: true, stream: true, responses: true, progress: progress})
	}
	var result modelDetectionSampleResult
	if job != nil && model.AdvanceDrawing(ctx, *job, "waiting") != nil {
		result = modelDetectionSampleResult{failure: "interrupted", diagnostics: &relaycommon.ModelDetectionDiagnostics{Stage: relaycommon.ModelDetectionStageLocalCancel}}
	} else {
		result = run(user)
	}
	if (result.failure == detectionUpstreamError || result.failure == "transport_failed") && retry != nil && ctx.Err() == nil {
		if account := retry(); account != nil && target.stillAvailable(ctx) {
			result = run(account)
		}
	}
	if err := flush(); err != nil {
		result.failure = "storage_failed"
	}
	if job != nil {
		_ = model.AdvanceDrawing(ctx, *job, "checking")
	}
	round.Execution, round.Failure = model.DetectionFailed, result.failure
	markup := ""
	if result.failure == "" {
		markup = featuredMarkup(result.reply)
		round.Execution, round.Result, round.HasArtwork = model.DetectionCompleted, "html", true
	}
	diagnostics := result.diagnostics
	if ctx.Err() == context.DeadlineExceeded {
		round.Execution, round.Result, round.Failure, round.HasArtwork, markup = model.DetectionFailed, "", detectionTimeout, false, ""
		diagnostics.Stage = relaycommon.ModelDetectionStageLocalTimeout
	}
	saveCtx, cancel := context.WithTimeout(context.Background(), drawingSaveGrace)
	defer cancel()
	if job != nil {
		_ = model.AdvanceDrawing(saveCtx, *job, "saving")
	}
	snapshot.Elapsed = time.Since(started).Milliseconds()
	for attempt := range 3 {
		if job != nil {
			current, err := model.DrawingJobForUser(saveCtx, job.OwnerID, job.ID)
			if err != nil {
				continue
			}
			if current.EndedAt != 0 || current.Worker != job.Worker {
				return "", false, "interrupted"
			}
			if current.StopRequested {
				round.Execution, round.Result, round.Failure, round.HasArtwork, markup = model.DetectionCancelled, "", "cancelled", false, ""
				diagnostics.Stage = relaycommon.ModelDetectionStageLocalCancel
			}
		}
		snapshot.ContentBytes = int64(len(markup))
		data, err := common.Marshal(snapshot)
		if err != nil {
			return "", false, "storage_failed"
		}
		round.Snapshot = model.LongText(data)
		round.EndedAt = time.Now().Unix()
		if err = model.CommitDrawing(saveCtx, job, *round, markup, settings.Drafts); err == nil {
			if round.Failure != "" {
				logger.LogWarn(ctx, common.LogText("drawing detection failed: round=%s request=%s stage=%s upstream_status=%d code=%s elapsed_ms=%d bytes=%d", round.ID, diagnostics.RequestID, diagnostics.Stage, diagnostics.UpstreamStatus, round.Failure, snapshot.Elapsed, len(result.reply)))
			}
			return round.ID, round.HasArtwork, round.Failure
		}
		if attempt == 1 {
			round.Execution, round.Result, round.Failure, round.HasArtwork, markup = model.DetectionFailed, "", "storage_failed", false, ""
		}
	}
	logger.LogWarn(ctx, common.LogText("drawing detection save failed: round=%s", round.ID))
	return "", false, "storage_failed"
}
