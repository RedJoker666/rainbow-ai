package controller

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

// Keep both gallery projections separate from the private detection snapshot.
type featuredCard struct {
	Author    string `json:"author,omitempty"`
	Mine      bool   `json:"mine,omitempty"`
	System    bool   `json:"system,omitempty"`
	PresetID  string `json:"preset_id,omitempty"`
	Duration  int64  `json:"duration,omitempty"`
	CreatedAt int64  `json:"created_at,omitempty"`
	ID        string `json:"id"`
	Title     string `json:"title"`
	Model     string `json:"model"`
	Group     string `json:"group"`
	Format    string `json:"format"`
	HasCover  bool   `json:"has_cover"`
}

type managedFeaturedCard struct {
	featuredCard
	Published  bool `json:"published"`
	CanPublish bool `json:"can_publish"`
}

func featuredViewer(c *gin.Context, manage bool) (*model.UserBase, bool) {
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	user, admin, ok := detectionHistoryViewer(c)
	if !ok {
		return nil, false
	}
	if manage && !admin {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Unauthorized, insufficient privileges"))
		return nil, false
	}
	if manage && drawingPresetOriginProtection.Check(c.Request) != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "invalid_origin"})
		return nil, false
	}
	if c.Request.URL.RawQuery != "" {
		featuredError(c, model.ErrFeaturedInvalid)
		return nil, false
	}
	return user, true
}

func featuredError(c *gin.Context, err error) {
	switch {
	case model.IsModelDetectionMissing(err), errors.Is(err, model.ErrFeaturedForbidden):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Featured artwork is unavailable."))
	case errors.Is(err, model.ErrFeaturedConflict):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("This gallery has changed. Reload it and try again."))
	case errors.Is(err, model.ErrFeaturedInvalid):
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid featured artwork settings."))
	case c.Request.Method == http.MethodGet:
		common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("Unable to load the featured gallery."))
	default:
		common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("Unable to update the featured gallery."))
	}
}

func ListFeaturedArtworks(c *gin.Context) {
	listFeaturedGallery(c, false)
}

func ListManagedFeaturedArtworks(c *gin.Context) {
	listFeaturedGallery(c, true)
}

func listFeaturedGallery(c *gin.Context, manage bool) {
	user, ok := featuredViewer(c, manage)
	if !ok {
		return
	}
	if !manage {
		cards, defaultID, err := listFeaturedCards(c.Request.Context())
		if err != nil {
			featuredError(c, err)
			return
		}
		if len(cards) > 0 {
			ids := make([]string, len(cards))
			for i, card := range cards {
				ids[i] = card.ID
			}
			credits, err := model.FeaturedAttribution(c.Request.Context(), ids)
			if err != nil {
				featuredError(c, err)
				return
			}
			refs := make([]*model.ModelDetectionSummary, 0, len(cards))
			for _, id := range ids {
				refs = append(refs, credits[id])
			}
			if err := model.AttributeDetections(c.Request.Context(), user.Id, refs...); err != nil {
				featuredError(c, err)
				return
			}
			for i, credit := range refs {
				if credit == nil {
					continue
				}
				card := &cards[i]
				card.Author, card.Mine, card.System = credit.Author, credit.Mine, credit.System
				card.PresetID = credit.PresetID
				card.CreatedAt = credit.CreatedAt
				card.Duration = max(0, credit.EndedAt-credit.CreatedAt)
			}
		}
		common.ApiSuccess(c, gin.H{"items": cards, "default_id": defaultID})
		return
	}
	items, defaultID, revision, err := model.ListFeaturedArtworks(c.Request.Context(), manage)
	if err != nil {
		featuredError(c, err)
		return
	}
	cards := make([]featuredCard, 0, len(items))
	managed := make([]managedFeaturedCard, 0)
	for _, item := range items {
		card := featuredCard{ID: item.ID, Model: item.TargetModel, Group: item.TargetGroup, Title: item.Title, Format: item.Format, HasCover: item.HasCover}
		if manage {
			managed = append(managed, managedFeaturedCard{card, item.Published, item.CanPublish(user.Id)})
		} else {
			cards = append(cards, card)
		}
	}
	if manage {
		common.ApiSuccess(c, gin.H{"items": managed, "default_id": defaultID, "revision": revision})
		return
	}
	common.ApiSuccess(c, gin.H{"items": cards, "default_id": defaultID})
}

