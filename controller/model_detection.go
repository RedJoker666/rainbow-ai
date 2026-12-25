package controller

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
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
	"github.com/QuantumNous/new-api/setting/ratio_setting"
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
func acquireDetectionRound(ctx context.Context, userID int, roundTimeout time.Duration) (func(), int) {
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
	ok, err := common.RDB.SetNX(ctx, key, owner, roundTimeout+30*time.Second).Result()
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

type detectionKeyOption struct {
	ID    int    `json:"id"`
	Name  string `json:"name"`
	Group string `json:"group"`
}

func ModelDetectionKeyOptions(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}

	pageInfo := common.GetPageQuery(c)
	query := model.DB.WithContext(c.Request.Context()).Model(&model.Token{}).
		Where("user_id = ? AND status = ?", user.Id, common.TokenStatusEnabled).
		Where("(expired_time = -1 OR expired_time >= ?)", common.GetTimestamp()).
		Where("(unlimited_quota = ? OR remain_quota > 0)", true)
	var total int64
	if err := query.Count(&total).Error; err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}
	var options []detectionKeyOption
	if err := query.Select("id", "name", "group").Order("id DESC").
		Offset(pageInfo.GetStartIdx()).Limit(pageInfo.GetPageSize()).Find(&options).Error; err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(options)
	common.ApiSuccess(c, pageInfo)
}

func detectionTokenGroups(c *gin.Context, userGroup string, token *model.Token) ([]string, bool) {
	if token == nil || userGroup == "" {
		return nil, false
	}
	if token.Group == "" {
		return []string{userGroup}, true
	}
	if !service.GroupInUserUsableGroups(userGroup, token.Group) || (token.Group != "auto" && !ratio_setting.ContainsGroupRatio(token.Group)) {
		return nil, false
	}
	if token.Group != "auto" {
		return []string{token.Group}, true
	}
	if token.AutoGroups != "" {
		autoGroups, err := token.GetAutoGroups()
		if err != nil {
			return nil, false
		}
		common.SetContextKey(c, constant.ContextKeyTokenAutoGroups, autoGroups)
	}
	return service.GetRequestAutoGroups(c, userGroup), true
}

func selectDetectionTarget(ctx context.Context, user *model.UserBase, token *model.Token, modelName string) (modelDetectionTarget, bool) {
	if token == nil || token.ModelLimitsEnabled && !middleware.TokenModelLimitAllows(token.GetModelLimitsMap(), modelName) {
		return modelDetectionTarget{}, false
	}
	routeContext, _ := gin.CreateTestContext(httptest.NewRecorder())
	routeContext.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	user.WriteContext(routeContext)
	if err := middleware.SetupContextForToken(routeContext, token); err != nil {
		return modelDetectionTarget{}, false
	}
	groups, ok := detectionTokenGroups(routeContext, user.Group, token)
	if !ok || len(groups) == 0 {
		return modelDetectionTarget{}, false
	}
	tokenGroup := token.Group
	if tokenGroup == "" {
		tokenGroup = user.Group
	}
	common.SetContextKey(routeContext, constant.ContextKeyUsingGroup, tokenGroup)
	channel, selectedGroup, selectErr := service.SelectChannelForRequest(routeContext, modelName, &service.RetryParam{
		Ctx: routeContext, TokenGroup: tokenGroup, ModelName: modelName,
		RequestPath: routeContext.Request.URL.Path, Retry: common.GetPointer(0),
	})
	if selectErr != nil || channel == nil {
		return modelDetectionTarget{}, false
	}
	if selectedGroup == "" {
		selectedGroup = tokenGroup
	}
	if !slices.Contains(groups, selectedGroup) {
		return modelDetectionTarget{}, false
	}
	targets, err := detectionTargets(ctx, selectedGroup, modelName)
	if err != nil {
		return modelDetectionTarget{}, false
	}
	for _, target := range targets[modelName] {
		if target.channel.Id == channel.Id {
			return target, true
		}
	}
	return modelDetectionTarget{}, false
}

