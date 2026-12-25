package model

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

const DrawingLeaseSeconds = 45

var ErrDrawingBusy = errors.New("drawing busy")
var ErrDrawingLease = errors.New("drawing worker lost ownership")

// DrawingJob owns the execution state. The matching round becomes visible in
// history only when a worker starts running the job.
type DrawingJob struct {
	ID            string   `gorm:"primaryKey;size:32;index:idx_drawing_queue,priority:3" json:"id"`
	OwnerID       int      `gorm:"not null;uniqueIndex:uidx_drawing_submit,priority:1;index:idx_drawing_active,priority:1" json:"-"`
	Submission    string   `gorm:"size:64;not null;uniqueIndex:uidx_drawing_submit,priority:2" json:"-"`
	TokenID       int      `json:"-"`
	TargetModel   string   `gorm:"size:255" json:"model"`
	TargetGroup   string   `gorm:"size:64" json:"group"`
	PresetID      string   `gorm:"size:48" json:"preset_id"`
	InputVersion  string   `gorm:"size:96" json:"input_version"`
	Title         string   `gorm:"size:128" json:"title"`
	Settings      LongText `json:"-"`
	Stage         string   `gorm:"size:24;index:idx_drawing_queue,priority:1" json:"stage"`
	CreatedAt     int64    `gorm:"index:idx_drawing_queue,priority:2" json:"created_at"`
	StartedAt     int64    `json:"started_at"`
	EndedAt       int64    `gorm:"index:idx_drawing_active,priority:2;index:idx_drawing_cleanup" json:"ended_at"`
	LeaseUntil    int64    `gorm:"index:idx_drawing_lease" json:"-"`
	Worker        string   `gorm:"size:32" json:"-"`
	Dispatched    bool     `json:"-"`
	StopRequested bool     `json:"stop_requested"`
	Bytes         int64    `json:"bytes"`
	Lines         int      `json:"lines"`
	FirstOutputAt int64    `json:"first_output_at"`
	LastOutputAt  int64    `json:"last_output_at"`
	Failure       string   `gorm:"size:48" json:"failure,omitempty"`
}

// DrawingChunk belongs to a generation or to its independent published copy.
// Byte offsets are exclusive to one stream and always fall on a UTF-8 boundary.
type DrawingChunk struct {
	StreamID  string   `gorm:"size:32;primaryKey"`
	StartByte int64    `gorm:"primaryKey;autoIncrement:false"`
	Content   LongText `gorm:"not null"`
}

// DrawingPlan is a private snapshot of routing and limits, excluding credentials.
type DrawingPlan struct {
	DrawingSettings
	ChannelID int
	KeyIndex  int
	Mapped    string
}

func (job DrawingJob) Plan() (DrawingPlan, error) {
	var plan DrawingPlan
	err := common.UnmarshalJsonStr(string(job.Settings), &plan)
	if err == nil && !plan.Valid() {
		err = errors.New("invalid drawing plan")
	}
	return plan, err
}

func FindDrawingSubmission(ctx context.Context, owner int, submission string) (DrawingJob, error) {
	var job DrawingJob
	err := DB.WithContext(ctx).Session(&gorm.Session{Logger: logger.Discard}).Where("owner_id = ? AND submission = ?", owner, submission).Take(&job).Error
	return job, err
}

func DrawingJobForUser(ctx context.Context, owner int, id string) (DrawingJob, error) {
	var job DrawingJob
	err := DB.WithContext(ctx).Where("id = ? AND owner_id = ?", id, owner).Take(&job).Error
	return job, err
}

func ListDrawingJobs(ctx context.Context, owner int) ([]DrawingJob, error) {
	jobs := []DrawingJob{}
	query := DB.WithContext(ctx).Omit("settings").Where("owner_id = ?", owner)
	err := query.Order("CASE WHEN ended_at = 0 THEN 0 ELSE 1 END,created_at DESC,id DESC").Limit(50).Find(&jobs).Error
	return jobs, err
}

