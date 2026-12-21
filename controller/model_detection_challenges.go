package controller

import (
	"crypto/hmac"
	"encoding/base64"
	"net/http"
	"strings"
	"time"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/modeldetection"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

const detectionTextLimit = 128 << 10

type detectionChallengeSet struct {
	Challenges []lmfpd.Challenge `json:"challenges"`
	Expires    int64             `json:"expires"`
}

type detectionOptions struct {
	Stream   bool `json:"stream"`
	Parallel bool `json:"parallel"`
	Relaxed  bool `json:"relaxed"`
	Auto     bool `json:"auto_verify"`
}

type detectionRunInput struct {
	TokenID       int              `json:"token_id"`
	Group         string           `json:"group,omitempty"`
	Model         string           `json:"model"`
	Preview       string           `json:"preview"`
	Options       detectionOptions `json:"options"`
	RetryUpstream bool             `json:"-"`
}

func detectionSignature(identity service.AuthIdentity, purpose, value string) string {
	binding, _ := common.Marshal(identity)
	key := common.GenerateHMACWithKey([]byte(common.SessionSecret), "new-api/model-detection/"+purpose+"/v1/"+string(binding))
	return common.GenerateHMACWithKey([]byte(key), value)
}

func PreviewModelDetection(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	if _, _, err := service.ValidateLoginSession(identity); err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	challenges, err := lmfpd.GenerateChallenges(3)
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}
	set := detectionChallengeSet{Challenges: challenges, Expires: time.Now().Add(time.Hour).Unix()}
	data, err := common.Marshal(set)
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}
	encoded := base64.RawURLEncoding.EncodeToString(data)
	common.ApiSuccess(c, gin.H{"preview": encoded + "." + detectionSignature(identity, "preview", encoded), "challenges": challenges})
}

func readDetectionPreview(identity service.AuthIdentity, preview string) (detectionChallengeSet, bool) {
	var set detectionChallengeSet
	body, signature, ok := strings.Cut(preview, ".")
	if !ok || len(body) > 12<<10 || !hmac.Equal([]byte(signature), []byte(detectionSignature(identity, "preview", body))) {
		return set, false
	}
	data, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil || common.Unmarshal(data, &set) != nil {
		return set, false
	}
	return set, len(set.Challenges) == 3 && time.Now().Unix() < set.Expires
}

func decodeDetectionInput(c *gin.Context, limit int64, fields ...string) (map[string]common.RawMessage, bool) {
	var payload map[string]common.RawMessage
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
	if c.Request.URL.RawQuery != "" || common.DecodeJsonBody(c.Request.Body, &payload) != nil || len(payload) != len(fields) {
		return nil, false
	}
	for _, key := range fields {
		if len(payload[key]) == 0 || string(payload[key]) == "null" {
			return nil, false
		}
	}
	return payload, true
}

func parseDetectionRun(c *gin.Context) (detectionRunInput, bool) {
	var input detectionRunInput
	payload, ok := decodeDetectionInput(c, 16<<10, "token_id", "model", "preview", "options")
	if !ok || common.Unmarshal(payload["token_id"], &input.TokenID) != nil || input.TokenID <= 0 ||
		common.Unmarshal(payload["model"], &input.Model) != nil ||
		common.Unmarshal(payload["preview"], &input.Preview) != nil || input.Model == "" || len(input.Model) > 1024 {
		return input, false
	}
	var options map[string]common.RawMessage
	if common.Unmarshal(payload["options"], &options) != nil || len(options) != 4 {
		return input, false
	}
	for key, dest := range map[string]*bool{"stream": &input.Options.Stream, "parallel": &input.Options.Parallel, "relaxed": &input.Options.Relaxed, "auto_verify": &input.Options.Auto} {
		if raw := options[key]; (string(raw) != "true" && string(raw) != "false") || common.Unmarshal(raw, dest) != nil {
			return input, false
		}
	}
	return input, true
}

type detectionEvidence struct {
	Index int    `json:"index"`
	Reply string `json:"reply"`
	Proof string `json:"proof"`
}

func detectionEvidenceProof(identity service.AuthIdentity, input detectionRunInput, roundID string, index int, reply string) string {
	value, _ := common.Marshal(struct {
		Preview, Group, Model, Round string
		Relaxed                      bool
		Index                        int
		Reply                        string
	}{input.Preview, input.Group, input.Model, roundID, input.Options.Relaxed, index, reply})
	return detectionSignature(identity, "evidence", string(value))
}

