package model

import (
	"context"
	"errors"
	"strings"

	"github.com/QuantumNous/new-api/common"

	"gorm.io/gorm"
)

const (
	DetectionFingerprint = "fingerprint"
	DetectionDrawing     = "drawing"

	DetectionDrawingManual   = "manual"
	DetectionDrawingSitePoll = "site_poll"

	DetectionRunning     = "running"
	DetectionCompleted   = "completed"
	DetectionFailed      = "failed"
	DetectionCancelled   = "cancelled"
	DetectionInterrupted = "interrupted"
	DetectionAwaiting    = "awaiting_verification"
	DetectionExpired     = "verification_expired"
)

// ModelDetectionRound stores the server's public snapshot alongside its private owner.
// HTTP handlers use a separate projection to expose history.
type ModelDetectionRound struct {
	Markup        string   `gorm:"-" json:"-"`
	ID            string   `gorm:"size:32;primaryKey;index:idx_detection_target,priority:5;index:idx_detection_owner,priority:4;index:idx_detection_type,priority:3"`
	OwnerID       int      `gorm:"not null;index:idx_detection_owner,priority:1"`
	Source        string   `gorm:"size:16"`
	Kind          string   `gorm:"size:16;not null;index:idx_detection_target,priority:3;index:idx_detection_owner,priority:2;index:idx_detection_type,priority:1"`
	TargetGroup   string   `gorm:"size:64;not null;index:idx_detection_target,priority:1"`
	TargetModel   string   `gorm:"size:255;not null;index:idx_detection_target,priority:2"`
	CreatedAt     int64    `gorm:"not null;autoCreateTime:false;index:idx_detection_target,priority:4;index:idx_detection_owner,priority:3;index:idx_detection_type,priority:2"`
	EndedAt       int64    `gorm:"not null"`
	Deadline      int64    `gorm:"not null;index:idx_detection_deadline,priority:2"`
	VerifyUntil   int64    `gorm:"not null"`
	Execution     string   `gorm:"size:24;not null;index:idx_detection_deadline,priority:1"`
	Result        string   `gorm:"size:32;not null"`
	Failure       string   `gorm:"size:48;not null"`
	PresetID      string   `gorm:"size:48;not null"`
	PresetVersion string   `gorm:"size:24;not null"`
	Snapshot      LongText `gorm:"not null"`
	HasReport     bool     `gorm:"not null"`
	HasArtwork    bool     `gorm:"not null"`
}

type ModelDetectionArtwork struct {
	RoundID string `gorm:"size:32;primaryKey"`
	PNG     []byte `gorm:"not null"`
}

type ModelDetectionSummary struct {
	FeaturedID    string `gorm:"-" json:"featured_id,omitempty"`
	OwnerID       int    `json:"-"`
	Source        string `json:"-"`
	Author        string `json:"author" gorm:"-"`
	Mine          bool   `json:"mine" gorm:"-"`
	System        bool   `json:"system" gorm:"-"`
	ID            string `json:"id"`
	Kind          string `json:"kind"`
	TargetGroup   string `json:"group"`
	TargetModel   string `json:"model"`
	CreatedAt     int64  `json:"created_at"`
	EndedAt       int64  `json:"ended_at"`
	Execution     string `json:"execution"`
	Result        string `json:"result"`
	Failure       string `json:"failure,omitempty"`
	PresetID      string `json:"preset_id,omitempty"`
	PresetVersion string `json:"preset_version,omitempty"`
	HasReport     bool   `json:"has_report"`
	HasArtwork    bool   `json:"has_artwork"`
}

type ModelDetectionDetail struct {
	ModelDetectionSummary
	Snapshot string `json:"-"`
}

type ModelDetectionFilter struct {
	Search   string
	Featured bool
	OwnerID  int
	Kind     string
	Group    string
	Model    string
	Status   string
	Preset   string
}

type ModelDetectionCursor struct {
	CreatedAt int64  `json:"time"`
	ID        string `json:"id"`
}

const detectionSummaryColumns = "id, owner_id, source, kind, target_group, target_model, created_at, ended_at, execution, result, failure, preset_id, preset_version, has_report, has_artwork"

func CreateModelDetectionRound(ctx context.Context, round *ModelDetectionRound) error {
	if round.Source == "" {
		round.Source = detectionSource(round.Snapshot)
	}
	if round.Kind == DetectionFingerprint && round.Execution == DetectionRunning && round.Source != "unknown" {
		return DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if err := lockDrawingOwner(tx, round.OwnerID); err != nil {
				return err
			}
			var n int64
			if err := tx.Model(&DrawingJob{}).Where("owner_id = ? AND ended_at = 0 AND stage <> ?", round.OwnerID, "queued").Count(&n).Error; err != nil {
				return err
			}
			if n != 0 {
				return ErrDrawingBusy
			}
			return tx.Create(round).Error
		})
	}
	return DB.WithContext(ctx).Create(round).Error
}

