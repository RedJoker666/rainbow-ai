package model

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const FeaturedArtworkGroup = "GPT-PRO 企业组"

var (
	ErrFeaturedConflict  = errors.New("featured gallery changed or artwork already exists")
	ErrFeaturedInvalid   = errors.New("invalid featured artwork or layout")
	ErrFeaturedForbidden = errors.New("not allowed to publish this artwork")
)

// FeaturedArtwork is an independent, retained publication, not a reference
// to the private snapshot. RoundID is unique even while unpublished.
type FeaturedArtwork struct {
	ID          string   `gorm:"size:32;primaryKey"`
	RoundID     string   `gorm:"size:32;not null;uniqueIndex" json:"-"`
	OwnerID     int      `gorm:"not null" json:"-"`
	Source      string   `gorm:"size:16;not null" json:"-"`
	TargetGroup string   `gorm:"size:64;not null"`
	TargetModel string   `gorm:"size:255;not null"`
	Title       string   `gorm:"size:80;not null"`
	Format      string   `gorm:"size:8;not null"`
	HTML        LongText `gorm:"not null" json:"-"`
	Image       []byte   `json:"-"`
	Cover       []byte   `json:"-"`
	HasCover    bool     `gorm:"->;-:migration"`
	Published   bool     `gorm:"not null;index:idx_featured_order,priority:1"`
	Position    int      `gorm:"not null;index:idx_featured_order,priority:2"`
	CreatedAt   int64    `gorm:"not null"`
	UpdatedAt   int64    `gorm:"not null"`
}

type FeaturedGallery struct {
	ID        int    `gorm:"primaryKey;autoIncrement:false"`
	DefaultID string `gorm:"size:32;not null"`
	Revision  int64  `gorm:"not null"`
}

// The caller validates the active administrator session for every publication.
func (item FeaturedArtwork) CanPublish(actorID int) bool { return actorID > 0 }

func MigrateFeaturedArtworks(db *gorm.DB) error {
	if err := db.AutoMigrate(&FeaturedArtwork{}, &FeaturedGallery{}); err != nil {
		return err
	}
	return db.Clauses(clause.OnConflict{DoNothing: true}).Create(&FeaturedGallery{ID: 1}).Error
}

func FeaturedGalleryRevision(ctx context.Context) (int64, error) {
	var gallery FeaturedGallery
	err := DB.WithContext(ctx).Select("revision").Take(&gallery, 1).Error
	return gallery.Revision, err
}

type featuredGalleryListRow struct {
	DefaultID string
	Revision  int64
	FeaturedArtwork
}

func ListFeaturedArtworks(ctx context.Context, admin bool) ([]FeaturedArtwork, string, int64, error) {
	// Read the gallery and its cards in one statement so PostgreSQL READ
	// COMMITTED cannot mix the default from one layout with cards from another.
	// It also avoids three extra round trips through the database.
	fields := []string{
		"g.default_id AS default_id", "g.revision AS revision",
		"COALESCE(a.id, '') AS id", "COALESCE(a.title, '') AS title",
		"COALESCE(a.target_group, '') AS target_group",
		"COALESCE(a.target_model, '') AS target_model",
		"COALESCE(a.format, '') AS format",
		"COALESCE(a.published, false) AS published",
		"COALESCE(a.position, 0) AS position",
		"COALESCE(LENGTH(a.cover), 0) > 0 AS has_cover",
	}
	join := "LEFT JOIN featured_artworks AS a ON 1 = 1"
	if admin {
		fields = append(fields, "COALESCE(a.round_id, '') AS round_id",
			"COALESCE(a.owner_id, 0) AS owner_id", "COALESCE(a.source, '') AS source",
			"COALESCE(a.created_at, 0) AS created_at",
			"COALESCE(a.updated_at, 0) AS updated_at")
	} else {
		join = "LEFT JOIN featured_artworks AS a ON a.published = ?"
	}
	query := DB.WithContext(ctx).Table("featured_galleries AS g")
	if admin {
		query = query.Joins(join)
	} else {
		query = query.Joins(join, true)
	}
	var rows []featuredGalleryListRow
	if err := query.Select(strings.Join(fields, ", ")).Where("g.id = ?", 1).
		Order("a.published DESC, a.position, a.id").Scan(&rows).Error; err != nil {
		return nil, "", 0, err
	}
	if len(rows) == 0 {
		return nil, "", 0, gorm.ErrRecordNotFound
	}
	items := make([]FeaturedArtwork, 0, len(rows))
	for i := range rows {
		if rows[i].ID == "" {
			continue
		}
		items = append(items, rows[i].FeaturedArtwork)
	}
	return items, rows[0].DefaultID, rows[0].Revision, nil
}

