package controller

import (
	"context"
	"encoding/base64"
	"net/http"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

type detectionSampleSummary struct {
	Index    int    `json:"index"`
	State    string `json:"state"`
	Expected int    `json:"expected"`
	Parsed   int    `json:"parsed"`
	Minimum  int    `json:"minimum"`
	Used     bool   `json:"used"`
	Failure  string `json:"failure,omitempty"`
}

type detectionArtworkCheck struct {
	Rule   string `json:"rule"`
	Passed bool   `json:"passed"`
}

type detectionRoundBinding struct {
	TokenID         int `json:"token_id"`
	ChannelID       int `json:"channel_id"`
	ChannelKeyIndex int `json:"channel_key_index"`
}

type detectionSnapshot struct {
	Version      int                      `json:"version"`
	Source       string                   `json:"source,omitempty"`
	Binding      *detectionRoundBinding   `json:"binding,omitempty"`
	Options      *detectionOptions        `json:"options,omitempty"`
	Samples      []detectionSampleSummary `json:"samples,omitempty"`
	Report       *detectionReport         `json:"report,omitempty"`
	Checks       []detectionArtworkCheck  `json:"checks,omitempty"`
	Replies      []string                 `json:"replies,omitempty"`
	Elapsed      int64                    `json:"elapsed_ms,omitempty"`
	Prompt       string                   `json:"prompt,omitempty"`
	Review       []string                 `json:"visual_review,omitempty"`
	Reply        string                   `json:"reply,omitempty"`
	PresetTitle  string                   `json:"preset_title,omitempty"`
	CustomReview bool                     `json:"custom_review,omitempty"`
}

// Terminal writes survive a disconnect and retry only the database transaction.
func finishDetectionRound(round model.ModelDetectionRound, snapshot detectionSnapshot, png []byte) bool {
	data, err := common.Marshal(snapshot)
	if err != nil {
		return false
	}
	round.EndedAt, round.Snapshot = time.Now().Unix(), model.LongText(data)
	for range 2 {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		updated, err := model.FinishModelDetectionRound(ctx, round, png)
		cancel()
		if err == nil {
			return updated
		}
	}
	return false
}

func validDetectionTargetNames(group, name string) bool {
	return utf8.ValidString(group) && utf8.ValidString(name) && utf8.RuneCountInString(group) <= 64 && utf8.RuneCountInString(name) <= 255
}

func validDetectionID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

type detectionHistoryQuery struct {
	model.ModelDetectionFilter
	limit  int
	cursor string
}

func parseDetectionHistory(c *gin.Context, overview bool) (detectionHistoryQuery, bool) {
	var query detectionHistoryQuery
	identity, _ := middleware.GetSessionAuthIdentity(c)
	query.limit = 20
	if overview {
		query.limit = 12
	}
	for key, values := range c.Request.URL.Query() {
		if len(values) != 1 {
			return query, false
		}
		value := values[0]
		switch key {
		case "kind":
			if overview || value != model.DetectionFingerprint && value != model.DetectionDrawing {
				return query, false
			}
			query.Kind = value
		case "scope":
			if overview || value != "all" && value != "mine" {
				return query, false
			}
			if value == "mine" {
				query.OwnerID = identity.UserID
			}
		case "group":
			query.Group = value
		case "model":
			query.Model = value
		case "status":
			switch value {
			case "", model.DetectionRunning, model.DetectionCompleted, model.DetectionFailed, model.DetectionCancelled, model.DetectionInterrupted:
				query.Status = value
			default:
				return query, false
			}
		case "preset":
			if overview || len(value) > 48 {
				return query, false
			}
			query.Preset = value
		case "limit":
			limit, err := strconv.Atoi(value)
			if err != nil || limit < 1 || limit > query.limit {
				return query, false
			}
			query.limit = limit
		case "cursor":
			query.cursor = value
		default:
			return query, false
		}
	}
	return query, (overview || query.Kind != "") && (query.Preset == "" || query.Kind == model.DetectionDrawing) && validDetectionTargetNames(query.Group, query.Model)
}

func detectionHistoryError(c *gin.Context, err error) {
	if model.IsModelDetectionMissing(err) {
		c.JSON(http.StatusNotFound, gin.H{"code": "record_not_found"})
		return
	}
	c.JSON(http.StatusServiceUnavailable, gin.H{"code": "history_unavailable"})
}

func detectionHistoryViewer(c *gin.Context) (*model.UserBase, bool, bool) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return nil, false, false
	}
	_, user, err := service.ValidateLoginSession(identity)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return nil, false, false
	}
	return user, user.Role >= common.RoleAdminUser, true
}

