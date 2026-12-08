package controller

import (
	"context"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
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
	payload, ok := decodeDetectionInput(c, 4096, "group", "model", "preset")
	var group, name, presetID string
	if !ok || common.Unmarshal(payload["group"], &group) != nil || common.Unmarshal(payload["model"], &name) != nil ||
		common.Unmarshal(payload["preset"], &presetID) != nil || group == "" || name == "" || !validDetectionTargetNames(group, name) {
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
	ctx, cancel := context.WithTimeout(c.Request.Context(), detectionRoundTimeout)
	defer cancel()
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil || !service.IsUserSelectableGroup(user.Group, group) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	release, status := acquireDetectionRound(ctx, user.Id)
	if release == nil {
		c.JSON(status, gin.H{"code": "detection_busy"})
		return
	}
	defer release()
	targets, err := detectionTargets(ctx, group, name)
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}
	if len(targets[name]) == 0 {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	target := pickDetectionTarget(targets[name])
	if !target.stillAvailable(ctx) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	id, _, _ := executeDrawing(ctx, c.Request.Context(), user, target, preset, nil)
	if id == "" {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "history_unavailable"})
		return
	}
	common.ApiSuccess(c, gin.H{"id": id})
}

func executeDrawing(ctx, parent context.Context, user *model.UserBase, target modelDetectionTarget, preset drawingPreset, retry func() *model.UserBase) (string, bool, string) {
	group, name := target.group, target.model
	started := time.Now()
	round := model.ModelDetectionRound{
		ID: common.GetUUID(), OwnerID: user.Id, Kind: model.DetectionDrawing,
		TargetGroup: group, TargetModel: name, CreatedAt: started.Unix(), PresetID: preset.ID, PresetVersion: preset.Version,
		Deadline: started.Add(detectionRoundTimeout + 15*time.Second).Unix(), Execution: model.DetectionRunning,
	}
	prompt := preset.Prompt
	snapshot := detectionSnapshot{Version: 2, Prompt: prompt, Review: preset.Checks}
	initial, _ := common.Marshal(snapshot)
	round.Snapshot = model.LongText(initial)
	if err := model.CreateModelDetectionRound(ctx, &round); err != nil {
		return "", false, ""
	}
	run := func(account *model.UserBase) modelDetectionSampleResult {
		sampleCtx, cancel := context.WithTimeout(ctx, drawingSampleTimeout)
		defer cancel()
		return runModelDetectionSample(sampleCtx, account, &target, prompt, detectionSampleOptions{})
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
	if parent.Err() != nil {
		round.Execution, round.Result, round.Failure = model.DetectionCancelled, "", "cancelled"
		round.HasArtwork = false
		snapshot.Reply = ""
		raster = nil
	}
	snapshot.Elapsed = time.Since(started).Milliseconds()
	if !finishDetectionRound(round, snapshot, raster) {
		return "", false, ""
	}
	return round.ID, round.Result == "html", round.Failure
}
