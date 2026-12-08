package controller

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/modeldetection"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/model_setting"
	"github.com/gin-gonic/gin"
)

// A fingerprint sample asks the model to emit a few hundred numbers; on a busy
// upstream the first requests repeatedly exceeded the old 60s window and were
// recorded as sample_timeout (0/expected, not scored). Give each sample enough
// headroom, and raise the round budget so three sequential samples still fit.
const detectionRoundTimeout = 400 * time.Second
const detectionSampleTimeout = 120 * time.Second

var activeDetectionRounds sync.Map
var detectionRoundSlots = make(chan struct{}, 8)
var releaseDetectionLease = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`

// A local cap bounds work and memory on this process. Redis, when configured,
// also excludes duplicate rounds across gateway replicas.
func acquireDetectionRound(ctx context.Context, userID int) (func(), int) {
	if _, busy := activeDetectionRounds.LoadOrStore(userID, struct{}{}); busy {
		return nil, http.StatusConflict
	}
	select {
	case detectionRoundSlots <- struct{}{}:
	default:
		activeDetectionRounds.Delete(userID)
		return nil, http.StatusTooManyRequests
	}
	release := func() { <-detectionRoundSlots; activeDetectionRounds.Delete(userID) }
	if !common.RedisEnabled || common.RDB == nil {
		return release, 0
	}
	key, owner := fmt.Sprintf("model-detection:round:%d", userID), common.NewRequestId()
	ok, err := common.RDB.SetNX(ctx, key, owner, detectionRoundTimeout+30*time.Second).Result()
	if err != nil {
		release()
		return nil, http.StatusServiceUnavailable
	}
	if !ok {
		release()
		return nil, http.StatusConflict
	}
	return func() {
		defer release()
		cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = common.RDB.Eval(cleanup, releaseDetectionLease, []string{key}, owner).Err()
	}, 0
}

func detectionChannelModel(channel *model.Channel, name string) (string, bool) {
	if channel.Status != common.ChannelStatusEnabled || channel.Type != constant.ChannelTypeOpenAI ||
		model_setting.GetGlobalSettings().PassThroughRequestEnabled || channel.GetSetting().PassThroughBodyEnabled ||
		service.ShouldChatCompletionsUseResponsesGlobal(channel.Id, channel.Type, name) {
		return "", false
	}
	c := &gin.Context{}
	c.Set("model_mapping", channel.GetModelMapping())
	info := &relaycommon.RelayInfo{OriginModelName: name, ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: name}}
	if helper.ModelMappedHelper(c, info, nil) != nil {
		return "", false
	}
	mapped := info.UpstreamModelName
	// The first adapter covers plain Chat Completions names, not host-private model modifiers.
	if mapped == "" || strings.ContainsAny(name, "@") || strings.ContainsAny(mapped, "@") ||
		common.IsImageGenerationModel(mapped) || !slices.Contains(common.GetEndpointTypesByChannelType(channel.Type, mapped), constant.EndpointTypeOpenAI) ||
		strings.HasPrefix(mapped, "text-embedding-") || strings.HasPrefix(mapped, "whisper-") || strings.HasPrefix(mapped, "tts-") {
		return "", false
	}
	return mapped, true
}

func detectionChannelKeys(channel *model.Channel) []string {
	if !channel.ChannelInfo.IsMultiKey {
		return []string{channel.Key}
	}
	return channel.GetKeys()
}

// This query is used for both the picker and start, and matches exact model
// names advertised by the concrete group (never an inferred alias).
func detectionTargets(ctx context.Context, group, name string) (map[string][]modelDetectionTarget, error) {
	query := model.DB.WithContext(ctx).Where(map[string]any{"group": group, "enabled": true})
	if name != "" {
		query = query.Where("model = ?", name)
	}
	var abilities []model.Ability
	if err := query.Find(&abilities).Error; err != nil {
		return nil, err
	}
	ids := make([]int, 0, len(abilities))
	seen := make(map[int]bool)
	for _, ability := range abilities {
		if !seen[ability.ChannelId] {
			ids = append(ids, ability.ChannelId)
			seen[ability.ChannelId] = true
		}
	}
	out := make(map[string][]modelDetectionTarget)
	if len(ids) == 0 {
		return out, nil
	}
	channels := make(map[int]*model.Channel, len(ids))
	for ids := range slices.Chunk(ids, 500) {
		var batch []*model.Channel
		if err := model.DB.WithContext(ctx).Where("id IN ? AND type = ? AND status = ?", ids, constant.ChannelTypeOpenAI, common.ChannelStatusEnabled).Find(&batch).Error; err != nil {
			return nil, err
		}
		for _, channel := range batch {
			channels[channel.Id] = channel
		}
	}
	for _, ability := range abilities {
		channel := channels[ability.ChannelId]
		if channel == nil || ability.Group != group || (name != "" && ability.Model != name) {
			continue
		}
		mapped, ok := detectionChannelModel(channel, ability.Model)
		if !ok {
			continue
		}
		if common.MemoryCacheEnabled && !model.IsChannelEnabledForGroupModel(group, ability.Model, channel.Id) {
			continue
		}
		for i, key := range detectionChannelKeys(channel) {
			if strings.TrimSpace(key) == "" || !detectionKeyEnabled(channel, i, key) {
				continue
			}
			target := modelDetectionTarget{group: group, model: ability.Model, mapped: mapped, channel: channel, key: key, keyIndex: i, weight: ability.Weight}
			if ability.Priority != nil {
				target.priority = *ability.Priority
			}
			out[ability.Model] = append(out[ability.Model], target)
			break
		}
	}
	return out, nil
}

func detectionKeyEnabled(channel *model.Channel, index int, key string) bool {
	keys := detectionChannelKeys(channel)
	if index >= len(keys) || keys[index] != key || channel.Status != common.ChannelStatusEnabled {
		return false
	}
	if status, ok := channel.ChannelInfo.MultiKeyStatusList[index]; channel.ChannelInfo.IsMultiKey && ok && status != common.ChannelStatusEnabled {
		return false
	}
	if common.MemoryCacheEnabled {
		lock := model.GetChannelPollingLock(channel.Id)
		lock.Lock()
		defer lock.Unlock()
		cached, err := model.CacheGetChannel(channel.Id)
		if err != nil || cached.Status != common.ChannelStatusEnabled {
			return false
		}
		keys := detectionChannelKeys(cached)
		if index >= len(keys) || keys[index] != key {
			return false
		}
		if status, ok := cached.ChannelInfo.MultiKeyStatusList[index]; cached.ChannelInfo.IsMultiKey && ok && status != common.ChannelStatusEnabled {
			return false
		}
	}
	return true
}

func (target *modelDetectionTarget) stillAvailable(ctx context.Context) bool {
	var current model.Channel
	if err := model.DB.WithContext(ctx).First(&current, target.channel.Id).Error; err != nil {
		return false
	}
	var ability model.Ability
	if err := model.DB.WithContext(ctx).Where(map[string]any{"group": target.group, "model": target.model, "channel_id": current.Id, "enabled": true}).Take(&ability).Error; err != nil || ability.Group != target.group || ability.Model != target.model {
		return false
	}
	mapped, ok := detectionChannelModel(&current, target.model)
	return ok && mapped == target.mapped && current.GetBaseURL() == target.channel.GetBaseURL() &&
		current.GetModelMapping() == target.channel.GetModelMapping() && current.OtherSettings == target.channel.OtherSettings &&
		sameDetectionSetting(current.Setting, target.channel.Setting) && sameDetectionSetting(current.ParamOverride, target.channel.ParamOverride) &&
		sameDetectionSetting(current.HeaderOverride, target.channel.HeaderOverride) && sameDetectionSetting(current.OpenAIOrganization, target.channel.OpenAIOrganization) &&
		(!common.MemoryCacheEnabled || model.IsChannelEnabledForGroupModel(target.group, target.model, current.Id)) && detectionKeyEnabled(&current, target.keyIndex, target.key)
}

func sameDetectionSetting(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func ModelDetectionModels(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	group := c.Query("group")
	if !service.IsUserSelectableGroup(common.GetContextKeyString(c, constant.ContextKeyUserGroup), group) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	targets, err := detectionTargets(c.Request.Context(), group, "")
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}
	_ = identity
	models := make([]string, 0, len(targets))
	for name := range targets {
		models = append(models, name)
	}
	slices.Sort(models)
	common.ApiSuccess(c, models)
}

type detectionSampleEvent struct {
	Index    int    `json:"index"`
	State    string `json:"state"`
	Prompt   string `json:"prompt"`
	Reply    string `json:"reply,omitempty"`
	Expected int    `json:"expected"`
	Parsed   int    `json:"parsed"`
	Minimum  int    `json:"minimum"`
	Used     bool   `json:"used"`
	Failure  string `json:"failure,omitempty"`
	Proof    string `json:"proof,omitempty"`
}

type detectionReport struct {
	RoundID              string                 `json:"round_id,omitempty"`
	Group                string                 `json:"group"`
	Model                string                 `json:"model"`
	Reference            string                 `json:"reference"`
	Revision             string                 `json:"revision"`
	Status               string                 `json:"status"`
	Used                 int                    `json:"used"`
	EvidenceInsufficient bool                   `json:"evidence_insufficient"`
	Candidates           []lmfpd.AnalysisResult `json:"candidates"`
}

func StartModelDetection(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	input, ok := parseDetectionRun(c)
	if !ok || !validDetectionTargetNames(input.Group, input.Model) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_target"})
		return
	}
	set, ok := readDetectionPreview(identity, input.Preview)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_preview"})
		return
	}
	group, name := input.Group, input.Model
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
	candidates := targets[name]
	if len(candidates) == 0 {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	target := pickDetectionTarget(candidates)
	detector, err := modeldetection.Load()
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}

	var writerMu sync.Mutex
	parent := c.Request.Context()
	send := func(event string, data any) bool {
		writerMu.Lock()
		defer writerMu.Unlock()
		if event == "history_error" && data == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": "history_unavailable"})
			return false
		}
		if parent.Err() != nil {
			return false
		}
		if !c.Writer.Written() {
			c.Header("Cache-Control", "no-store, no-transform")
			c.Header("X-Accel-Buffering", "no")
			c.Header("Content-Type", "text/event-stream; charset=utf-8")
		}
		rc := http.NewResponseController(c.Writer)
		_ = rc.SetWriteDeadline(time.Now().Add(5 * time.Second))
		defer func() { _ = rc.SetWriteDeadline(time.Time{}) }()
		body, err := common.Marshal(data)
		if err != nil {
			return false
		}
		if _, err = fmt.Fprintf(c.Writer, "event: %s\ndata: %s\n\n", event, body); err != nil {
			cancel()
			return false
		}
		c.Writer.Flush()
		return true
	}
	executeFingerprint(ctx, parent, user, target, input, set, detector, func() *model.UserBase {
		_, current, err := service.ValidateLoginSession(identity)
		if err != nil || !service.IsUserSelectableGroup(current.Group, group) {
			return nil
		}
		return current
	}, func(roundID string, index int, reply string) string {
		return roundID + "." + detectionEvidenceProof(identity, input, roundID, index, reply)
	}, send)
}

func executeFingerprint(ctx, parent context.Context, user *model.UserBase, target modelDetectionTarget, input detectionRunInput, set detectionChallengeSet, detector *lmfpd.Detector, authorize func() *model.UserBase, proof func(string, int, string) string, send func(string, any) bool) bool {
	group, name := input.Group, input.Model

	now := time.Now()
	round := model.ModelDetectionRound{
		ID: common.GetUUID(), OwnerID: user.Id, Kind: model.DetectionFingerprint,
		TargetGroup: group, TargetModel: name, CreatedAt: now.Unix(),
		Deadline: now.Add(detectionRoundTimeout + 15*time.Second).Unix(), Execution: model.DetectionRunning,
	}
	snapshot := detectionSnapshot{Version: 1, Options: &input.Options, Samples: make([]detectionSampleSummary, 3)}
	for i, challenge := range set.Challenges {
		snapshot.Samples[i] = detectionSampleSummary{Index: i + 1, State: "queued", Expected: challenge.ExpectedCount}
	}
	initial, _ := common.Marshal(snapshot)
	round.Snapshot = model.LongText(initial)
	if err := model.CreateModelDetectionRound(ctx, &round); err != nil {
		send("history_error", nil)
		return false
	}
	var snapshotMu sync.Mutex
	recordSample := func(sample detectionSampleEvent) {
		snapshotMu.Lock()
		defer snapshotMu.Unlock()
		snapshot.Samples[sample.Index-1] = detectionSampleSummary{
			Index: sample.Index, State: sample.State, Expected: sample.Expected,
			Parsed: sample.Parsed, Minimum: sample.Minimum, Used: sample.Used, Failure: sample.Failure,
		}
		data, _ := common.Marshal(snapshot)
		writeCtx, done := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer done()
		_ = model.SaveModelDetectionProgress(writeCtx, round.ID, string(data))
	}
	finished := false
	defer func() {
		if !finished {
			if parent.Err() != nil {
				round.Execution, round.Failure = model.DetectionCancelled, "cancelled"
			} else if round.Execution == model.DetectionRunning {
				round.Execution, round.Failure = model.DetectionFailed, "interrupted"
			}
			_ = finishDetectionRound(round, snapshot, nil)
		}
	}()

	parallel := input.Options.Parallel
	if parallel && common.RedisEnabled && setting.ModelRequestRateLimitEnabled {
		success := setting.ModelRequestRateLimitSuccessCount
		if _, limit, found := setting.GetGroupRateLimit(group); found {
			success = limit
		}
		parallel = success <= 0
	}
	if parallel != input.Options.Parallel && !send("serial", gin.H{}) {
		return false
	}
	var replies [3]string
	var workers sync.WaitGroup
	var stopMu sync.Mutex
	stopReason := ""
	retried := false
	if input.RetryUpstream {
		parallel = false
	}
	roundID := round.ID
	for i, challenge := range set.Challenges {
		if !send("sample", detectionSampleEvent{Index: i + 1, State: "queued", Prompt: challenge.Prompt, Expected: challenge.ExpectedCount}) {
			return false
		}
	}
	for i, challenge := range set.Challenges {
		sample := detectionSampleEvent{Index: i + 1, State: "running", Prompt: challenge.Prompt, Expected: challenge.ExpectedCount}
		stopMu.Lock()
		reason := stopReason
		stopMu.Unlock()
		current := authorize()
		if reason == "" {
			if ctx.Err() != nil {
				reason = detectionTimeout
			} else if current == nil || !target.stillAvailable(ctx) {
				reason = "target_unavailable"
			}
		}
		if parent.Err() != nil {
			break
		}
		stopMu.Lock()
		if stopReason == "" {
			stopReason = reason
		}
		reason = stopReason
		stopMu.Unlock()
		if reason != "" {
			sample.State, sample.Failure = "stopped", reason
			recordSample(sample)
			if !send("sample", sample) {
				break
			}
			continue
		}
		if !send("sample", sample) {
			break
		}
		run := func() {
			runSample := func(account *model.UserBase) modelDetectionSampleResult {
				step, end := context.WithTimeout(ctx, detectionSampleTimeout)
				defer end()
				return runModelDetectionSample(step, account, &target, sample.Prompt, detectionSampleOptions{
					stream: input.Options.Stream, relaxed: input.Options.Relaxed, expected: sample.Expected,
					update: func(reply string, parsed int) {
						progress := sample
						progress.Reply, progress.Parsed = reply, parsed
						send("sample", progress)
					},
				})
			}
			result := runSample(current)
			if result.failure == detectionUpstreamError && input.RetryUpstream && !retried && ctx.Err() == nil {
				if account := authorize(); account != nil && target.stillAvailable(ctx) {
					retried = true
					result = runSample(account)
				}
			}
			sample.Reply = result.reply
			sample.Parsed = len(lmfpd.ParseNumbers(result.reply))
			if result.failure != "" {
				sample.State, sample.Failure = "failed", result.failure
				if result.failure == detectionNoQuota || result.failure == detectionRateLimited {
					stopMu.Lock()
					if stopReason == "" {
						stopReason = result.failure
					}
					stopMu.Unlock()
				}
			} else {
				sample.State = "returned"
				sample.Minimum = max(80, (55*sample.Expected+99)/100)
				sample.Used = sample.Parsed >= sample.Minimum
				replies[i] = result.reply
				if !input.Options.Auto {
					sample.Proof = proof(roundID, sample.Index, result.reply)
				}
			}
			recordSample(sample)
			send("sample", sample)
		}
		if parallel {
			workers.Go(run)
		} else {
			run()
		}
	}
	workers.Wait()
	if parent.Err() != nil {
		return false
	}
	for i := range snapshot.Samples {
		if snapshot.Samples[i].State == "queued" {
			snapshot.Samples[i].State = "stopped"
		}
	}
	round.Execution = model.DetectionCompleted
	if slices.ContainsFunc(snapshot.Samples, func(sample detectionSampleSummary) bool { return sample.State == "returned" }) {
		if !input.Options.Auto {
			round.Result, round.VerifyUntil = model.DetectionAwaiting, set.Expires
		}
	} else {
		round.Execution, round.Failure = model.DetectionFailed, "no_samples"
		for _, sample := range snapshot.Samples {
			if sample.Failure != "" {
				round.Failure = sample.Failure
				break
			}
		}
	}
	if input.Options.Auto {
		report := scoreDetection(detector, input, set, replies)
		report.RoundID = round.ID
		snapshot.Report, round.Result = &report, report.Status
		round.HasReport = len(report.Candidates) > 0
	}
	if !finishDetectionRound(round, snapshot, nil) {
		send("history_error", gin.H{"id": round.ID})
		return false
	}
	finished = true
	if snapshot.Report != nil {
		send("report", snapshot.Report)
	} else {
		send("complete", gin.H{"id": round.ID})
	}
	return round.Execution == model.DetectionCompleted
}

func pickDetectionTarget(targets []modelDetectionTarget) modelDetectionTarget {
	highest := targets[0].priority
	for _, target := range targets {
		highest = max(highest, target.priority)
	}
	var total int
	for _, target := range targets {
		if target.priority == highest {
			total += int(min(target.weight, 10000)) + 10
		}
	}
	draw := common.GetRandomInt(total)
	for _, target := range targets {
		if target.priority != highest {
			continue
		}
		draw -= int(min(target.weight, 10000)) + 10
		if draw < 0 {
			return target
		}
	}
	return targets[0]
}