func GetFeaturedArtwork(ctx context.Context, id string, cover bool) (FeaturedArtwork, error) {
	fields := "id, format, html, image"
	if cover {
		fields = "id, format, cover"
	}
	var item FeaturedArtwork
	err := DB.WithContext(ctx).Select(fields).Where("id = ? AND published = ?", id, true).Take(&item).Error
	if err == nil && item.ID != id {
		return FeaturedArtwork{}, gorm.ErrRecordNotFound
	}
	if err == nil && !cover {
		err = readPublishedMarkup(DB.WithContext(ctx), &item)
	}
	return item, err
}

// GetFeaturedArtworkVisibility verifies the exact display ID and publication
// state without loading either large media column.
func GetFeaturedArtworkVisibility(ctx context.Context, id string) (FeaturedArtwork, error) {
	var item FeaturedArtwork
	err := DB.WithContext(ctx).Select("id, format, LENGTH(cover) > 0 AS has_cover").
		Where("id = ? AND published = ?", id, true).Take(&item).Error
	if err == nil && item.ID != id {
		return FeaturedArtwork{}, gorm.ErrRecordNotFound
	}
	return item, err
}

// FeaturedArtworkIDs includes retained, unpublished copies: a source can only
// be published once and must be restored through its existing gallery entry.
func FeaturedArtworkIDs(ctx context.Context, roundIDs []string) (map[string]string, error) {
	ids := make(map[string]string)
	if len(roundIDs) == 0 {
		return ids, nil
	}
	var items []FeaturedArtwork
	if err := DB.WithContext(ctx).Select("round_id", "id").Where("round_id IN ?", roundIDs).Find(&items).Error; err != nil {
		return nil, err
	}
	for _, item := range items {
		ids[item.RoundID] = item.ID
	}
	return ids, nil
}

// The conditional write is the first statement on every gallery edit. This
// serializes writers across instances and rolls the revision back on failure.
func editFeaturedGallery(ctx context.Context, revision int64, edit func(*gorm.DB, *FeaturedGallery) error) error {
	return DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&FeaturedGallery{}).Where("id = ? AND revision = ?", 1, revision).
			UpdateColumn("revision", gorm.Expr("revision + 1"))
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrFeaturedConflict
		}
		var gallery FeaturedGallery
		if err := tx.Take(&gallery, 1).Error; err != nil {
			return err
		}
		previous := gallery.DefaultID
		if err := edit(tx, &gallery); err != nil {
			return err
		}
		if previous != gallery.DefaultID {
			return tx.Model(&gallery).Update("default_id", gallery.DefaultID).Error
		}
		return nil
	})
}

func (gallery *FeaturedGallery) appendPosition(tx *gorm.DB, id string) (int, error) {
	var last int
	if err := tx.Model(&FeaturedArtwork{}).Where("published = ?", true).
		Select("COALESCE(MAX(position), 0)").Scan(&last).Error; err != nil {
		return 0, err
	}
	if gallery.DefaultID == "" {
		gallery.DefaultID = id
	}
	return last + 1, nil
}

func validFeaturedTitle(title string) bool {
	return title != "" && strings.TrimSpace(title) == title && utf8.ValidString(title) &&
		!strings.ContainsRune(title, 0) && utf8.RuneCountInString(title) <= 80
}

// prepare verifies the actor, version and media against the locked source and
// returns only the display payload, never a copy of the private snapshot.
func PublishFeaturedArtwork(ctx context.Context, revision int64, roundID string, prepare func(ModelDetectionRound, []byte) (FeaturedArtwork, error)) (string, error) {
	var id string
	err := editFeaturedGallery(ctx, revision, func(tx *gorm.DB, gallery *FeaturedGallery) error {
		var existing int64
		if err := tx.Model(&FeaturedArtwork{}).Where("round_id = ?", roundID).Count(&existing).Error; err != nil {
			return err
		}
		if existing != 0 {
			return ErrFeaturedConflict
		}

		// Match DeleteExpiredDetectionArtworks' lock order. HTML rounds do
		// not have a row in the separate legacy raster table.
		var raster ModelDetectionArtwork
		if err := lockForUpdate(tx).Where("round_id = ?", roundID).Take(&raster).Error; err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		var round ModelDetectionRound
		if err := lockForUpdate(tx).Where("id = ?", roundID).Take(&round).Error; err != nil {
			return err
		}
		if round.ID != roundID {
			return gorm.ErrRecordNotFound
		}
		if err := loadDrawingMarkup(tx, &round); err != nil {
			return err
		}
		item, err := prepare(round, raster.PNG)
		if err != nil {
			return err
		}
		if round.Kind != DetectionDrawing || round.Execution != DetectionCompleted || !round.HasArtwork ||
			round.Failure != "" || !validFeaturedTitle(item.Title) {
			return ErrFeaturedInvalid
		}
		switch item.Format {
		case "html":
			if strings.TrimSpace(string(item.HTML)) == "" || len(item.Image) != 0 {
				return ErrFeaturedInvalid
			}
		case "png", "gif":
			if len(item.Image) == 0 || item.HTML != "" {
				return ErrFeaturedInvalid
			}
		default:
			return ErrFeaturedInvalid
		}
		item.ID, item.RoundID, item.OwnerID = common.GetUUID(), round.ID, round.OwnerID
		item.TargetGroup, item.TargetModel = round.TargetGroup, round.TargetModel
		item.Published = true
		item.Position, err = gallery.appendPosition(tx, item.ID)
		if err != nil {
			return err
		}
		id = item.ID
		if len(item.HTML) > drawingBlockSize {
			if err := storeDrawingBlocks(tx, id, 0, string(item.HTML)); err != nil {
				return err
			}
			item.HTML = LongText("chunks:" + strconv.Itoa(len(item.HTML)))
		}
		return tx.Create(&item).Error
	})
	if err != nil {
		return "", err
	}
	return id, nil
}