// detectionHistoryAuthorized keeps session validation for endpoints that only
// need an authenticated viewer, not per-round ownership filtering.
func detectionHistoryAuthorized(c *gin.Context) bool {
	_, _, ok := detectionHistoryViewer(c)
	return ok
}

func decodeDetectionCursor(text string, target any) bool {
	if text == "" {
		return true
	}
	if len(text) > 4096 {
		return false
	}
	decoded, err := base64.RawURLEncoding.DecodeString(text)
	return err == nil && common.Unmarshal(decoded, target) == nil
}

func encodeDetectionCursor(value any) string {
	body, _ := common.Marshal(value)
	return base64.RawURLEncoding.EncodeToString(body)
}

func ListModelDetectionHistory(c *gin.Context) {
	user, admin, ok := detectionHistoryViewer(c)
	if !ok {
		return
	}
	query, valid := parseDetectionHistory(c, false)
	if !admin {
		query.OwnerID = user.Id
	}
	var cursor model.ModelDetectionCursor
	if !valid || !decodeDetectionCursor(query.cursor, &cursor) || query.cursor != "" && (!validDetectionID(cursor.ID) || cursor.CreatedAt <= 0) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_filter"})
		return
	}
	ctx := c.Request.Context()
	if err := model.RecoverModelDetectionRounds(ctx, time.Now().Unix()); err != nil {
		detectionHistoryError(c, err)
		return
	}
	rows, err := model.ListModelDetectionRounds(ctx, query.ModelDetectionFilter, cursor, query.limit+1)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	var next string
	if len(rows) > query.limit {
		rows = rows[:query.limit]
		last := rows[len(rows)-1]
		next = encodeDetectionCursor(model.ModelDetectionCursor{CreatedAt: last.CreatedAt, ID: last.ID})
	}
	if admin && query.Kind == model.DetectionDrawing {
		items, err := curatedDrawingHistory(ctx, rows, user.Id)
		if err != nil {
			detectionHistoryError(c, err)
			return
		}
		common.ApiSuccess(c, gin.H{"items": items, "next": next})
		return
	}
	common.ApiSuccess(c, gin.H{"items": rows, "next": next})
}

type curatedDrawing struct {
	model.ModelDetectionSummary
	Feature struct {
		Eligible bool   `json:"eligible"`
		ID       string `json:"featured_id,omitempty"`
	} `json:"feature"`
}

func curatedDrawingHistory(ctx context.Context, rows []model.ModelDetectionSummary, actorID int) ([]curatedDrawing, error) {
	items := make([]curatedDrawing, len(rows))
	ids := make([]string, 0, len(rows))
	byID := make(map[string]*curatedDrawing, len(rows))
	for i, row := range rows {
		items[i].ModelDetectionSummary = row
		if row.TargetGroup == model.FeaturedArtworkGroup {
			ids = append(ids, row.ID)
			byID[row.ID] = &items[i]
		}
	}
	if len(ids) == 0 {
		return items, nil
	}
	linked, err := model.FeaturedArtworkIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	pending := ids[:0]
	for _, id := range ids {
		item := byID[id]
		if item.Feature.ID = linked[id]; item.Feature.ID == "" && item.HasArtwork {
			pending = append(pending, id)
		}
	}
	rounds, images, err := model.DetectionArtworkSources(ctx, pending)
	if err != nil {
		return nil, err
	}
	now := time.Now().Unix()
	for _, round := range rounds {
		_, err := featuredCandidate(round, images[round.ID], actorID, now)
		byID[round.ID].Feature.Eligible = err == nil
	}
	return items, nil
}