func SaveModelDetectionProgress(ctx context.Context, id string, snapshot string) error {
	return DB.WithContext(ctx).Model(&ModelDetectionRound{}).
		Where("id = ? AND execution = ?", id, DetectionRunning).
		Update("snapshot", snapshot).Error
}

// UpdateModelDetectionRoundResult refreshes an already terminal round after a
// follow-up re-sample. It is intentionally not guarded by execution state.
func UpdateModelDetectionRoundResult(ctx context.Context, round ModelDetectionRound) error {
	return DB.WithContext(ctx).Model(&ModelDetectionRound{}).
		Where("id = ?", round.ID).
		Updates(map[string]any{
			"execution": round.Execution, "ended_at": round.EndedAt,
			"result": round.Result, "failure": round.Failure,
			"snapshot": round.Snapshot, "verify_until": round.VerifyUntil,
			"has_report": round.HasReport,
		}).Error
}

// FinishModelDetectionRound changes an executing round exactly once. The artifact and
// its public availability flag commit together.
func FinishModelDetectionRound(ctx context.Context, round ModelDetectionRound, png []byte) (bool, error) {
	if round.Source == "" || round.Source == "unknown" {
		round.Source = detectionSource(round.Snapshot)
	}
	updated := false
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&ModelDetectionRound{}).
			Where("id = ? AND execution = ?", round.ID, DetectionRunning).
			Updates(map[string]any{
				"execution": round.Execution, "ended_at": round.EndedAt,
				"result": round.Result, "failure": round.Failure,
				"snapshot": round.Snapshot, "verify_until": round.VerifyUntil,
				"source": round.Source, "has_report": round.HasReport, "has_artwork": round.HasArtwork || len(png) > 0,
			})
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		if len(png) > 0 {
			if err := tx.Create(&ModelDetectionArtwork{RoundID: round.ID, PNG: png}).Error; err != nil {
				return err
			}
		}
		updated = true
		return nil
	})
	return updated && err == nil, err
}

func RecoverModelDetectionRounds(ctx context.Context, now int64) error {
	return DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&ModelDetectionRound{}).
			Where("execution = ? AND deadline < ?", DetectionRunning, now).
			Updates(map[string]any{"execution": DetectionInterrupted, "failure": "interrupted", "ended_at": gorm.Expr("deadline")}).Error; err != nil {
			return err
		}
		return tx.Model(&ModelDetectionRound{}).
			Where("result = ? AND verify_until < ?", DetectionAwaiting, now).
			Update("result", DetectionExpired).Error
	})
}

const ModelDetectionArtworkRetentionDays = 30

// DeleteExpiredDetectionArtworks removes saved prompts and raster bytes together.
// Round summaries stay available for timelines after their artwork expires.
func DeleteExpiredDetectionArtworks(ctx context.Context, cutoff int64) (int64, error) {
	var total int64
	for {
		var ids []string
		err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			query := tx.Model(&ModelDetectionRound{}).
				Where("kind = ? AND created_at < ? AND execution <> ?", DetectionDrawing, cutoff, DetectionRunning).
				Where("snapshot <> ? OR has_artwork = ?", "", true)
			if err := query.Order("created_at, id").Limit(100).Pluck("id", &ids).Error; err != nil || len(ids) == 0 {
				return err
			}
			if err := tx.Where("stream_id IN ?", ids).Delete(&DrawingChunk{}).Error; err != nil {
				return err
			}
			if err := tx.Model(&DrawingJob{}).Where("id IN ?", ids).Updates(map[string]any{"bytes": 0, "lines": 0}).Error; err != nil {
				return err
			}
			if err := tx.Where("round_id IN ?", ids).Delete(&ModelDetectionArtwork{}).Error; err != nil {
				return err
			}
			return tx.Model(&ModelDetectionRound{}).Where("id IN ?", ids).
				Updates(map[string]any{"snapshot": "", "has_artwork": false}).Error
		})
		if err != nil {
			return total, err
		}
		total += int64(len(ids))
		if len(ids) < 100 {
			return total, nil
		}
	}
}

func GetModelDetectionRound(ctx context.Context, id string) (ModelDetectionDetail, error) {
	var detail ModelDetectionDetail
	err := DB.WithContext(ctx).Model(&ModelDetectionRound{}).
		Select(detectionSummaryColumns+", snapshot").Where("id = ?", id).Take(&detail).Error
	return detail, err
}

func GetOwnedModelDetectionRound(ctx context.Context, id string, ownerID int) (ModelDetectionRound, error) {
	var round ModelDetectionRound
	err := DB.WithContext(ctx).Where("id = ? AND owner_id = ?", id, ownerID).Take(&round).Error
	return round, err
}

