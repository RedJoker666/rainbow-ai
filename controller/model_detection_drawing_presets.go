package controller

import (
	"bytes"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

type drawingPresetInput struct {
	model.DrawingMetadata
	ID      string   `json:"id,omitempty"`
	Title   string   `json:"title"`
	Prompt  string   `json:"prompt"`
	Checks  []string `json:"checks"`
	Enabled *bool    `json:"enabled"`
}

var drawingPresetWriteMu sync.Mutex
var drawingPresetOriginProtection = http.NewCrossOriginProtection()

func GetModelDetectionDrawingPresets(c *gin.Context) {
	if !detectionHistoryAuthorized(c) {
		return
	}
	presets, err := model.ReadModelDetectionDrawingPresets(c.Request.Context())
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	sendManagedDrawingPresets(c, presets)
}

// Keep the stored identifiers for lossless edits and show their actual wording.
func sendManagedDrawingPresets(c *gin.Context, presets []model.ModelDetectionDrawingPreset) {
	type managedPreset struct {
		model.ModelDetectionDrawingPreset
		Requirements []string `json:"requirements"`
	}
	rows := make([]managedPreset, len(presets))
	for i, preset := range presets {
		rows[i] = managedPreset{preset, preset.Requirements()}
	}
	common.ApiSuccess(c, gin.H{"presets": rows, "revision": model.DrawingVersion(presets)})
}

func UpdateModelDetectionDrawingPresets(c *gin.Context) {
	if !detectionHistoryAuthorized(c) {
		return
	}
	if err := drawingPresetOriginProtection.Check(c.Request); err != nil {
		c.JSON(http.StatusForbidden, gin.H{"code": "invalid_origin"})
		return
	}
	inputs, ok := decodeDrawingPresetInputs(c)
	if !ok {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	drawingPresetWriteMu.Lock()
	defer drawingPresetWriteMu.Unlock()
	current, err := model.ReadModelDetectionDrawingPresets(c.Request.Context())
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	if revision := c.GetHeader("If-Match"); revision != "" && revision != model.DrawingVersion(current) {
		c.JSON(http.StatusConflict, gin.H{"code": "preset_changed"})
		return
	}
	byID := make(map[string]model.ModelDetectionDrawingPreset, len(current))
	for _, preset := range current {
		byID[preset.ID] = preset
	}
	presets := make([]model.ModelDetectionDrawingPreset, len(inputs))
	enabled := 0
	for i, input := range inputs {
		preset := model.ModelDetectionDrawingPreset{
			DrawingMetadata: input.DrawingMetadata, ID: input.ID, Title: strings.TrimSpace(input.Title), Prompt: strings.TrimSpace(input.Prompt), Checks: input.Checks, Enabled: *input.Enabled,
		}
		for j, check := range preset.Checks {
			preset.Checks[j] = strings.TrimSpace(check)
		}
		if !preset.ValidContent() {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
			return
		}
		switch {
		case preset.ID == "":
			preset.ID = common.GetUUID()
			preset.Version, preset.CustomReview = model.NewModelDetectionDrawingPresetVersion(), true
		default:
			previous, exists := byID[preset.ID]
			if !exists {
				common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
				return
			}
			delete(byID, preset.ID)
			preset.Version, preset.CustomReview = previous.Version, previous.CustomReview
			if preset.Technology != previous.Technology || preset.Title != previous.Title || preset.Prompt != previous.Prompt || !slices.Equal(preset.Checks, previous.Checks) {
				preset.Checks = preset.Requirements()
				preset.Version, preset.CustomReview = model.NewModelDetectionDrawingPresetVersion(), true
			}
		}
		if preset.Enabled {
			enabled++
		}
		presets[i] = preset
	}
	if len(byID) != 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	err = model.SaveDrawingOption(c.Request.Context(), model.ModelDetectionDrawingPresetsOption, current, presets)
	if err == model.ErrDrawingConflict {
		c.JSON(http.StatusConflict, gin.H{"code": "preset_changed"})
		return
	}
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	recordManageAudit(c, "model_detection.drawing_presets.update", map[string]any{"preset_count": len(presets), "enabled_count": enabled})
	sendManagedDrawingPresets(c, presets)
}

func decodeDrawingPresetInputs(c *gin.Context) ([]drawingPresetInput, bool) {
	mediaType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || mediaType != "application/json" || c.Request.URL.RawQuery != "" {
		return nil, false
	}
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10))
	if err != nil || !utf8.Valid(body) {
		return nil, false
	}
	var payload map[string]common.RawMessage
	var items []common.RawMessage
	if common.DecodeJsonBody(bytes.NewReader(body), &payload) != nil || len(payload) != 1 ||
		common.Unmarshal(payload["presets"], &items) != nil || len(items) == 0 || len(items) > model.ModelDetectionDrawingPresetLimit {
		return nil, false
	}
	inputs := make([]drawingPresetInput, len(items))
	for i, item := range items {
		var fields map[string]common.RawMessage
		if common.Unmarshal(item, &fields) != nil {
			return nil, false
		}
		want := 4
		for _, name := range []string{"category", "technology", "difficulty", "cover"} {
			if value, present := fields[name]; present {
				if common.GetJsonType(value) != "string" {
					return nil, false
				}
				want++
			}
		}
		if id, exists := fields["id"]; exists {
			if common.GetJsonType(id) != "string" {
				return nil, false
			}
			want++
		}
		if len(fields) != want || fields["title"] == nil || fields["prompt"] == nil || fields["checks"] == nil || fields["enabled"] == nil ||
			common.Unmarshal(item, &inputs[i]) != nil || inputs[i].Enabled == nil {
			return nil, false
		}
	}
	return inputs, true
}

func PreviewDrawingPrompt(c *gin.Context) {
	_, admin, ok := detectionHistoryViewer(c)
	if !ok {
		return
	}
	if !admin || drawingPresetOriginProtection.Check(c.Request) != nil {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	var preset model.ModelDetectionDrawingPreset
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10), &preset) != nil || !preset.ValidContent() {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	common.ApiSuccess(c, gin.H{"prompt": preset.RequestPrompt()})
}