func GetModelDetectionOverview(c *gin.Context) {
	user, admin, ok := detectionHistoryViewer(c)
	if !ok {
		return
	}
	query, valid := parseDetectionHistory(c, true)
	if !admin {
		query.OwnerID = user.Id
	}
	var cursor model.ModelDetectionTarget
	if !valid || !decodeDetectionCursor(query.cursor, &cursor) || query.cursor != "" &&
		(cursor.TargetGroup == "" || cursor.TargetModel == "" || !validDetectionTargetNames(cursor.TargetGroup, cursor.TargetModel)) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_filter"})
		return
	}
	now := time.Now()
	ctx := c.Request.Context()
	if err := model.RecoverModelDetectionRounds(ctx, now.Unix()); err != nil {
		detectionHistoryError(c, err)
		return
	}
	since := now.AddDate(0, 0, -7).Unix()
	rows, err := model.ModelDetectionOverview(ctx, query.ModelDetectionFilter, cursor, query.limit+1, since)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	var next string
	if len(rows) > query.limit {
		rows = rows[:query.limit]
		next = encodeDetectionCursor(rows[len(rows)-1].ModelDetectionTarget)
	}
	settings := model.CurrentModelDetectionSettings()
	groups := []model.ModelDetectionOverviewTotals{}
	if query.cursor == "" {
		groups, err = model.ModelDetectionOverviewTotalsByGroup(ctx, settings.Display, since, now.Unix(), query.OwnerID)
		if err != nil {
			detectionHistoryError(c, err)
			return
		}
	}
	common.ApiSuccess(c, gin.H{"items": rows, "next": next, "since": since, "until": now.Unix(), "groups": groups})
}

func GetModelDetectionHistoryDetail(c *gin.Context) {
	user, admin, ok := detectionHistoryViewer(c)
	if !ok {
		return
	}
	id := c.Param("id")
	if !validDetectionID(id) {
		c.JSON(http.StatusNotFound, gin.H{"code": "record_not_found"})
		return
	}
	ctx := c.Request.Context()
	if err := model.RecoverModelDetectionRounds(ctx, time.Now().Unix()); err != nil {
		detectionHistoryError(c, err)
		return
	}
	if !admin {
		if _, err := model.GetOwnedModelDetectionRound(ctx, id, user.Id); err != nil {
			detectionHistoryError(c, err)
			return
		}
	}
	detail, err := model.GetModelDetectionRound(ctx, id)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	var snapshot detectionSnapshot
	if detail.Snapshot != "" && common.UnmarshalJsonStr(detail.Snapshot, &snapshot) != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "history_unavailable"})
		return
	}
	snapshot.Replies = nil
	snapshot.Binding = nil
	snapshot.Source = ""
	common.ApiSuccess(c, gin.H{"round": detail.ModelDetectionSummary, "snapshot": snapshot})
}

func GetModelDetectionArtwork(c *gin.Context) {
	user, admin, ok := detectionHistoryViewer(c)
	if !ok {
		return
	}
	id := c.Param("id")
	if !validDetectionID(id) {
		c.JSON(http.StatusNotFound, gin.H{"code": "record_not_found"})
		return
	}
	if !admin {
		if _, err := model.GetOwnedModelDetectionRound(c.Request.Context(), id, user.Id); err != nil {
			detectionHistoryError(c, err)
			return
		}
	}
	image, err := model.GetModelDetectionArtwork(c.Request.Context(), id)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	mime := http.DetectContentType(image)
	if mime != "image/png" && mime != "image/gif" {
		c.JSON(http.StatusNotFound, gin.H{"code": "record_not_found"})
		return
	}
	c.Data(http.StatusOK, mime, image)
}