func VerifyModelDetectionRound(ctx context.Context, id string, ownerID int, now int64, result, snapshot string, hasReport bool) (bool, error) {
	update := DB.WithContext(ctx).Model(&ModelDetectionRound{}).
		Where("id = ? AND owner_id = ? AND kind = ? AND execution = ? AND result = ? AND verify_until >= ?",
			id, ownerID, DetectionFingerprint, DetectionCompleted, DetectionAwaiting, now).
		Updates(map[string]any{"result": result, "snapshot": snapshot, "has_report": hasReport})
	return update.RowsAffected == 1, update.Error
}

func GetModelDetectionArtwork(ctx context.Context, id string) ([]byte, error) {
	var artwork ModelDetectionArtwork
	completed := DB.Model(&ModelDetectionRound{}).Select("id").Where("id = ? AND kind = ? AND execution = ? AND has_artwork = ?", id, DetectionDrawing, DetectionCompleted, true)
	err := DB.WithContext(ctx).Where("round_id IN (?)", completed).Take(&artwork).Error
	return artwork.PNG, err
}

// DetectionArtworkSources loads a bounded page of private candidates for the
// curator. Public history projections never include owner IDs or raw snapshots.
func DetectionArtworkSources(ctx context.Context, ids []string) ([]ModelDetectionRound, map[string][]byte, error) {
	var rounds []ModelDetectionRound
	images := make(map[string][]byte)
	if len(ids) == 0 {
		return rounds, images, nil
	}
	db := DB.WithContext(ctx)
	if err := db.Where("id IN ? AND kind = ? AND execution = ? AND has_artwork = ?",
		ids, DetectionDrawing, DetectionCompleted, true).Find(&rounds).Error; err != nil {
		return nil, nil, err
	}
	var rendered []string
	for i := range rounds {
		round := &rounds[i]
		if err := loadDrawingMarkup(db, round); err != nil {
			return nil, nil, err
		}
		if round.Result == "rendered" {
			rendered = append(rendered, round.ID)
		}
	}
	if len(rendered) > 0 {
		var artwork []ModelDetectionArtwork
		if err := db.Where("round_id IN ?", rendered).Find(&artwork).Error; err != nil {
			return nil, nil, err
		}
		for _, row := range artwork {
			images[row.RoundID] = row.PNG
		}
	}
	return rounds, images, nil
}

func modelDetectionQuery(ctx context.Context, filter ModelDetectionFilter) *gorm.DB {
	query := DB.WithContext(ctx).Model(&ModelDetectionRound{})
	if filter.OwnerID != 0 {
		query = query.Where("owner_id = ? AND (source IS NULL OR source <> ?)", filter.OwnerID, DetectionDrawingSitePoll)
	}
	if filter.Search != "" {
		term := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(strings.ToLower(filter.Search))
		query = query.Where("LOWER(target_model) LIKE ? ESCAPE '!'", "%"+term+"%")
	}
	if filter.Featured {
		query = query.Where("id IN (?)", DB.Model(&FeaturedArtwork{}).Select("round_id").Where("published = ?", true))
	}
	if filter.Kind != "" {
		query = query.Where("kind = ?", filter.Kind)
	}
	if filter.Group != "" {
		query = query.Where("target_group = ?", filter.Group)
	}
	if filter.Model != "" {
		query = query.Where("target_model = ?", filter.Model)
	}
	if filter.Status != "" {
		query = query.Where("execution = ?", filter.Status)
	}
	if filter.Preset != "" {
		query = query.Where("preset_id = ?", filter.Preset)
	}
	return query
}

func ListModelDetectionRounds(ctx context.Context, filter ModelDetectionFilter, before ModelDetectionCursor, limit int) ([]ModelDetectionSummary, error) {
	query := modelDetectionQuery(ctx, filter)
	if before.ID != "" {
		query = query.Where("created_at < ? OR (created_at = ? AND id < ?)", before.CreatedAt, before.CreatedAt, before.ID)
	}
	rows := make([]ModelDetectionSummary, 0)
	err := query.Select(detectionSummaryColumns).Order("created_at DESC, id DESC").Limit(limit).Find(&rows).Error
	return rows, err
}

func IsModelDetectionMissing(err error) bool {
	return errors.Is(err, gorm.ErrRecordNotFound)
}

func detectionSource(data LongText) string {
	var stored struct {
		Version int
		Source  string
	}
	if data != "" && common.UnmarshalJsonStr(string(data), &stored) == nil && stored.Version >= 2 && (stored.Source == DetectionDrawingManual || stored.Source == DetectionDrawingSitePoll) {
		return stored.Source
	}
	return "unknown"
}

