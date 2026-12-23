package model

import (
	"context"
	"encoding/base64"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const (
	ModelDetectionDrawingPresetsOption = "ModelDetectionDrawingPresets"
	ModelDetectionDrawingPresetLimit   = 32
)

type ModelDetectionDrawingPreset struct {
	ID           string   `json:"id"`
	Version      string   `json:"version"`
	Title        string   `json:"title"`
	Prompt       string   `json:"prompt"`
	Checks       []string `json:"checks"`
	Enabled      bool     `json:"enabled"`
	CustomReview bool     `json:"custom_review,omitempty"`
}

var defaultDetectionDrawingPresets = []ModelDetectionDrawingPreset{
	{ID: "flamingo-bike", Version: "2", Title: "Flamingos on a tandem bicycle", Prompt: "创建一个 HTML，用 SVG 绘制一只大火烈鸟和一只小火烈鸟骑双人自行车的 2D 动画，不需要任何测试。", Checks: []string{"flamingo_pair", "tandem_bike", "wheel_rotation"}, Enabled: true},
	{ID: "solar-eclipse", Version: "2", Title: "Solar eclipse", Prompt: "用 SVG 做一段日食循环动画，让月球从左向右掠过画面中央的太阳，依次呈现初亏、全食和复圆。", Checks: []string{"moon_direction", "occlusion", "eclipse_phases"}, Enabled: true},
	{ID: "metro-transfer", Version: "2", Title: "Two-line metro transfer", Prompt: "用 SVG 做一段双线地铁动画，让两列车分别沿直轨和弯轨驶入同一座换乘站，依次停靠后按原顺序驶离。", Checks: []string{"track_following", "station_stop", "departure_order"}, Enabled: true},
	{ID: "gear-train", Version: "2", Title: "Three-gear drive", Prompt: "用 SVG 做一段循环动画，让 8 齿、16 齿和 24 齿的三个齿轮依次啮合转动，最左侧齿轮顺时针匀速旋转。", Checks: []string{"tooth_counts", "opposite_rotation", "speed_ratio", "seamless_loop"}, Enabled: true},
}

func DefaultModelDetectionDrawingPresets() []ModelDetectionDrawingPreset {
	presets := slices.Clone(defaultDetectionDrawingPresets)
	for i := range presets {
		presets[i].Checks = slices.Clone(presets[i].Checks)
	}
	return presets
}

func NewModelDetectionDrawingPresetVersion() string {
	id := uuid.New()
	return base64.RawURLEncoding.EncodeToString(id[:])
}

// RequestPrompt returns the exact user message sent to the model for a drawing
// round. Title and checklist are kept separately in the snapshot for display.
func (preset ModelDetectionDrawingPreset) RequestPrompt() string {
	var b strings.Builder
	b.WriteString(preset.Prompt)
	if preset.Title != "" {
		b.WriteString("\n\n题目标题：")
		b.WriteString(preset.Title)
	}
	if len(preset.Checks) > 0 {
		b.WriteString("\n\n画面核对项：")
		for _, check := range preset.Checks {
			b.WriteString("\n- ")
			b.WriteString(check)
		}
	}
	return b.String()
}

// ValidContent expects normalized text and a non-nil (possibly empty) checklist.
func (preset ModelDetectionDrawingPreset) ValidContent() bool {
	if !utf8.ValidString(preset.Title) || preset.Title == "" || strings.TrimSpace(preset.Title) != preset.Title || utf8.RuneCountInString(preset.Title) > 80 ||
		!utf8.ValidString(preset.Prompt) || preset.Prompt == "" || strings.TrimSpace(preset.Prompt) != preset.Prompt || len(preset.Prompt) > 4000 ||
		preset.Checks == nil || len(preset.Checks) > 12 {
		return false
	}
	for _, check := range preset.Checks {
		if !utf8.ValidString(check) || check == "" || strings.TrimSpace(check) != check || utf8.RuneCountInString(check) > 120 {
			return false
		}
	}
	encoded, err := common.Marshal(preset.RequestPrompt())
	// Reserve up to six JSON bytes for each of the 255 model-name characters,
	// plus the fixed Chat Completions envelope. The relay still
	// checks the exact final request after channel mapping and overrides.
	return err == nil && len(encoded)+255*6+128 <= constant.ModelDetectionRequestMaxBytes
}

func ReadModelDetectionDrawingPresets(ctx context.Context) ([]ModelDetectionDrawingPreset, error) {
	var option Option
	err := DB.WithContext(ctx).Session(&gorm.Session{Logger: logger.Discard}).Take(&option, &Option{Key: ModelDetectionDrawingPresetsOption}).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return DefaultModelDetectionDrawingPresets(), nil
	}
	if err != nil {
		return nil, err
	}

	invalid := errors.New("invalid stored drawing presets")
	var rows []struct {
		ModelDetectionDrawingPreset
		Enabled *bool `json:"enabled"`
	}
	if option.Key != ModelDetectionDrawingPresetsOption || !utf8.ValidString(option.Value) || common.UnmarshalJsonStr(option.Value, &rows) != nil ||
		len(rows) < len(defaultDetectionDrawingPresets) || len(rows) > ModelDetectionDrawingPresetLimit {
		return nil, invalid
	}
	presets := make([]ModelDetectionDrawingPreset, len(rows))
	seen := make(map[string]bool, len(rows))
	for i, row := range rows {
		preset := row.ModelDetectionDrawingPreset
		if seen[preset.ID] || row.Enabled == nil || !preset.ValidContent() {
			return nil, invalid
		}
		builtIn := slices.IndexFunc(defaultDetectionDrawingPresets, func(item ModelDetectionDrawingPreset) bool { return item.ID == preset.ID })
		if !preset.CustomReview {
			if builtIn < 0 {
				return nil, invalid
			}
			original := defaultDetectionDrawingPresets[builtIn]
			if preset.Version != original.Version || preset.Title != original.Title || preset.Prompt != original.Prompt || !slices.Equal(preset.Checks, original.Checks) {
				return nil, invalid
			}
		} else {
			if builtIn < 0 && (len(preset.ID) != 32 || strings.Trim(preset.ID, "0123456789abcdef") != "") {
				return nil, invalid
			}
			version, err := base64.RawURLEncoding.Strict().DecodeString(preset.Version)
			if err != nil || len(version) != 16 || len(preset.Version) != 22 {
				return nil, invalid
			}
		}
		preset.Enabled = *row.Enabled
		presets[i], seen[preset.ID] = preset, true
	}
	for _, preset := range defaultDetectionDrawingPresets {
		if !seen[preset.ID] {
			return nil, invalid
		}
	}
	return presets, nil
}
