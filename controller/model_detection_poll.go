package controller

import (
	"context"
	"slices"
	"time"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/modeldetection"
	"github.com/QuantumNous/new-api/service"
)

type modelDetectionPollHandler struct{}

func (modelDetectionPollHandler) Type() string  { return model.SystemTaskTypeModelDetection }
func (modelDetectionPollHandler) Enabled() bool { return model.CurrentModelDetectionSettings().Enabled }
func (modelDetectionPollHandler) Interval() time.Duration {
	return time.Duration(model.CurrentModelDetectionSettings().IntervalMinutes) * time.Minute
}
func (modelDetectionPollHandler) NewPayload() any { return nil }

func (modelDetectionPollHandler) Run(ctx context.Context, task *model.SystemTask, runnerID string) {
	settings := model.CurrentModelDetectionSettings()
	if !settings.Enabled {
		finishSystemTaskHandler(task, runnerID, model.SystemTaskStatusFailed, nil, nil)
		return
	}
	var state struct {
		NextDrawing int `json:"next_drawing"`
	}
	if err := model.PreviousSystemTaskState(ctx, task, &state); err != nil {
		finishSystemTaskHandler(task, runnerID, model.SystemTaskStatusFailed, nil, err)
		return
	}
	preset := drawingPresets[max(0, state.NextDrawing)%len(drawingPresets)]
	state.NextDrawing = (max(0, state.NextDrawing)%len(drawingPresets) + 1) % len(drawingPresets)
	if err := model.UpdateSystemTaskState(task.TaskID, runnerID, state); err != nil {
		finishSystemTaskHandler(task, runnerID, model.SystemTaskStatusFailed, nil, err)
		return
	}
	completed, failed := 0, 0
	quotaExhausted := false
	for _, name := range settings.Poll {
		if ctx.Err() != nil || quotaExhausted {
			break
		}
		// Recheck authorization before each dispatch, including the billing identity
		// and the latest selection. No browser credentials are created or stored.
		authorize := func() *model.UserBase {
			current, err := model.ReadModelDetectionSettings(ctx)
			if err != nil || !current.Enabled || current.PollingAdminID != settings.PollingAdminID || !slices.Contains(current.Poll, name) {
				return nil
			}
			user, err := model.GetUserById(current.PollingAdminID, false)
			if err != nil || user.Role < common.RoleAdminUser || user.Status != common.UserStatusEnabled || !service.IsUserSelectableGroup(user.Group, name.TargetGroup) {
				return nil
			}
			return user.ToBaseUser()
		}
		runTarget := func(kind string) bool {
			var execution model.DrawingSettings
			roundTimeout := detectionRoundTimeout
			if kind == model.DetectionDrawing {
				var err error
				execution, err = model.ReadDrawingSettings(ctx)
				if err != nil {
					return false
				}
				if !reserveDrawing(execution.InstanceLimit) {
					return false
				}
				defer releaseDrawing()
				roundTimeout = time.Duration(execution.Seconds) * time.Second
			}
			step, cancel := context.WithTimeout(ctx, roundTimeout)
			defer cancel()
			user := authorize()
			if user == nil || step.Err() != nil {
				return false
			}
			release, _ := acquireDetectionRound(step, user.Id, roundTimeout)
			if release == nil {
				return false
			}
			defer release()
			targets, err := detectionTargets(step, name.TargetGroup, name.TargetModel)
			if err != nil || len(targets[name.TargetModel]) == 0 {
				return false
			}
			target := pickDetectionTarget(targets[name.TargetModel])
			if kind == model.DetectionDrawing {
				user = authorize()
				if user == nil || !target.stillAvailable(step) {
					return false
				}
				_, ok, failure := executeDrawing(step, user, target, preset, authorize, execution)
				quotaExhausted = failure == detectionNoQuota
				return ok
			}
			detector, err := modeldetection.Load()
			if err != nil {
				return false
			}
			challenges, err := lmfpd.GenerateChallenges(3)
			if err != nil {
				return false
			}
			input := detectionRunInput{Group: name.TargetGroup, Model: name.TargetModel, Options: detectionOptions{Auto: true, Relaxed: true}, RetryUpstream: true}
			return executeFingerprint(step, ctx, user, target, input, detectionChallengeSet{Challenges: challenges}, detector, func() (*model.UserBase, *model.Token) {
				return authorize(), nil
			}, nil, func(event string, value any) bool {
				if sample, ok := value.(detectionSampleEvent); event == "sample" && ok && sample.Failure == detectionNoQuota {
					quotaExhausted = true
				}
				return ctx.Err() == nil
			})
		}
		for _, kind := range []string{model.DetectionFingerprint, model.DetectionDrawing} {
			if ctx.Err() != nil || quotaExhausted {
				break
			}
			if runTarget(kind) {
				completed++
			} else {
				failed++
			}
		}
	}
	status := model.SystemTaskStatusSucceeded
	if failed > 0 || ctx.Err() != nil {
		status = model.SystemTaskStatusFailed
	}
	finishSystemTaskHandler(task, runnerID, status, map[string]int{"completed": completed, "failed": failed}, nil)
}