func QueuedDrawings(ctx context.Context) ([]DrawingJob, error) {
	var jobs []DrawingJob
	err := DB.WithContext(ctx).Where("stage = ? AND ended_at = 0", "queued").Order("created_at,id").Limit(128).Find(&jobs).Error
	return jobs, err
}

// All claimants lock the same owner before counting active executions. On
// SQLite start with a write, since SELECT FOR UPDATE is unavailable there.
func lockDrawingOwner(tx *gorm.DB, id int) error {
	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		return tx.Model(&User{}).Where("id = ?", id).UpdateColumn("id", gorm.Expr("id")).Error
	}
	return lockForUpdate(tx).Select("id").Where("id = ?", id).Take(&User{}).Error
}

func SubmitDrawing(ctx context.Context, job DrawingJob, canStart bool) (DrawingJob, error) {
	plan, err := job.Plan()
	if err != nil {
		return job, err
	}
	err = DB.WithContext(ctx).Session(&gorm.Session{Logger: logger.Discard}).Transaction(func(tx *gorm.DB) error {
		if err := lockDrawingOwner(tx, job.OwnerID); err != nil {
			return err
		}
		var existing DrawingJob
		err := tx.Where("owner_id = ? AND submission = ?", job.OwnerID, job.Submission).Take(&existing).Error
		if err == nil {
			job = existing
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		var count int64
		if err := tx.Model(&DrawingJob{}).Where("owner_id = ? AND ended_at = 0", job.OwnerID).Count(&count).Error; err != nil {
			return err
		}
		if count >= 48 || !plan.Queue && (!canStart || count >= int64(plan.UserLimit)) {
			return ErrDrawingBusy
		}
		return tx.Create(&job).Error
	})
	return job, err
}

func ClaimDrawing(ctx context.Context, job *DrawingJob, round *ModelDetectionRound, limit int) error {
	now := time.Now().Unix()
	worker := common.GetUUID()
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockDrawingOwner(tx, job.OwnerID); err != nil {
			return err
		}
		var count int64
		if err := tx.Model(&DrawingJob{}).Where("owner_id = ? AND ended_at = 0 AND (stage <> ? OR created_at < ? OR (created_at = ? AND id < ?))", job.OwnerID, "queued", job.CreatedAt, job.CreatedAt, job.ID).Count(&count).Error; err != nil {
			return err
		}
		if count >= int64(limit) {
			return ErrDrawingBusy
		}
		if err := tx.Model(&ModelDetectionRound{}).Where("owner_id = ? AND kind = ? AND execution = ? AND deadline >= ?", job.OwnerID, DetectionFingerprint, DetectionRunning, now).Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			return ErrDrawingBusy
		}
		r := tx.Model(&DrawingJob{}).Where("id = ? AND stage = ? AND ended_at = 0 AND stop_requested = ?", job.ID, "queued", false).Updates(map[string]any{"worker": worker, "lease_until": now + DrawingLeaseSeconds, "stage": "connecting", "started_at": now})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return ErrDrawingLease
		}
		return tx.Create(round).Error
	})
	if err == nil {
		job.Worker = worker
		job.Stage = "connecting"
		job.StartedAt = now
	}
	return err
}

func activeDrawing(tx *gorm.DB, job DrawingJob) *gorm.DB {
	return tx.Model(&DrawingJob{}).Where("id = ? AND worker = ? AND ended_at = 0 AND lease_until >= ?", job.ID, job.Worker, time.Now().Unix())
}

func AdvanceDrawing(ctx context.Context, job DrawingJob, stage string) error {
	fields := map[string]any{"lease_until": time.Now().Unix() + DrawingLeaseSeconds}
	query := activeDrawing(DB.WithContext(ctx), job).Where("stop_requested = ?", false)
	if stage != "" {
		fields["stage"] = stage
	}
	if stage == "waiting" {
		fields["dispatched"] = true
		query = query.Where("dispatched = ?", false)
	}
	r := query.Updates(fields)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		// MySQL reports zero changed rows for a renewal in the same second.
		if stage == "" {
			var n int64
			if err := activeDrawing(DB.WithContext(ctx), job).Where("stop_requested = ?", false).Count(&n).Error; err == nil && n == 1 {
				return nil
			}
		}
		return ErrDrawingLease
	}
	return nil
}

