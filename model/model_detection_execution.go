package model

import (
	"context"
	"errors"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

const DrawingSettingsOption = "ModelDetectionDrawingExecution"
const MaxDrawingBytes = 16 << 20

var ErrDrawingConflict = errors.New("drawing configuration changed")

type DrawingCapacity struct {
	Output  int `json:"output"`
	Context int `json:"context"`
}

type DrawingSettings struct {
	Seconds       int                        `json:"seconds"`
	IdleSeconds   int                        `json:"idle_seconds"`
	MaxBytes      int                        `json:"max_bytes"`
	MaxTokens     int                        `json:"max_tokens"`
	UserLimit     int                        `json:"user_limit"`
	InstanceLimit int                        `json:"instance_limit"`
	Queue         bool                       `json:"queue"`
	Drafts        bool                       `json:"drafts"`
	RetentionDays int                        `json:"retention_days"`
	Models        map[string]DrawingCapacity `json:"models"`
}

func DefaultDrawingSettings() DrawingSettings {
	return DrawingSettings{Seconds: 1800, IdleSeconds: 600, MaxBytes: 8 << 20, UserLimit: 1, InstanceLimit: 8, Queue: true, Drafts: true, RetentionDays: 30, Models: map[string]DrawingCapacity{}}
}

func (s DrawingSettings) Valid() bool {
	if s.Seconds < 1 || s.Seconds > 7200 || s.IdleSeconds < 1 || s.IdleSeconds > s.Seconds ||
		s.MaxBytes < 1 || s.MaxBytes > MaxDrawingBytes || s.MaxTokens < 0 || s.MaxTokens > 131072 ||
		s.UserLimit < 1 || s.UserLimit > 8 || s.InstanceLimit < 1 || s.InstanceLimit > 32 || s.UserLimit > s.InstanceLimit ||
		s.RetentionDays < 1 || s.RetentionDays > 365 || len(s.Models) > 128 {
		return false
	}
	for name, cap := range s.Models {
		if strings.TrimSpace(name) == "" || len(name) > 255 || cap.Output < 1 || cap.Output > 131072 || cap.Context < 0 || cap.Context > 10000000 || (cap.Context != 0 && cap.Context <= cap.Output) {
			return false
		}
	}
	return true
}

func ReadDrawingSettings(ctx context.Context) (DrawingSettings, error) {
	s := DefaultDrawingSettings()
	var row Option
	err := DB.WithContext(ctx).Session(&gorm.Session{Logger: logger.Discard}).Take(&row, &Option{Key: DrawingSettingsOption}).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if row.Key != DrawingSettingsOption || common.UnmarshalJsonStr(row.Value, &s) != nil || !s.Valid() {
		return DefaultDrawingSettings(), errors.New("invalid drawing settings")
	}
	return s, nil
}

// Compare typed values under a database lock. Normalizing legacy records also
// permits an older record to omit fields introduced by a subsequent release.
func SaveDrawingOption[T DrawingSettings | []ModelDetectionDrawingPreset](ctx context.Context, key string, current, next T) error {
	var initial any
	switch key {
	case DrawingSettingsOption:
		initial = DefaultDrawingSettings()
	case ModelDetectionDrawingPresetsOption:
		initial = DefaultModelDetectionDrawingPresets()
	default:
		return ErrDrawingConflict
	}
	previous, err := common.Marshal(initial)
	if err != nil {
		return err
	}
	data, err := common.Marshal(next)
	if err != nil {
		return err
	}
	return DB.WithContext(ctx).Session(&gorm.Session{Logger: logger.Discard}).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&Option{Key: key, Value: string(previous)}).Error; err != nil {
			return err
		}
		var row Option
		if err := lockForUpdate(tx).Take(&row, &Option{Key: key}).Error; err != nil {
			return err
		}
		var stored T
		if key == DrawingSettingsOption {
			stored = initial.(T)
		}
		if row.Key != key || common.UnmarshalJsonStr(row.Value, &stored) != nil || DrawingVersion(stored) != DrawingVersion(current) {
			return ErrDrawingConflict
		}
		return tx.Model(&row).Update("value", string(data)).Error
	})
}

func IsDrawingOption(key string) bool {
	return strings.EqualFold(key, ModelDetectionDrawingPresetsOption) || strings.EqualFold(key, DrawingSettingsOption)
}