// Pre-migration drawing rounds kept the source only inside the snapshot.
func migrateDetectionSources(db *gorm.DB) error {
	var rows []ModelDetectionRound
	return db.Select("id", "snapshot").Where("source IS NULL OR source = ?", "").FindInBatches(&rows, 64, func(tx *gorm.DB, _ int) error {
		bySource := map[string][]string{}
		for _, row := range rows {
			source := detectionSource(row.Snapshot)
			bySource[source] = append(bySource[source], row.ID)
		}
		for source, ids := range bySource {
			if err := tx.Model(&ModelDetectionRound{}).Where("id IN ? AND (source IS NULL OR source = ?)", ids, "").Update("source", source).Error; err != nil {
				return err
			}
		}
		return nil
	}).Error
}

func MaskDetectionAuthor(username string) string {
	name := []rune(strings.TrimSpace(username))
	switch len(name) {
	case 0:
		return ""
	case 1:
		return "***"
	case 2:
		return string(name[:1]) + "***"
	}
	return string(name[:1]) + "***" + string(name[len(name)-1:])
}

// Personalize only after fetching the page, never in the shared cache.
func AttributeDetections(ctx context.Context, viewer int, rows ...*ModelDetectionSummary) error {
	ids := map[int]bool{}
	for _, row := range rows {
		if row != nil && row.Source != DetectionDrawingSitePoll && row.OwnerID > 0 {
			ids[row.OwnerID] = true
		}
	}
	names := map[int]string{}
	if len(ids) > 0 {
		keys := make([]int, 0, len(ids))
		for id := range ids {
			keys = append(keys, id)
		}
		var users []User
		if err := DB.WithContext(ctx).Select("id", "username").Where("id IN ?", keys).Find(&users).Error; err != nil {
			return err
		}
		for _, u := range users {
			names[u.Id] = MaskDetectionAuthor(u.Username)
		}
	}
	for _, row := range rows {
		if row == nil {
			continue
		}
		row.System = row.Source == DetectionDrawingSitePoll
		row.Mine = !row.System && viewer > 0 && row.OwnerID == viewer
		row.Author = ""
		if !row.System {
			row.Author = names[row.OwnerID]
		}
	}
	return nil
}

func DetectionNeighbors(ctx context.Context, row ModelDetectionSummary, filter ModelDetectionFilter) (string, string, error) {
	filter.Group, filter.Model, filter.Kind = row.TargetGroup, row.TargetModel, row.Kind
	var older, newer string
	err := modelDetectionQuery(ctx, filter).Where("created_at < ? OR (created_at = ? AND id < ?)", row.CreatedAt, row.CreatedAt, row.ID).Order("created_at DESC, id DESC").Limit(1).Pluck("id", &older).Error
	if err != nil {
		return "", "", err
	}
	err = modelDetectionQuery(ctx, filter).Where("created_at > ? OR (created_at = ? AND id > ?)", row.CreatedAt, row.CreatedAt, row.ID).Order("created_at, id").Limit(1).Pluck("id", &newer).Error
	return older, newer, err
}

func DrawingWorkCounts(ctx context.Context) (map[string]int64, error) {
	var rows []struct {
		PresetID string
		Total    int64
	}
	err := DB.WithContext(ctx).Model(&ModelDetectionRound{}).Where("kind = ? AND execution = ? AND has_artwork = ?", DetectionDrawing, DetectionCompleted, true).Select("preset_id,count(*) AS total").Group("preset_id").Find(&rows).Error
	counts := make(map[string]int64, len(rows))
	for _, row := range rows {
		counts[row.PresetID] = row.Total
	}
	return counts, err
}

func loadDrawingMarkup(db *gorm.DB, round *ModelDetectionRound) error {
	if !round.HasArtwork || round.Result != "html" {
		return nil
	}
	var meta struct {
		ContentBytes int64 `json:"content_bytes"`
	}
	if common.UnmarshalJsonStr(string(round.Snapshot), &meta) != nil || meta.ContentBytes == 0 {
		return nil
	}
	var err error
	round.Markup, err = readDrawingBytes(db, round.ID, 0, meta.ContentBytes)
	return err
}

func PublishedDrawingIDs(ctx context.Context, rows ...*ModelDetectionSummary) error {
	var ids []string
	for _, item := range rows {
		if item != nil && item.Kind == DetectionDrawing {
			ids = append(ids, item.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var entries []FeaturedArtwork
	if err := DB.WithContext(ctx).Select("id", "round_id").Where("round_id IN ? AND published = ?", ids, true).Find(&entries).Error; err != nil {
		return err
	}
	active := map[string]string{}
	for _, entry := range entries {
		active[entry.RoundID] = entry.ID
	}
	for _, row := range rows {
		if row != nil {
			row.FeaturedID = active[row.ID]
		}
	}
	return nil
}