func UpdateFeaturedArtwork(ctx context.Context, revision int64, id string, actorID int, title *string, published *bool) error {
	if actorID <= 0 {
		return ErrFeaturedForbidden
	}
	if (title == nil && published == nil) || (title != nil && !validFeaturedTitle(*title)) {
		return ErrFeaturedInvalid
	}
	return editFeaturedGallery(ctx, revision, func(tx *gorm.DB, gallery *FeaturedGallery) error {
		var item FeaturedArtwork
		if err := tx.Select("id, owner_id, target_group, source, published, format, html, image").Where("id = ?", id).Take(&item).Error; err != nil {
			return err
		}
		if item.ID != id {
			return gorm.ErrRecordNotFound
		}
		if published == nil || *published == item.Published {
			if title == nil {
				return ErrFeaturedConflict
			}
			return tx.Model(&item).Update("title", *title).Error
		}
		position := 0
		if *published {
			if !item.CanPublish(actorID) || readPublishedMarkup(tx, &item) != nil || item.Format == "html" && item.HTML == "" || item.Format != "html" && len(item.Image) == 0 {
				return ErrFeaturedForbidden
			}
			var err error
			position, err = gallery.appendPosition(tx, id)
			if err != nil {
				return err
			}
		} else if gallery.DefaultID == id {
			var next FeaturedArtwork
			if err := tx.Select("id").Where("published = ? AND id <> ?", true, id).
				Order("position, id").Limit(1).Find(&next).Error; err != nil {
				return err
			}
			gallery.DefaultID = next.ID
		}
		changes := map[string]any{"published": *published, "position": position}
		if title != nil {
			changes["title"] = *title
		}
		return tx.Model(&item).Updates(changes).Error
	})
}

func LayoutFeaturedArtworks(ctx context.Context, revision int64, ids []string, defaultID string) error {
	return editFeaturedGallery(ctx, revision, func(tx *gorm.DB, gallery *FeaturedGallery) error {
		positions := make(map[string]int, len(ids))
		for i, id := range ids {
			if id == "" || positions[id] != 0 {
				return ErrFeaturedInvalid
			}
			positions[id] = i + 1
		}
		if (len(ids) == 0 && defaultID != "") || (len(ids) > 0 && positions[defaultID] == 0) {
			return ErrFeaturedInvalid
		}
		var items []FeaturedArtwork
		if err := tx.Select("id, position").Where("published = ?", true).Find(&items).Error; err != nil {
			return err
		}
		if len(items) != len(ids) {
			return ErrFeaturedInvalid
		}
		for _, item := range items {
			position := positions[item.ID]
			if position == 0 {
				return ErrFeaturedInvalid
			}
			if position == item.Position {
				continue
			}
			if err := tx.Model(&item).Update("position", position).Error; err != nil {
				return err
			}
		}
		gallery.DefaultID = defaultID
		return nil
	})
}

func readPublishedMarkup(db *gorm.DB, item *FeaturedArtwork) error {
	if size, ok := strings.CutPrefix(string(item.HTML), "chunks:"); ok {
		n, err := strconv.ParseInt(size, 10, 64)
		if err != nil || n <= 0 {
			return ErrFeaturedInvalid
		}
		text, err := readDrawingBytes(db, item.ID, 0, n)
		if err != nil {
			return err
		}
		item.HTML = LongText(text)
	}
	return nil
}

func FeaturedAttribution(ctx context.Context, ids []string) (map[string]*ModelDetectionSummary, error) {
	type credit struct {
		ID        string
		OwnerID   int
		Source    string
		PresetID  string
		CreatedAt int64
		EndedAt   int64
	}
	var rows []credit
	err := DB.WithContext(ctx).Table("featured_artworks AS a").Select("a.id,a.owner_id,a.source,r.preset_id,r.created_at,r.ended_at").Joins("LEFT JOIN model_detection_rounds AS r ON a.round_id = r.id").Where("a.id IN ?", ids).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	result := map[string]*ModelDetectionSummary{}
	for _, row := range rows {
		result[row.ID] = &ModelDetectionSummary{OwnerID: row.OwnerID, Source: row.Source, PresetID: row.PresetID, CreatedAt: row.CreatedAt, EndedAt: row.EndedAt}
	}
	return result, nil
}