func listFeaturedCards(ctx context.Context) ([]featuredCard, string, error) {
	if featuredCacheAvailable() {
		revision, err := model.FeaturedGalleryRevision(ctx)
		if err != nil {
			return nil, "", err
		}
		cards, defaultID, hit, writable := readFeaturedListCache(ctx, revision)
		if hit {
			return cards, defaultID, nil
		}
		items, defaultID, actualRevision, err := model.ListFeaturedArtworks(ctx, false)
		if err != nil {
			return nil, "", err
		}
		cards = make([]featuredCard, 0, len(items))
		for _, item := range items {
			cards = append(cards, featuredCard{
				ID: item.ID, Model: item.TargetModel, Group: item.TargetGroup,
				Title: item.Title, Format: item.Format, HasCover: item.HasCover,
			})
		}
		if writable {
			storeFeaturedListCache(ctx, cards, defaultID, actualRevision)
		}
		return cards, defaultID, nil
	}
	items, defaultID, _, err := model.ListFeaturedArtworks(ctx, false)
	if err != nil {
		return nil, "", err
	}
	cards := make([]featuredCard, 0, len(items))
	for _, item := range items {
		cards = append(cards, featuredCard{
			ID: item.ID, Model: item.TargetModel, Group: item.TargetGroup,
			Title: item.Title, Format: item.Format, HasCover: item.HasCover,
		})
	}
	return cards, defaultID, nil
}

func GetFeaturedArtworkCover(c *gin.Context) {
	serveFeaturedArtwork(c, true)
}

func GetFeaturedArtworkContent(c *gin.Context) {
	serveFeaturedArtwork(c, false)
}

func featuredContent(item model.FeaturedArtwork) string {
	if item.Format == "html" {
		return string(item.HTML)
	}
	return base64.StdEncoding.EncodeToString(item.Image)
}

func featuredMediaETag(id string, cover bool) string {
	kind := "content"
	if cover {
		kind = "cover"
	}
	return common.ETagFor("featured:v1:"+kind+":"+id, "published-media-v1")
}

func setFeaturedCoverCacheHeaders(c *gin.Context, etag string) {
	c.Writer.Header().Del("Pragma")
	c.Writer.Header().Del("Expires")
	c.Header("Cache-Control", "private, no-cache, must-revalidate")
	c.Header("ETag", etag)
	c.Header("X-Content-Type-Options", "nosniff")
}

func serveFeaturedArtwork(c *gin.Context, cover bool) {
	if _, ok := featuredViewer(c, false); !ok {
		return
	}
	id := c.Param("id")
	if !validDetectionID(id) {
		featuredError(c, model.ErrFeaturedForbidden)
		return
	}
	etag := featuredMediaETag(id, cover)
	ctx := c.Request.Context()
	if !featuredCacheAvailable() && c.GetHeader("If-None-Match") == "" {
		media, err := loadFeaturedArtworkMediaFromDatabase(ctx, id, cover)
		if err != nil {
			featuredError(c, err)
			return
		}
		if cover {
			setFeaturedCoverCacheHeaders(c, etag)
			c.Data(http.StatusOK, "image/png", media.Cover)
			return
		}
		c.Header("ETag", etag)
		common.ApiSuccess(c, gin.H{"format": media.Format, "content": media.Content})
		return
	}
	visible, err := model.GetFeaturedArtworkVisibility(ctx, id)
	if err != nil {
		featuredError(c, err)
		return
	}
	if cover && !visible.HasCover {
		featuredError(c, model.ErrFeaturedForbidden)
		return
	}
	if common.ETagMatches(c.GetHeader("If-None-Match"), etag) {
		if cover {
			setFeaturedCoverCacheHeaders(c, etag)
		} else {
			c.Header("ETag", etag)
		}
		c.Status(http.StatusNotModified)
		return
	}
	media, err := loadFeaturedArtworkMedia(ctx, id, cover, visible)
	if err != nil {
		featuredError(c, err)
		return
	}
	if cover {
		setFeaturedCoverCacheHeaders(c, etag)
		c.Data(http.StatusOK, "image/png", media.Cover)
		return
	}
	c.Header("ETag", etag)
	// Never serve an executable artwork as an HTML document on the app origin.
	common.ApiSuccess(c, gin.H{"format": media.Format, "content": media.Content})
}

// Decode only exact, explicitly permitted field names, not GORM objects or
// case-insensitive struct aliases. Optional fields may be absent, not null.
func featuredInput(c *gin.Context, limit int64, fields map[string]any) bool {
	mediaType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return false
	}
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, limit))
	var payload map[string]common.RawMessage
	if err != nil || !utf8.Valid(body) || common.DecodeJsonBody(bytes.NewReader(body), &payload) != nil || len(payload) == 0 {
		return false
	}
	for key, raw := range payload {
		dest, ok := fields[key]
		if !ok || string(raw) == "null" || common.Unmarshal(raw, dest) != nil {
			return false
		}
	}
	return true
}

