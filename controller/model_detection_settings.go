package controller

import (
	"net/http"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/modeldetection"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
)

func GetModelDetectionSettings(c *gin.Context) {
	if !detectionHistoryAuthorized(c) {
		return
	}
	abilities, err := model.GetAllEnableAbilityWithChannels()
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	targets := make([]model.ModelDetectionTarget, 0)
	seen := make(map[model.ModelDetectionTarget]bool)
	configuredGroups := ratio_setting.GetGroupRatioCopy()
	for _, ability := range abilities {
		if _, configured := configuredGroups[ability.Group]; !configured {
			continue
		}
		target := model.ModelDetectionTarget{TargetGroup: ability.Group, TargetModel: ability.Model}
		if ability.Group == "" || ability.Group == "auto" || ability.Model == "" || !validDetectionTargetNames(ability.Group, ability.Model) || seen[target] {
			continue
		}
		seen[target] = true
		targets = append(targets, target)
	}
	slices.SortFunc(targets, func(a, b model.ModelDetectionTarget) int {
		if n := strings.Compare(a.TargetGroup, b.TargetGroup); n != 0 {
			return n
		}
		return strings.Compare(a.TargetModel, b.TargetModel)
	})
	settings := model.CurrentModelDetectionSettings()
	settings.PollingAdminID = 0
	common.ApiSuccess(c, gin.H{"settings": settings, "targets": targets})
}

func UpdateModelDetectionSettings(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "session_required"})
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
	var raw common.RawMessage
	var fields map[string]common.RawMessage
	var settings model.ModelDetectionSettings
	if c.Request.URL.RawQuery != "" || common.DecodeJsonBody(c.Request.Body, &raw) != nil ||
		common.Unmarshal(raw, &fields) != nil || len(fields) != 4 || fields["display"] == nil || fields["poll"] == nil ||
		fields["enabled"] == nil || string(fields["enabled"]) == "null" || fields["interval_minutes"] == nil ||
		common.Unmarshal(raw, &settings) != nil || settings.Validate() != nil {
		c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_dashboard_settings"})
		return
	}
	if settings.Enabled {
		user, err := model.GetUserById(identity.UserID, false)
		if err != nil || user.Status != common.UserStatusEnabled || user.Role < common.RoleAdminUser {
			c.JSON(http.StatusBadRequest, gin.H{"code": "invalid_polling_account"})
			return
		}
		for _, target := range settings.Poll {
			if !service.IsUserSelectableGroup(user.Group, target.TargetGroup) {
				c.JSON(http.StatusBadRequest, gin.H{"code": "target_unavailable"})
				return
			}
			candidates, err := detectionTargets(c.Request.Context(), target.TargetGroup, target.TargetModel)
			if err != nil {
				detectionHistoryError(c, err)
				return
			}
			if len(candidates[target.TargetModel]) == 0 {
				c.JSON(http.StatusBadRequest, gin.H{"code": "target_unavailable"})
				return
			}
		}
	}
	if settings.Poll == nil {
		settings.Poll = []model.ModelDetectionTarget{}
	}
	if settings.Enabled {
		if middleware.RequireSecurityProof(c, service.VerificationOperation{Scope: service.VerificationScopeDetectionPolling, Context: raw}) == nil {
			return
		}
		settings.PollingAdminID = identity.UserID
	}
	data, err := common.Marshal(settings)
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	err = model.UpdateOptionsBulk(map[string]string{model.ModelDetectionSettingsOption: string(data)})
	if err != nil {
		detectionHistoryError(c, err)
		return
	}
	recordManageAudit(c, "model_detection.dashboard.update", map[string]any{"polling_enabled": settings.Enabled, "interval_minutes": settings.IntervalMinutes, "target_count": len(settings.Poll)})
	settings.PollingAdminID = 0
	common.ApiSuccess(c, settings)
}

func GetModelDetectionReference(c *gin.Context) {
	if !detectionHistoryAuthorized(c) {
		return
	}
	common.ApiSuccess(c, gin.H{"revision": modeldetection.Revision()})
}

func ReloadModelDetectionReference(c *gin.Context) {
	if !detectionHistoryAuthorized(c) {
		return
	}
	previous := modeldetection.Revision()
	revision, err := modeldetection.Reload()
	if err != nil {
		common.ApiError(c, common.NewMessage("Could not update the reference bank: {{error}}", map[string]any{"error": err.Error()}))
		return
	}
	recordManageAudit(c, "model_detection.reference.update", map[string]any{"previous_revision": previous, "revision": revision})
	common.ApiSuccess(c, gin.H{"previous_revision": previous, "revision": revision})
}