func StopDrawingJob(ctx context.Context, owner int, id string) (DrawingJob, error) {
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		query := tx.Model(&DrawingJob{}).Where("id = ? AND owner_id = ? AND ended_at = 0", id, owner)
		if err := query.Update("stop_requested", true).Error; err != nil {
			return err
		}
		return tx.Model(&DrawingJob{}).Where("id = ? AND owner_id = ? AND stage = ?", id, owner, "queued").Updates(map[string]any{"stage": DetectionCancelled, "failure": "cancelled", "ended_at": time.Now().Unix()}).Error
	})
	if err != nil {
		return DrawingJob{}, err
	}
	return DrawingJobForUser(ctx, owner, id)
}

func FailQueuedDrawing(ctx context.Context, id, code string) error {
	return DB.WithContext(ctx).Model(&DrawingJob{}).Where("id = ? AND stage = ? AND ended_at = 0", id, "queued").Updates(map[string]any{"stage": DetectionFailed, "failure": code, "ended_at": time.Now().Unix()}).Error
}

func RecoverDrawingJobs(ctx context.Context, now int64) error {
	var jobs []DrawingJob
	if err := DB.WithContext(ctx).Where("lease_until > 0 AND lease_until < ? AND ended_at = 0", now).Limit(128).Find(&jobs).Error; err != nil {
		return err
	}
	for _, job := range jobs {
		err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			retry := !job.Dispatched && !job.StopRequested
			stage := DetectionInterrupted
			if job.StopRequested {
				stage = DetectionCancelled
			}
			fields := map[string]any{"ended_at": now, "stage": stage, "failure": stage}
			if retry {
				fields = map[string]any{"worker": "", "started_at": 0, "lease_until": 0, "stage": "queued"}
			}
			plan, err := job.Plan()
			if err != nil {
				return err
			}
			if !plan.Drafts {
				fields["bytes"] = 0
				fields["lines"] = 0
			}
			r := tx.Model(&DrawingJob{}).Where("id = ? AND worker = ? AND dispatched = ? AND stop_requested = ? AND ended_at = 0 AND lease_until < ?", job.ID, job.Worker, job.Dispatched, job.StopRequested, now).Updates(fields)
			if r.Error != nil || r.RowsAffected != 1 {
				return r.Error
			}
			if !plan.Drafts {
				if err := tx.Where("stream_id = ?", job.ID).Delete(&DrawingChunk{}).Error; err != nil {
					return err
				}
			}
			q := tx.Where("id = ? AND execution = ?", job.ID, DetectionRunning)
			if retry {
				return q.Delete(&ModelDetectionRound{}).Error
			}
			return q.Model(&ModelDetectionRound{}).Updates(map[string]any{"execution": stage, "failure": stage, "ended_at": now}).Error
		})
		if err != nil {
			return err
		}
	}
	return nil
}

const drawingBlockSize = 64 << 10

func storeDrawingBlocks(tx *gorm.DB, id string, offset int64, text string) error {
	if !utf8.ValidString(text) || len(text) > MaxDrawingBytes {
		return ErrDrawingConflict
	}
	db := tx.Session(&gorm.Session{Logger: logger.Discard})
	for len(text) > 0 {
		size := min(drawingBlockSize, len(text))
		for size < len(text) && !utf8.RuneStart(text[size]) {
			size--
		}
		if err := db.Create(&DrawingChunk{StreamID: id, StartByte: offset, Content: LongText(text[:size])}).Error; err != nil {
			return err
		}
		text = text[size:]
		offset += int64(size)
	}
	return nil
}

