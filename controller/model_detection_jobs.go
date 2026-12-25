package controller

import (
	"context"
	"errors"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"
)

var drawingWorkers atomic.Int32

func reserveDrawing(limit int) bool {
	for {
		current := drawingWorkers.Load()
		if int(current) >= limit {
			return false
		}
		if drawingWorkers.CompareAndSwap(current, current+1) {
			return true
		}
	}
}
func releaseDrawing() { drawingWorkers.Add(-1) }

func StartDrawingWorkers() {
	go func() {
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for now := range ticker.C {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			if err := dispatchDrawings(ctx, now); err != nil {
				logger.LogWarn(ctx, common.LogText("drawing queue unavailable"))
			}
			cancel()
		}
	}()
}

func dispatchDrawings(ctx context.Context, now time.Time) error {
	if err := model.RecoverDrawingJobs(ctx, now.Unix()); err != nil {
		return err
	}
	jobs, err := model.QueuedDrawings(ctx)
	if err != nil || len(jobs) == 0 {
		return err
	}
	limits, err := model.ReadDrawingSettings(ctx)
	if err != nil {
		return err
	}
	bank, err := model.ReadModelDetectionDrawingPresets(ctx)
	if err != nil {
		return err
	}
	for _, job := range jobs {
		if !reserveDrawing(limits.InstanceLimit) {
			break
		}
		if err := dispatchQueuedDrawing(ctx, &job, limits, bank); err != nil {
			return err
		}
	}
	return nil
}

func dispatchQueuedDrawing(ctx context.Context, job *model.DrawingJob, limits model.DrawingSettings, bank []model.ModelDetectionDrawingPreset) error {
	launched := false
	defer func() {
		if !launched {
			releaseDrawing()
		}
	}()
	plan, err := job.Plan()
	if err != nil {
		return model.FailQueuedDrawing(ctx, job.ID, "invalid_settings")
	}
	var preset model.ModelDetectionDrawingPreset
	for _, item := range bank {
		if item.Enabled && item.ID == job.PresetID && item.InputVersion() == job.InputVersion {
			preset = item
			break
		}
	}
	if preset.ID == "" {
		return model.FailQueuedDrawing(ctx, job.ID, "preset_changed")
	}
	account, err := model.GetUserById(job.OwnerID, false)
	if err != nil && !model.IsModelDetectionMissing(err) {
		return err
	}
	if err != nil || account.Status != common.UserStatusEnabled {
		return model.FailQueuedDrawing(ctx, job.ID, "target_unavailable")
	}
	token, err := model.GetTokenByIds(job.TokenID, job.OwnerID)
	if err != nil || token.ModelLimitsEnabled && !middleware.TokenModelLimitAllows(token.GetModelLimitsMap(), job.TargetModel) {
		return model.FailQueuedDrawing(ctx, job.ID, "target_unavailable")
	}
	if _, err := model.ValidateUserToken(token.GetFullKey()); err != nil {
		return model.FailQueuedDrawing(ctx, job.ID, "target_unavailable")
	}
	user := account.ToBaseUser()
	selected, ok := selectDetectionTarget(ctx, user, token, job.TargetModel)
	if !ok || selected.group != job.TargetGroup {
		return model.FailQueuedDrawing(ctx, job.ID, "target_unavailable")
	}
	targets, err := detectionTargets(ctx, job.TargetGroup, job.TargetModel)
	if err != nil {
		return err
	}
	for _, target := range targets[job.TargetModel] {
		if target.channel.Id != plan.ChannelID || target.keyIndex != plan.KeyIndex || target.mapped != plan.Mapped || !target.stillAvailable(ctx) {
			continue
		}
		plan.UserLimit = limits.UserLimit
		launched = true
		launchDrawing(ctx, job, plan.DrawingSettings, user, token, target, preset)
		return nil
	}
	return model.FailQueuedDrawing(ctx, job.ID, "target_unavailable")
}

// A reservation is transferred to the worker only after its round and lease
// are visible together. The HTTP caller retains its own copy of the receipt.
func launchDrawing(ctx context.Context, job *model.DrawingJob, settings model.DrawingSettings, user *model.UserBase, token *model.Token, target modelDetectionTarget, preset model.ModelDetectionDrawingPreset) {
	duration := time.Duration(settings.Seconds) * time.Second
	var release func()
	if settings.UserLimit == 1 {
		release, _ = acquireDetectionRound(ctx, user.Id, duration)
		if release == nil {
			releaseDrawing()
			return
		}
	}
	binding := &detectionRoundBinding{TokenID: token.Id, ChannelID: target.channel.Id, ChannelKeyIndex: target.keyIndex}
	round, snapshot := newDrawingRound(user, target, preset, time.Now(), model.DetectionDrawingManual, binding, settings)
	round.ID = job.ID
	if err := model.ClaimDrawing(ctx, job, &round, settings.UserLimit); err != nil {
		if release != nil {
			release()
		}
		releaseDrawing()
		return
	}
	runCtx, cancel := context.WithTimeout(context.Background(), duration)
	registerDrawingCancel(job.ID, cancel)
	go func(owned model.DrawingJob) {
		defer releaseDrawing()
		if release != nil {
			defer release()
		}
		defer unregisterDrawingCancel(owned.ID)
		defer cancel()
		done := make(chan struct{})
		defer func() { cancel(); <-done }()
		go func(claim model.DrawingJob) {
			defer close(done)
			ticker := time.NewTicker(2 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-runCtx.Done():
					return
				case <-ticker.C:
					if err := model.AdvanceDrawing(runCtx, claim, ""); err != nil {
						cancel()
						return
					}
				}
			}
		}(owned)
		executeDrawingRun(runCtx, &owned, &round, snapshot, target, user, token, nil, settings)
	}(*job)
}

func DrawingTasks(c *gin.Context) {
	user, _, ok := detectionHistoryViewer(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	id := c.Param("id")
	if id == "" {
		jobs, err := model.ListDrawingJobs(ctx, user.Id)
		if err != nil {
			detectionHistoryError(c, err)
			return
		}
		common.ApiSuccess(c, jobs)
		return
	}
	if !validDetectionID(id) {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	job, err := model.DrawingJobForUser(ctx, user.Id, id)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	if c.Param("resource") == "" {
		common.ApiSuccess(c, job)
		return
	}
	if c.Param("resource") != "code" {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	offset, err := strconv.ParseInt(c.DefaultQuery("offset", "0"), 10, 64)
	if err != nil || offset < 0 || offset > job.Bytes {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	end := min(job.Bytes, offset+(256<<10))
	if c.Query("download") == "true" {
		offset = 0
		end = job.Bytes
	}
	var data string
	for range 4 {
		data, err = model.DrawingBytes(ctx, id, offset, end)
		if !errors.Is(err, model.ErrDrawingConflict) || end == job.Bytes {
			break
		}
		end--
	}
	if err != nil {
		c.AbortWithStatus(http.StatusConflict)
		return
	}
	if c.Query("download") == "true" {
		c.Header("Content-Disposition", "attachment; filename=drawing-"+id+".txt")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(data))
		return
	}
	common.ApiSuccess(c, gin.H{"offset": offset, "next": end, "code": data})
}
