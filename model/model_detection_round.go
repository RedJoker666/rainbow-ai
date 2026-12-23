package model

import (
	"context"
	"errors"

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
	ID            string   `gorm:"size:32;primaryKey;index:idx_detection_target,priority:5;index:idx_detection_owner,priority:4;index:idx_detection_type,priority:3"`
	OwnerID       int      `gorm:"not null;index:idx_detection_owner,priority:1"`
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
	OwnerID int
	Kind    string
	Group   string
	Model   string
	Status  string
	Preset  string
}

type ModelDetectionCursor struct {
	CreatedAt int64  `json:"time"`
	ID        string `json:"id"`
}

const detectionSummaryColumns = "id, kind, target_group, target_model, created_at, ended_at, execution, result, failure, preset_id, preset_version, has_report, has_artwork"

func CreateModelDetectionRound(ctx context.Context, round *ModelDetectionRound) error {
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
	updated := false
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&ModelDetectionRound{}).
			Where("id = ? AND execution = ?", round.ID, DetectionRunning).
			Updates(map[string]any{
				"execution": round.Execution, "ended_at": round.EndedAt,
				"result": round.Result, "failure": round.Failure,
				"snapshot": round.Snapshot, "verify_until": round.VerifyUntil,
				"has_report": round.HasReport, "has_artwork": round.HasArtwork || len(png) > 0,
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
	err := DB.WithContext(ctx).Where("round_id = ?", id).Take(&artwork).Error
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
	if err := db.Where("id IN ? AND kind = ? AND target_group = ? AND execution = ? AND has_artwork = ?",
		ids, DetectionDrawing, FeaturedArtworkGroup, DetectionCompleted, true).Find(&rounds).Error; err != nil {
		return nil, nil, err
	}
	var rendered []string
	for _, round := range rounds {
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
		query = query.Where("owner_id = ?", filter.OwnerID)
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