func authorizeDetectionToken(identity service.AuthIdentity, tokenID int, target modelDetectionTarget) (*model.UserBase, *model.Token) {
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		return nil, nil
	}
	token, err := model.GetTokenByIds(tokenID, user.Id)
	if err != nil {
		return nil, nil
	}
	if _, err := model.ValidateUserToken(token.GetFullKey()); err != nil || token.ModelLimitsEnabled && !middleware.TokenModelLimitAllows(token.GetModelLimitsMap(), target.model) {
		return nil, nil
	}
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	groups, ok := detectionTokenGroups(ctx, user.Group, token)
	if !ok || !slices.Contains(groups, target.group) {
		return nil, nil
	}
	return user, token
}

func ModelDetectionKeyModels(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	tokenID, err := strconv.Atoi(c.Query("token_id"))
	if err != nil || tokenID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_token"})
		return
	}
	token, err := model.GetTokenByIds(tokenID, user.Id)
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	if _, err := model.ValidateUserToken(token.GetFullKey()); err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}

	groups, ok := detectionTokenGroups(c, user.Group, token)
	if !ok {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}

	limits := token.GetModelLimitsMap()
	models := make([]string, 0)
	seen := make(map[string]struct{})
	for _, group := range groups {
		targets, err := detectionTargets(c.Request.Context(), group, "")
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
			return
		}
		for name := range targets {
			if token.ModelLimitsEnabled && !middleware.TokenModelLimitAllows(limits, name) {
				continue
			}
			if _, exists := seen[name]; exists {
				continue
			}
			seen[name] = struct{}{}
			models = append(models, name)
		}
	}
	slices.Sort(models)
	common.ApiSuccess(c, models)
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
	if !ok || !validDetectionTargetNames("", input.Model) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_target"})
		return
	}
	set, ok := readDetectionPreview(identity, input.Preview)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_preview"})
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), detectionRoundTimeout)
	defer cancel()
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	token, err := model.GetTokenByIds(input.TokenID, user.Id)
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	if _, err := model.ValidateUserToken(token.GetFullKey()); err != nil || token.ModelLimitsEnabled && !middleware.TokenModelLimitAllows(token.GetModelLimitsMap(), input.Model) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	target, ok := selectDetectionTarget(ctx, user, token, input.Model)
	if !ok || !target.stillAvailable(ctx) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	input.Group = target.group
	input.TokenID = token.Id
	release, status := acquireDetectionRound(ctx, user.Id, detectionRoundTimeout)
	if release == nil {
		c.JSON(status, gin.H{"code": "detection_busy"})
		return
	}
	defer release()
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
	executeFingerprint(ctx, parent, user, target, input, set, detector, func() (*model.UserBase, *model.Token) {
		return authorizeDetectionToken(identity, input.TokenID, target)
	}, func(roundID string, index int, reply string) string {
		return roundID + "." + detectionEvidenceProof(identity, input, roundID, index, reply)
	}, send)
}