func VerifyModelDetection(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	var input detectionRunInput
	var evidence []detectionEvidence
	payload, ok := decodeDetectionInput(c, 18*detectionTextLimit+(16<<10), "group", "model", "preview", "relaxed", "evidence")
	if !ok || common.Unmarshal(payload["group"], &input.Group) != nil || common.Unmarshal(payload["model"], &input.Model) != nil ||
		common.Unmarshal(payload["preview"], &input.Preview) != nil || common.Unmarshal(payload["relaxed"], &input.Options.Relaxed) != nil ||
		common.Unmarshal(payload["evidence"], &evidence) != nil || len(evidence) == 0 || len(evidence) > 3 || input.Group == "" || len(input.Group) > 256 || input.Model == "" || len(input.Model) > 1024 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_target"})
		return
	}
	set, ok := readDetectionPreview(identity, input.Preview)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_preview"})
		return
	}
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	var replies [3]string
	var roundID string
	for _, sample := range evidence {
		round, signature, found := strings.Cut(sample.Proof, ".")
		if roundID == "" {
			roundID = round
		}
		if sample.Index < 1 || sample.Index > 3 || sample.Reply == "" || len(sample.Reply) > detectionTextLimit || replies[sample.Index-1] != "" ||
			!found || !validDetectionID(round) || round != roundID || !hmac.Equal([]byte(signature), []byte(detectionEvidenceProof(identity, input, round, sample.Index, sample.Reply))) {
			c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_evidence"})
			return
		}
		replies[sample.Index-1] = sample.Reply
	}
	release, status := acquireDetectionRound(c.Request.Context(), user.Id, detectionRoundTimeout)
	if release == nil {
		c.JSON(status, gin.H{"code": "detection_busy"})
		return
	}
	defer release()
	ctx := c.Request.Context()
	round, err := model.GetOwnedModelDetectionRound(ctx, roundID, user.Id)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	var snapshot detectionSnapshot
	if round.Kind != model.DetectionFingerprint || round.Execution != model.DetectionCompleted || round.TargetGroup != input.Group ||
		round.TargetModel != input.Model || round.VerifyUntil < time.Now().Unix() || common.UnmarshalJsonStr(string(round.Snapshot), &snapshot) != nil ||
		snapshot.Options == nil || snapshot.Options.Auto || snapshot.Options.Relaxed != input.Options.Relaxed || len(snapshot.Samples) != 3 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_evidence"})
		return
	}
	for i, sample := range snapshot.Samples {
		if (sample.State == "returned") != (replies[i] != "") {
			c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_evidence"})
			return
		}
	}
	if snapshot.Report != nil {
		common.ApiSuccess(c, snapshot.Report)
		return
	}
	detector, err := modeldetection.Load()
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "detection_unavailable"})
		return
	}
	report := scoreDetection(detector, input, set, replies)
	report.RoundID = round.ID
	snapshot.Report = &report
	body, err := common.Marshal(snapshot)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	updated, err := model.VerifyModelDetectionRound(ctx, roundID, user.Id, time.Now().Unix(), report.Status, string(body), len(report.Candidates) > 0)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	if !updated {
		c.JSON(http.StatusConflict, gin.H{"code": "invalid_evidence"})
		return
	}
	common.ApiSuccess(c, report)
}

func scoreDetection(detector *lmfpd.Detector, input detectionRunInput, set detectionChallengeSet, replies [3]string) detectionReport {
	outputs := make([]lmfpd.Output, 0, 3)
	for i, reply := range replies {
		expected := set.Challenges[i].ExpectedCount
		if reply != "" && len(lmfpd.ParseNumbers(reply)) >= max(80, (55*expected+99)/100) {
			outputs = append(outputs, lmfpd.Output{Text: reply, ExpectedCount: expected})
		}
	}
	report := detectionReport{Group: input.Group, Model: input.Model, Reference: detector.BuiltAt(), Revision: modeldetection.Revision(), Status: "no_samples", EvidenceInsufficient: true, Used: len(outputs)}
	if len(outputs) > 0 {
		analysis, err := detector.Analyze(outputs, !input.Options.Relaxed)
		if err != nil || analysis == nil {
			report.Status = "scoring_failed"
		} else {
			report.Status, report.Used, report.EvidenceInsufficient = analysis.Decision, analysis.UsedOutputs, analysis.Evidence.Insufficient
			report.Candidates = analysis.Results
		}
	}
	return report
}
