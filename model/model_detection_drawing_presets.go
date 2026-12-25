package model

import (
	"context"
	"crypto/sha256"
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

type DrawingMetadata struct {
	Category   string `json:"category,omitempty"`
	Difficulty string `json:"difficulty,omitempty"`
	Technology string `json:"technology,omitempty"`
	Cover      string `json:"cover,omitempty"`
}

type ModelDetectionDrawingPreset struct {
	DrawingMetadata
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

const DrawingTemplateVersion = "3"

var drawingRequirements = map[string]string{
	"flamingo_pair": "一大一小两只火烈鸟同时骑车。", "tandem_bike": "两只鸟坐在同一辆有前后两个座位的双人自行车上。", "wheel_rotation": "前后车轮随自行车前进连续转动。",
	"moon_direction": "月球从左向右移动。", "occlusion": "月球在太阳前方遮住日面。", "eclipse_phases": "依次展示初亏、全食和复圆，随后循环。",
	"track_following": "两列车分别沿直轨和弯轨行驶，车身朝向随轨道变化。", "station_stop": "两车在同一个换乘站先后停稳。", "departure_order": "先到站的车先驶离。",
	"tooth_counts": "从左到右的齿数分别为 8、16、24。", "opposite_rotation": "左轮顺时针旋转，相邻齿轮旋向相反。", "speed_ratio": "三个齿轮角速度大小之比为 6:3:2。", "seamless_loop": "齿轮保持啮合，循环衔接无跳变。",
}

func (preset ModelDetectionDrawingPreset) Requirements() []string {
	checks := slices.Clone(preset.Checks)
	if !preset.CustomReview {
		for i, rule := range checks {
			if text, ok := drawingRequirements[rule]; ok {
				checks[i] = text
			}
		}
	}
	return checks
}

func (preset ModelDetectionDrawingPreset) RequestPrompt() string {
	sections := []string{"题目标题：" + preset.Title, preset.Prompt}
	if checks := preset.Requirements(); len(checks) > 0 {
		sections = append(sections, "画面核对项：\n- "+strings.Join(checks, "\n- "))
	}
	environment := "运行环境：浏览器隔离画布，支持内联 CSS、JavaScript 和 data 资源。禁止网络请求和外部资源。"
	switch preset.Technology {
	case "svg":
		sections = append(sections, "技术要求：使用内嵌 SVG。")
	case "canvas":
		sections = append(sections, "技术要求：使用 Canvas。")
	case "three":
		sections = append(sections, "技术要求：使用 Three.js r160。")
		environment = "运行环境：浏览器隔离画布，已预载 Three.js 0.160.0，直接使用全局 THREE。其余资源全部内嵌，禁止网络请求。"
	}
	return strings.Join(append(sections, environment, "交付格式：仅返回一个完整的 HTML 文件，包含所有样式和脚本，加载即可体验。不要附加解释或 Markdown 围栏。"), "\n\n")
}

func DrawingVersion(value any) string {
	data, _ := common.Marshal(value)
	digest := sha256.Sum256(data)
	return base64.RawURLEncoding.EncodeToString(digest[:])
}

func (preset ModelDetectionDrawingPreset) InputVersion() string {
	return DrawingVersion([]string{DrawingTemplateVersion, preset.ID, preset.Version, preset.RequestPrompt()})
}

// ValidContent expects normalized text and a non-nil (possibly empty) checklist.
func (preset ModelDetectionDrawingPreset) ValidContent() bool {
	if !slices.Contains([]string{"", "auto", "svg", "canvas", "three"}, preset.Technology) ||
		utf8.RuneCountInString(preset.Category) > 40 || utf8.RuneCountInString(preset.Difficulty) > 24 ||
		(preset.Cover != "" && (len(preset.Cover) != 32 || strings.Trim(preset.Cover, "0123456789abcdef") != "")) {
		return false
	}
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