// RerunModelDetectionSample re-runs a single failed fingerprint sample inside
// an existing round, optionally recomputing an automatic report. It backs the
// per-sample "Resample" action and the polling retry path.
func RerunModelDetectionSample(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	payload, ok := decodeDetectionInput(c, 64<<10, "group", "model", "preview", "index", "relaxed", "round_id")
	var input detectionRunInput
	var index int
	var relaxed bool
	var roundID string
	bad := !ok ||
		common.Unmarshal(payload["group"], &input.Group) != nil ||
		common.Unmarshal(payload["model"], &input.Model) != nil ||
		common.Unmarshal(payload["preview"], &input.Preview) != nil ||
		common.Unmarshal(payload["index"], &index) != nil ||
		common.Unmarshal(payload["relaxed"], &relaxed) != nil ||
		common.Unmarshal(payload["round_id"], &roundID) != nil
	if bad || !validDetectionTargetNames(input.Group, input.Model) || !validDetectionID(roundID) || index < 1 || index > 3 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_target"})
		return
	}
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil || !service.IsUserSelectableGroup(user.Group, input.Group) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	set, ok := readDetectionPreview(identity, input.Preview)
	if !ok || set.Challenges[index-1].Prompt == "" {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_preview"})
		return
	}
	ctx := c.Request.Context()
	round, err := model.GetOwnedModelDetectionRound(ctx, roundID, user.Id)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	var snapshot detectionSnapshot
	if round.Kind != model.DetectionFingerprint || round.TargetGroup != input.Group || round.TargetModel != input.Model ||
		common.UnmarshalJsonStr(string(round.Snapshot), &snapshot) != nil || snapshot.Options == nil || len(snapshot.Samples) != 3 || snapshot.Binding == nil {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_target"})
		return
	}
	boundToken, tokenErr := model.GetTokenByIds(snapshot.Binding.TokenID, user.Id)
	if tokenErr != nil || boundToken == nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	validatedToken, validationErr := model.ValidateUserToken(boundToken.GetFullKey())
	if validationErr != nil || validatedToken == nil || boundToken.ModelLimitsEnabled && !middleware.TokenModelLimitAllows(boundToken.GetModelLimitsMap(), input.Model) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	input.TokenID = boundToken.Id
	input.Options = *snapshot.Options
	input.Options.Relaxed = relaxed
	if input.Options.Auto && len(snapshot.Replies) != 3 {
		c.JSON(http.StatusConflict, gin.H{"code": "resample_unavailable"})
		return
	}
	release, status := acquireDetectionRound(ctx, user.Id, detectionRoundTimeout)
	if release == nil {
		c.JSON(status, gin.H{"code": "detection_busy"})
		return
	}
	defer release()
	targets, err := detectionTargets(ctx, input.Group, input.Model)
	if err != nil || len(targets[input.Model]) == 0 {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	var target modelDetectionTarget
	for _, candidate := range targets[input.Model] {
		if candidate.channel.Id == snapshot.Binding.ChannelID && candidate.keyIndex == snapshot.Binding.ChannelKeyIndex {
			target = candidate
			break
		}
	}
	if target.channel == nil || !target.stillAvailable(ctx) {
		c.JSON(http.StatusForbidden, gin.H{"code": "target_unavailable"})
		return
	}
	challenge := set.Challenges[index-1]
	sample := detectionSampleEvent{Index: index, State: "running", Prompt: challenge.Prompt, Expected: challenge.ExpectedCount}
	step, cancel := context.WithTimeout(ctx, detectionSampleTimeout)
	result := runModelDetectionSample(step, user, boundToken, &target, challenge.Prompt, detectionSampleOptions{
		stream: input.Options.Stream, relaxed: input.Options.Relaxed, expected: challenge.ExpectedCount,
	})
	cancel()
	sample.Reply = result.reply
	sample.Parsed = len(lmfpd.ParseNumbers(result.reply))
	if result.failure != "" {
		sample.State, sample.Failure = "failed", result.failure
	} else {
		sample.State = "returned"
		sample.Minimum = max(80, (55*sample.Expected+99)/100)
		sample.Used = sample.Parsed >= sample.Minimum
		if !input.Options.Auto {
			sample.Proof = roundID + "." + detectionEvidenceProof(identity, input, roundID, index, result.reply)
		}
	}
	snapshot.Samples[index-1] = detectionSampleSummary{
		Index: index, State: sample.State, Expected: sample.Expected,
		Parsed: sample.Parsed, Minimum: sample.Minimum, Used: sample.Used, Failure: sample.Failure,
	}
	if len(snapshot.Replies) != 3 {
		snapshot.Replies = make([]string, 3)
	}
	snapshot.Replies[index-1] = sample.Reply
	hasReturned := slices.ContainsFunc(snapshot.Samples, func(item detectionSampleSummary) bool { return item.State == "returned" })
	if hasReturned {
		round.Execution = model.DetectionCompleted
		if !input.Options.Auto {
			round.Result, round.VerifyUntil = model.DetectionAwaiting, set.Expires
		}
	} else {
		round.Execution, round.Result = model.DetectionFailed, "no_samples"
	}
	if input.Options.Auto {
		detector, err := modeldetection.Load()
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
			return
		}
		challenges := make([]lmfpd.Challenge, 3)
		for i, item := range snapshot.Samples {
			challenges[i] = lmfpd.Challenge{ExpectedCount: item.Expected}
		}
		var replies [3]string
		copy(replies[:], snapshot.Replies)
		report := scoreDetection(detector, input, detectionChallengeSet{Challenges: challenges}, replies)
		report.RoundID = roundID
		snapshot.Report = &report
		round.Result = report.Status
		round.HasReport = len(report.Candidates) > 0
	}
	data, err := common.Marshal(snapshot)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "history_unavailable"})
		return
	}
	round.Snapshot = model.LongText(data)
	round.EndedAt = time.Now().Unix()
	writeCtx, done := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer done()
	if err := model.UpdateModelDetectionRoundResult(writeCtx, round); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "history_unavailable"})
		return
	}
	common.ApiSuccess(c, gin.H{"sample": sample, "report": snapshot.Report})
}

