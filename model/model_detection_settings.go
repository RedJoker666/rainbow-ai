package model

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

const ModelDetectionSettingsOption = "ModelDetectionDashboardSettings"

// A nil display list preserves the historical behavior of showing every recorded target.
type ModelDetectionSettings struct {
	Display         *[]ModelDetectionTarget `json:"display"`
	Poll            []ModelDetectionTarget  `json:"poll"`
	Enabled         bool                    `json:"enabled"`
	IntervalMinutes int                     `json:"interval_minutes"`
	PollingAdminID  int                     `json:"polling_admin_id,omitempty"`
}

func CurrentModelDetectionSettings() ModelDetectionSettings {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[ModelDetectionSettingsOption]
	common.OptionMapRWMutex.RUnlock()
	return decodeModelDetectionSettings(raw)
}

// ReadModelDetectionSettings checks durable intent before recurring paid calls.
func ReadModelDetectionSettings(ctx context.Context) (ModelDetectionSettings, error) {
	var option Option
	err := DB.WithContext(ctx).Where(&Option{Key: ModelDetectionSettingsOption}).Take(&option).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = nil
	}
	return decodeModelDetectionSettings(option.Value), err
}

func decodeModelDetectionSettings(raw string) ModelDetectionSettings {
	fallback := ModelDetectionSettings{IntervalMinutes: 10, Poll: []ModelDetectionTarget{}}
	if raw == "" {
		return fallback
	}
	var value ModelDetectionSettings
	if common.UnmarshalJsonStr(raw, &value) != nil || value.Validate() != nil {
		return fallback
	}
	// Older configurations used a manually selected billing account. Require an
	// administrator to enable those configurations under their own account.
	if value.PollingAdminID <= 0 {
		value.Enabled = false
	}
	if value.Poll == nil {
		value.Poll = []ModelDetectionTarget{}
	}
	return value
}

func (settings ModelDetectionSettings) Validate() error {
	if settings.IntervalMinutes < 1 || settings.IntervalMinutes > 1440 ||
		settings.Enabled && len(settings.Poll) == 0 {
		return common.NewMessage("Invalid detection dashboard settings")
	}
	lists := [][]ModelDetectionTarget{settings.Poll}
	if settings.Display != nil {
		lists = append(lists, *settings.Display)
	}
	for _, list := range lists {
		if len(list) > 64 {
			return common.NewMessage("Invalid detection dashboard settings")
		}
		seen := make(map[ModelDetectionTarget]bool, len(list))
		for _, target := range list {
			group, name := target.TargetGroup, target.TargetModel
			if group == "" || group == "auto" || name == "" || strings.TrimSpace(group) != group || strings.TrimSpace(name) != name ||
				!utf8.ValidString(group) || !utf8.ValidString(name) || utf8.RuneCountInString(group) > 64 || utf8.RuneCountInString(name) > 255 || seen[target] {
				return common.NewMessage("Invalid detection dashboard settings")
			}
			seen[target] = true
		}
	}
	return nil
}
