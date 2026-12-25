package controller

import (
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

func DrawingExecutionSettings(c *gin.Context) {
	_, admin, ok := detectionHistoryViewer(c)
	if !ok {
		return
	}
	if !admin || drawingPresetOriginProtection.Check(c.Request) != nil {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	settings, err := model.ReadDrawingSettings(c.Request.Context())
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	if c.Request.Method == http.MethodPut {
		var next model.DrawingSettings
		if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10), &next) != nil || !next.Valid() {
			c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_settings"})
			return
		}
		if c.GetHeader("If-Match") != model.DrawingVersion(settings) {
			c.JSON(http.StatusConflict, gin.H{"code": "settings_changed"})
			return
		}
		err = model.SaveDrawingOption(c.Request.Context(), model.DrawingSettingsOption, settings, next)
		if err == model.ErrDrawingConflict {
			c.JSON(http.StatusConflict, gin.H{"code": "settings_changed"})
			return
		}
		if err != nil {
			detectionHistoryError(c, err)
			return
		}
		settings = next
		recordManageAudit(c, "model_detection.execution.update", map[string]any{"seconds": settings.Seconds, "max_bytes": settings.MaxBytes})
	}
	common.ApiSuccess(c, gin.H{"settings": settings, "revision": model.DrawingVersion(settings)})
}