func executeFingerprint(ctx, parent context.Context, user *model.UserBase, target modelDetectionTarget, input detectionRunInput, set detectionChallengeSet, detector *lmfpd.Detector, authorize func() (*model.UserBase, *model.Token), proof func(string, int, string) string, send func(string, any) bool) bool {
	group, name := input.Group, input.Model

	now := time.Now()
	round := model.ModelDetectionRound{
		ID: common.GetUUID(), OwnerID: user.Id, Kind: model.DetectionFingerprint,
		TargetGroup: group, TargetModel: name, CreatedAt: now.Unix(),
		Deadline: now.Add(detectionRoundTimeout + 15*time.Second).Unix(), Execution: model.DetectionRunning,
	}
	round.Source = model.DetectionDrawingManual
	if input.RetryUpstream {
		round.Source = model.DetectionDrawingSitePoll
	}
	snapshot := detectionSnapshot{Version: 1, Options: &input.Options, Samples: make([]detectionSampleSummary, 3), Replies: make([]string, 3)}
	if input.TokenID > 0 {
		snapshot.Binding = &detectionRoundBinding{TokenID: input.TokenID, ChannelID: target.channel.Id, ChannelKeyIndex: target.keyIndex}
	}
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
		if len(snapshot.Replies) != 3 {
			snapshot.Replies = make([]string, 3)
		}
		if sample.State == "returned" && sample.Reply != "" {
			snapshot.Replies[sample.Index-1] = sample.Reply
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
		current, currentToken := authorize()
		if reason == "" {
			if ctx.Err() != nil {
				reason = detectionTimeout
			} else if current == nil || input.TokenID > 0 && currentToken == nil || !target.stillAvailable(ctx) {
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
			runSample := func(account *model.UserBase, sampleToken *model.Token) modelDetectionSampleResult {
				step, end := context.WithTimeout(ctx, detectionSampleTimeout)
				defer end()
				return runModelDetectionSample(step, account, sampleToken, &target, sample.Prompt, detectionSampleOptions{
					stream: input.Options.Stream, relaxed: input.Options.Relaxed, expected: sample.Expected,
					update: func(reply string, parsed int) {
						progress := sample
						progress.Reply, progress.Parsed = reply, parsed
						send("sample", progress)
					},
				})
			}
			result := runSample(current, currentToken)
			if (result.failure == detectionUpstreamError || result.failure == detectionTimeout) && input.RetryUpstream && !retried && ctx.Err() == nil {
				if account, retryToken := authorize(); account != nil && (input.TokenID == 0 || retryToken != nil) && target.stillAvailable(ctx) {
					retried = true
					result = runSample(account, retryToken)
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
		send("complete", gin.H{"id": round.ID, "group": input.Group})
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