func PreviewFeaturedArtwork(c *gin.Context) {
	user, ok := featuredViewer(c, true)
	if !ok {
		return
	}
	var id string
	if !featuredInput(c, 1024, map[string]any{"round_id": &id}) || !validDetectionID(id) {
		featuredError(c, model.ErrFeaturedInvalid)
		return
	}
	ctx := c.Request.Context()
	revision, err := model.FeaturedGalleryRevision(ctx)
	if err != nil {
		featuredError(c, err)
		return
	}
	rounds, images, err := model.DetectionArtworkSources(ctx, []string{id})
	if err != nil {
		featuredError(c, err)
		return
	}
	if len(rounds) != 1 || rounds[0].ID != id {
		featuredError(c, model.ErrFeaturedForbidden)
		return
	}
	settings, err := model.ReadDrawingSettings(ctx)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	item, err := featuredCandidate(rounds[0], images[id], user.Id, time.Now().Unix()-int64(settings.RetentionDays)*86400)
	if err != nil {
		featuredError(c, err)
		return
	}
	linked, err := model.FeaturedArtworkIDs(ctx, []string{id})
	if err != nil {
		featuredError(c, err)
		return
	}
	if linked[id] != "" {
		featuredError(c, model.ErrFeaturedConflict)
		return
	}
	common.ApiSuccess(c, gin.H{
		"revision": revision, "version": featuredContentVersion(item), "title": item.Title,
		"group": item.TargetGroup, "model": item.TargetModel, "format": item.Format, "content": featuredContent(item),
	})
}

func PublishFeaturedArtwork(c *gin.Context) {
	user, ok := featuredViewer(c, true)
	if !ok {
		return
	}
	var roundID, version, title, capture string
	var revision *int64
	fields := map[string]any{"round_id": &roundID, "version": &version, "revision": &revision, "title": &title, "cover": &capture}
	if !featuredInput(c, 700<<10, fields) || !validDetectionID(roundID) || version == "" || revision == nil || *revision < 0 || strings.TrimSpace(title) == "" {
		featuredError(c, model.ErrFeaturedInvalid)
		return
	}
	settings, err := model.ReadDrawingSettings(c.Request.Context())
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	id, err := model.PublishFeaturedArtwork(c.Request.Context(), *revision, roundID, func(round model.ModelDetectionRound, image []byte) (model.FeaturedArtwork, error) {
		item, err := featuredCandidate(round, image, user.Id, time.Now().Unix()-int64(settings.RetentionDays)*86400)
		if err != nil {
			return item, err
		}
		if featuredContentVersion(item) != version {
			return item, model.ErrFeaturedConflict
		}
		item.Title = strings.TrimSpace(title)
		item.Cover, err = featuredCover(item, capture)
		return item, err
	})
	if err != nil {
		featuredError(c, err)
		return
	}
	recordManageAudit(c, "model_detection.featured.publish", map[string]any{"id": id})
	common.ApiSuccess(c, gin.H{"id": id})
}

func UpdateFeaturedArtwork(c *gin.Context) {
	// Only audit the display ID after a successful lookup. The generic admin
	// fallback includes raw path parameters even on rejected writes.
	defer func() {
		if c.Writer.Status() >= http.StatusBadRequest {
			const action = "model_detection.featured.update"
			result := &model.AuditRequestInfo{Method: c.Request.Method, Route: c.FullPath(), Status: c.Writer.Status()}
			model.RecordOperationAuditLog(c.GetInt("id"), c.GetInt("role"), action, c.ClientIP(), action, nil, auditOperatorInfo(c), result, c)
			markAuditLogged(c)
		}
	}()
	user, ok := featuredViewer(c, true)
	if !ok {
		return
	}
	id := c.Param("id")
	var revision *int64
	var title *string
	var published *bool
	fields := map[string]any{"revision": &revision, "title": &title, "published": &published}
	if !validDetectionID(id) || !featuredInput(c, 4096, fields) || revision == nil || *revision < 0 || (title == nil && published == nil) {
		featuredError(c, model.ErrFeaturedInvalid)
		return
	}
	if title != nil {
		*title = strings.TrimSpace(*title)
	}
	if err := model.UpdateFeaturedArtwork(c.Request.Context(), *revision, id, user.Id, title, published); err != nil {
		featuredError(c, err)
		return
	}
	params := map[string]any{"id": id}
	if published != nil {
		params["published"] = *published
	}
	recordManageAudit(c, "model_detection.featured.update", params)
	common.ApiSuccess(c, nil)
}

func LayoutFeaturedArtworks(c *gin.Context) {
	if _, ok := featuredViewer(c, true); !ok {
		return
	}
	var revision *int64
	var ids []string
	var defaultID *string
	fields := map[string]any{"revision": &revision, "ids": &ids, "default_id": &defaultID}
	if !featuredInput(c, 256<<10, fields) || revision == nil || *revision < 0 || ids == nil || defaultID == nil || (len(ids) > 0 && !validDetectionID(*defaultID)) {
		featuredError(c, model.ErrFeaturedInvalid)
		return
	}
	for _, id := range ids {
		if !validDetectionID(id) {
			featuredError(c, model.ErrFeaturedInvalid)
			return
		}
	}
	if err := model.LayoutFeaturedArtworks(c.Request.Context(), *revision, ids, *defaultID); err != nil {
		featuredError(c, err)
		return
	}
	recordManageAudit(c, "model_detection.featured.layout", map[string]any{"default_id": *defaultID})
	common.ApiSuccess(c, nil)
}