func AppendDrawing(ctx context.Context, job *DrawingJob, text string) error {
	if text == "" {
		return nil
	}
	now := time.Now().UnixMilli()
	fields := map[string]any{"stage": "generating", "bytes": job.Bytes + int64(len(text)), "last_output_at": now, "lines": gorm.Expr("? + ?", clause.Column{Name: "lines"}, strings.Count(text, "\n"))}
	if job.Bytes == 0 {
		fields["first_output_at"] = now
		fields["lines"] = 1 + strings.Count(text, "\n")
	}
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		r := activeDrawing(tx, *job).Where("bytes = ? AND dispatched = ?", job.Bytes, true).Updates(fields)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return ErrDrawingLease
		}
		return storeDrawingBlocks(tx, job.ID, job.Bytes, text)
	})
	if err == nil {
		job.Bytes += int64(len(text))
	}
	return err
}

// Read only committed contiguous bytes. A cursor may fall in a block after
// reconnecting, but it must never split a UTF-8 code point.
func readDrawingBytes(db *gorm.DB, id string, offset, end int64) (string, error) {
	if offset < 0 || end < offset || end > MaxDrawingBytes {
		return "", ErrDrawingConflict
	}
	var parts []DrawingChunk
	if err := db.Where("stream_id = ? AND start_byte >= ? AND start_byte < ?", id, max(0, offset-drawingBlockSize), end).Order("start_byte").Find(&parts).Error; err != nil {
		return "", err
	}
	var b strings.Builder
	for _, part := range parts {
		if part.StartByte > offset {
			return "", ErrDrawingConflict
		}
		start := offset - part.StartByte
		if start >= int64(len(part.Content)) {
			continue
		}
		length := min(int64(len(part.Content))-start, end-offset)
		data := string(part.Content[start : start+length])
		if !utf8.ValidString(data) {
			return "", ErrDrawingConflict
		}
		b.WriteString(data)
		offset += length
	}
	if offset != end {
		return "", ErrDrawingConflict
	}
	return b.String(), nil
}

func DrawingBytes(ctx context.Context, id string, offset, end int64) (string, error) {
	return readDrawingBytes(DB.WithContext(ctx), id, offset, end)
}

// A conditional terminal write arbitrates stop, recovery and completion. New
// public content and its availability flag commit in this same transaction.
func CommitDrawing(ctx context.Context, job *DrawingJob, round ModelDetectionRound, markup string, keepDraft bool) error {
	return DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if job != nil {
			fields := map[string]any{"stage": round.Execution, "failure": round.Failure, "ended_at": round.EndedAt, "lease_until": 0}
			if markup == "" && !keepDraft {
				fields["bytes"] = 0
				fields["lines"] = 0
			}
			if markup != "" {
				fields["bytes"] = len(markup)
				fields["lines"] = strings.Count(markup, "\n") + 1
			}
			q := activeDrawing(tx, *job)
			if round.Execution != DetectionCancelled {
				q = q.Where("stop_requested = ?", false)
			}
			r := q.Updates(fields)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected != 1 {
				return ErrDrawingLease
			}
			if markup != "" || !keepDraft {
				if err := tx.Where("stream_id = ?", round.ID).Delete(&DrawingChunk{}).Error; err != nil {
					return err
				}
			}
		}
		if markup != "" {
			if err := storeDrawingBlocks(tx, round.ID, 0, markup); err != nil {
				return err
			}
			saved, err := readDrawingBytes(tx, round.ID, 0, int64(len(markup)))
			if err != nil {
				return err
			}
			if saved != markup {
				return ErrDrawingConflict
			}
		}
		r := tx.Model(&ModelDetectionRound{}).Where("id = ? AND execution = ?", round.ID, DetectionRunning).Updates(map[string]any{"execution": round.Execution, "failure": round.Failure, "result": round.Result, "ended_at": round.EndedAt, "snapshot": round.Snapshot, "has_artwork": round.HasArtwork})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return ErrDrawingLease
		}
		return nil
	})
}
