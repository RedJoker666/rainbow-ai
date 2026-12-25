package model

import (
	"bytes"
	"image"
	"image/gif"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// Use only disposable empty databases: the existing round indexes have fixed
// names, so a table prefix alone would not isolate them on PostgreSQL.
func useFeaturedArtworkDB(t *testing.T, dialect string) {
	t.Helper()
	var driver gorm.Dialector
	versionQuery := "SELECT version()"
	if dialect == "sqlite" {
		driver = sqlite.Open(filepath.Join(t.TempDir(), "gallery.db") + "?_pragma=busy_timeout(30000)&_pragma=journal_mode(WAL)&_txlock=immediate")
		versionQuery = "SELECT sqlite_version()"
	} else {
		key := "TEST_FEATURED_" + strings.ToUpper(dialect) + "_DSN"
		dsn := os.Getenv(key)
		if dsn == "" {
			t.Skip(key + " is not configured")
		}
		if dialect == "mysql" {
			driver = mysql.Open(dsn)
		} else {
			driver = postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true})
		}
	}
	db, err := gorm.Open(driver, newGormConfig(dialect != "postgres"))
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { assert.NoError(t, sqlDB.Close()) })
	tables, err := db.Migrator().GetTables()
	require.NoError(t, err)
	require.Empty(t, tables, "use an empty, dedicated test database")
	var version string
	require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
	t.Logf("%s version: %s", dialect, version)
	previousDB, previousType := DB, common.MainDatabaseType()
	DB = db
	common.SetMainDatabaseType(common.DatabaseType(dialect))
	t.Cleanup(func() {
		DB = previousDB
		common.SetMainDatabaseType(previousType)
		assert.NoError(t, db.Migrator().DropTable(&DrawingJob{}, &DrawingChunk{}, &User{}, &FeaturedGallery{}, &FeaturedArtwork{}, &ModelDetectionArtwork{}, &ModelDetectionRound{}))
	})
	require.NoError(t, db.AutoMigrate(&User{}, &ModelDetectionRound{}, &DrawingJob{}, &DrawingChunk{}, &ModelDetectionArtwork{}))
	require.NoError(t, MigrateFeaturedArtworks(db))
}

func TestFeaturedArtworkTransactions(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect+"/analysis", func(t *testing.T) {
			useFeaturedArtworkDB(t, dialect)
			now := time.Unix(1800000000, 0)
			target := ModelDetectionTarget{TargetGroup: "group", TargetModel: "model"}
			var records []ModelDetectionRound
			for i := range 72 {
				row := ModelDetectionRound{ID: common.GetUUID(), Kind: DetectionFingerprint, TargetModel: target.TargetModel, TargetGroup: target.TargetGroup, Execution: DetectionCompleted, Result: "scored", HasReport: true, CreatedAt: now.Unix() - 86400, EndedAt: now.Unix() - 86399, Snapshot: `{"report":{"status":"scored","used":3,"candidates":[{"model":"A","score":1}]}}`}
				switch i {
				case 0:
					row.CreatedAt--
				case 1:
					row.CreatedAt = now.Unix() - 7*86400
				case 2:
					row.CreatedAt = now.Unix() - 30*86400
				case 3:
					row.CreatedAt = now.Unix() - 30*86400 - 1
				case 4:
					row.TargetGroup = "other"
				case 5:
					row.Snapshot = `{"report":{"status":"partial","used":2}}`
				case 6:
					row.EndedAt = 0
					row.Snapshot = `{"report":{"status":"scored","used":3,"candidates":[{"model":"A","score":1},{"model":"B","score":1}]}}`
				}
				records = append(records, row)
			}
			require.NoError(t, DB.Create(&records).Error)
			for window, total := range map[string]int{"24h": 67, "7d": 69, "30d": 70} {
				a, err := AnalyzeDetections(t.Context(), target, window, now)
				require.NoError(t, err)
				assert.Equal(t, total, a.Fingerprint.Total)
				assert.Equal(t, total-1, a.Fingerprint.Timed)
				assert.Equal(t, total-2, a.Included)
				assert.Equal(t, total-2, a.Leaders["A"])
				assert.Equal(t, map[string]int{"partial": 1, "tie": 1}, a.Exclusions)
			}
		})
		t.Run(dialect+"/jobs", func(t *testing.T) {
			useFeaturedArtworkDB(t, dialect)
			ctx := t.Context()
			now := time.Now().Unix()
			user := User{Username: "drawing-owner", AffCode: "drw"}
			require.NoError(t, DB.Create(&user).Error)
			plan, err := common.Marshal(DrawingPlan{DrawingSettings: DefaultDrawingSettings()})
			require.NoError(t, err)
			job := DrawingJob{ID: common.GetUUID(), OwnerID: user.Id, Stage: "queued", Submission: "same", Settings: LongText(plan), CreatedAt: now}
			var results [2]DrawingJob
			var errs [2]error
			var wg sync.WaitGroup
			for i := range 2 {
				wg.Go(func() {
					input := job
					input.ID = common.GetUUID()
					results[i], errs[i] = SubmitDrawing(ctx, input, true)
				})
			}
			wg.Wait()
			require.NoError(t, errs[0])
			require.NoError(t, errs[1])
			require.Equal(t, results[0].ID, results[1].ID)
			job = results[0]
			round := ModelDetectionRound{ID: job.ID, OwnerID: user.Id, Kind: DetectionDrawing, Execution: DetectionRunning, CreatedAt: now, Deadline: now + 1800}
			for i := range 2 {
				wg.Go(func() { r := round; errs[i] = ClaimDrawing(ctx, &results[i], &r, 1) })
			}
			wg.Wait()
			require.NotEqual(t, errs[0] == nil, errs[1] == nil)
			job, err = DrawingJobForUser(ctx, user.Id, round.ID)
			require.NoError(t, err)
			_, err = StopDrawingJob(ctx, user.Id+1, job.ID)
			require.ErrorIs(t, err, gorm.ErrRecordNotFound)
			old := job
			require.NoError(t, RecoverDrawingJobs(ctx, now+100))
			require.NoError(t, ClaimDrawing(ctx, &job, &round, 1))
			assert.ErrorIs(t, AdvanceDrawing(ctx, old, "waiting"), ErrDrawingLease)
			require.NoError(t, AdvanceDrawing(ctx, job, "waiting"))
			assert.ErrorIs(t, AdvanceDrawing(ctx, job, "waiting"), ErrDrawingLease)
			draft := strings.Repeat("a", drawingBlockSize-1) + "星\n星"
			stale := job
			require.NoError(t, AppendDrawing(ctx, &job, draft))
			assert.ErrorIs(t, AppendDrawing(ctx, &stale, "repeat"), ErrDrawingLease)
			suffix, err := DrawingBytes(ctx, job.ID, drawingBlockSize-1, job.Bytes)
			require.NoError(t, err)
			assert.Equal(t, "星\n星", suffix)
			_, err = DrawingBytes(ctx, job.ID, drawingBlockSize, job.Bytes)
			require.Error(t, err)
			require.NoError(t, RecoverDrawingJobs(ctx, now+100))
			assert.ErrorIs(t, AppendDrawing(ctx, &job, "late"), ErrDrawingLease)
			recovered, err := DrawingJobForUser(ctx, user.Id, job.ID)
			require.NoError(t, err)
			assert.Equal(t, DetectionInterrupted, recovered.Stage)
			assert.Equal(t, job.Bytes, recovered.Bytes)
			job.ID = common.GetUUID()
			job.Submission = "cancel"
			job.Worker = ""
			job.Stage = "queued"
			job.Bytes = 0
			job, err = SubmitDrawing(ctx, job, true)
			require.NoError(t, err)
			for range 2 {
				stopped, err := StopDrawingJob(ctx, user.Id, job.ID)
				require.NoError(t, err)
				assert.Equal(t, DetectionCancelled, stopped.Stage)
			}
			job.ID = common.GetUUID()
			job.Submission = "drafts-off"
			round.ID = job.ID
			job, err = SubmitDrawing(ctx, job, true)
			require.NoError(t, err)
			require.NoError(t, ClaimDrawing(ctx, &job, &round, 1))
			require.NoError(t, AdvanceDrawing(ctx, job, "waiting"))
			require.NoError(t, AppendDrawing(ctx, &job, "private"))
			_, err = StopDrawingJob(ctx, user.Id, job.ID)
			require.NoError(t, err)
			round.Execution = DetectionCompleted
			round.EndedAt = now
			assert.ErrorIs(t, CommitDrawing(ctx, &job, round, "<html>late</html>", false), ErrDrawingLease)
			round.Execution = DetectionCancelled
			require.NoError(t, CommitDrawing(ctx, &job, round, "", false))
			_, err = DrawingBytes(ctx, job.ID, 0, 7)
			require.Error(t, err)
		})
		t.Run(dialect+"/publication", func(t *testing.T) {
			useFeaturedArtworkDB(t, dialect)
			ctx := t.Context()
			require.NoError(t, MigrateFeaturedArtworks(DB))
			items, defaultID, revision, err := ListFeaturedArtworks(ctx, false)
			require.NoError(t, err)
			assert.Empty(t, items)
			assert.Empty(t, defaultID)
			assert.Zero(t, revision)
			current, err := FeaturedGalleryRevision(ctx)
			require.NoError(t, err)
			assert.Equal(t, revision, current)

			round := ModelDetectionRound{ID: "raster", OwnerID: 17, Kind: DetectionDrawing, TargetGroup: FeaturedArtworkGroup,
				TargetModel: "model-a", CreatedAt: 1, Execution: DetectionCompleted, HasArtwork: true, Snapshot: `{"prompt":"private"}`}
			require.NoError(t, CreateModelDetectionRound(ctx, &round))
			frame := image.NewRGBA(image.Rect(0, 0, 1, 1))
			var artwork, cover bytes.Buffer
			require.NoError(t, gif.Encode(&artwork, frame, nil))
			require.NoError(t, png.Encode(&cover, frame))
			require.NoError(t, DB.Create(&ModelDetectionArtwork{RoundID: round.ID, PNG: artwork.Bytes()}).Error)
			prepare := func(source ModelDetectionRound, raster []byte) (FeaturedArtwork, error) {
				assert.Equal(t, round, source)
				assert.Equal(t, artwork.Bytes(), raster)
				return FeaturedArtwork{Title: "星空", Format: "gif", Image: raster, Cover: cover.Bytes()}, nil
			}
			var published [2]string
			winner := raceFeaturedEdits(t, func(i int) error {
				var err error
				published[i], err = PublishFeaturedArtwork(ctx, revision, round.ID, prepare)
				return err
			})
			id := published[winner]
			assert.Empty(t, published[1-winner])
			require.NotEmpty(t, id)
			assert.NotEqual(t, round.ID, id)
			require.NoError(t, MigrateFeaturedArtworks(DB))
			items, defaultID, revision, err = ListFeaturedArtworks(ctx, false)
			require.NoError(t, err)
			require.Len(t, items, 1)
			assert.Equal(t, id, defaultID)
			assert.EqualValues(t, 1, revision)
			assert.Equal(t, "星空", items[0].Title)
			assert.Equal(t, round.TargetModel, items[0].TargetModel)
			assert.Equal(t, round.TargetGroup, items[0].TargetGroup)
			assert.True(t, items[0].HasCover)
			assert.Empty(t, items[0].RoundID)
			assert.Zero(t, items[0].OwnerID)
			assert.Empty(t, items[0].Image)
			assert.Empty(t, items[0].Cover)
			duplicate, err := PublishFeaturedArtwork(ctx, revision, round.ID, prepare)
			assert.ErrorIs(t, err, ErrFeaturedConflict)
			assert.Empty(t, duplicate)
			ids, err := FeaturedArtworkIDs(ctx, []string{round.ID, "other"})
			require.NoError(t, err)
			assert.Equal(t, map[string]string{round.ID: id}, ids)
			removed, err := DeleteExpiredDetectionArtworks(ctx, 2)
			require.NoError(t, err)
			assert.EqualValues(t, 1, removed)
			cleared, err := GetModelDetectionRound(ctx, round.ID)
			require.NoError(t, err)
			assert.Empty(t, cleared.Snapshot)
			assert.False(t, cleared.HasArtwork)
			_, err = GetModelDetectionArtwork(ctx, round.ID)
			assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
			content, err := GetFeaturedArtwork(ctx, id, false)
			require.NoError(t, err)
			assert.Equal(t, artwork.Bytes(), content.Image)
			assert.Empty(t, content.Cover)
			poster, err := GetFeaturedArtwork(ctx, id, true)
			require.NoError(t, err)
			assert.Equal(t, cover.Bytes(), poster.Cover)
			assert.Empty(t, poster.Image)
		})

		t.Run(dialect+"/confirmation", func(t *testing.T) {
			useFeaturedArtworkDB(t, dialect)
			ctx := t.Context()
			round := ModelDetectionRound{ID: "candidate", OwnerID: 17, Kind: DetectionDrawing, TargetGroup: FeaturedArtworkGroup,
				TargetModel: "model-a", CreatedAt: 1, Execution: DetectionCompleted, HasArtwork: true, Snapshot: "original"}
			require.NoError(t, CreateModelDetectionRound(ctx, &round))
			var artwork bytes.Buffer
			require.NoError(t, png.Encode(&artwork, image.NewRGBA(image.Rect(0, 0, 1, 1))))
			require.NoError(t, DB.Create(&ModelDetectionArtwork{RoundID: round.ID, PNG: artwork.Bytes()}).Error)
			prepare := func(source ModelDetectionRound, raster []byte) (FeaturedArtwork, error) {
				if !source.HasArtwork && source.Snapshot == "" && len(raster) == 0 {
					return FeaturedArtwork{}, ErrFeaturedForbidden
				}
				if source.Snapshot != round.Snapshot || !bytes.Equal(raster, artwork.Bytes()) {
					return FeaturedArtwork{}, ErrFeaturedConflict
				}
				return FeaturedArtwork{Title: "Live", Format: "png", Image: raster}, nil
			}
			require.NoError(t, DB.Model(&ModelDetectionRound{}).Where("id = ?", round.ID).UpdateColumn("snapshot", "changed").Error)
			_, err := PublishFeaturedArtwork(ctx, 0, round.ID, prepare)
			require.ErrorIs(t, err, ErrFeaturedConflict)
			require.NoError(t, DB.Model(&ModelDetectionRound{}).Where("id = ?", round.ID).UpdateColumn("snapshot", round.Snapshot).Error)
			_, err = PublishFeaturedArtwork(ctx, 0, round.ID, func(ModelDetectionRound, []byte) (FeaturedArtwork, error) {
				return FeaturedArtwork{Title: "Empty", Format: "html"}, nil
			})
			assert.ErrorIs(t, err, ErrFeaturedInvalid)

			// Only a full publication followed by expiry, or expiry first and
			// a safe refusal, is legal. A half-read source fails this test.
			start := make(chan struct{})
			var wg sync.WaitGroup
			var id string
			var removed int64
			var publishErr, cleanupErr error
			wg.Go(func() { <-start; id, publishErr = PublishFeaturedArtwork(ctx, 0, round.ID, prepare) })
			wg.Go(func() { <-start; removed, cleanupErr = DeleteExpiredDetectionArtworks(ctx, 2) })
			close(start)
			wg.Wait()
			require.NoError(t, cleanupErr)
			assert.EqualValues(t, 1, removed)
			if publishErr != nil {
				require.ErrorIs(t, publishErr, ErrFeaturedForbidden)
				assert.Empty(t, id)
				assertFeaturedLayout(t, 0, "")
				return
			}
			assertFeaturedLayout(t, 1, id, id)
			content, err := GetFeaturedArtwork(ctx, id, false)
			require.NoError(t, err)
			assert.Equal(t, artwork.Bytes(), content.Image)
		})

		t.Run(dialect+"/layout", func(t *testing.T) {
			useFeaturedArtworkDB(t, dialect)
			ctx := t.Context()
			const owner, other = 17, 29
			markup := LongText("<html>" + strings.Repeat("星", (8<<20-13)/3) + "</html>")
			var ids []string
			for i, source := range []struct{ id, origin string }{
				{"old", ""}, {"poll", DetectionDrawingSitePoll}, {"manual", DetectionDrawingManual},
			} {
				round := ModelDetectionRound{ID: source.id, OwnerID: owner, Kind: DetectionDrawing, TargetGroup: "another",
					TargetModel: "model-a", CreatedAt: 1, Execution: DetectionCompleted, HasArtwork: true, Snapshot: `{"prompt":"private"}`}
				require.NoError(t, CreateModelDetectionRound(ctx, &round))
				id, err := PublishFeaturedArtwork(ctx, int64(i), round.ID, func(r ModelDetectionRound, _ []byte) (FeaturedArtwork, error) {
					return FeaturedArtwork{Title: r.ID, Source: source.origin, Format: "html", HTML: markup}, nil
				})
				require.NoError(t, err)
				ids = append(ids, id)
			}
			a, b, c := ids[0], ids[1], ids[2]
			assertFeaturedLayout(t, 3, a, a, b, c)
			require.NoError(t, LayoutFeaturedArtworks(ctx, 3, []string{b, c, a}, a))
			assertFeaturedLayout(t, 4, a, b, c, a)
			require.NoError(t, LayoutFeaturedArtworks(ctx, 4, []string{b, c, a}, c))
			for _, invalid := range [][]string{{a, b}, {a, c, c}, {c, b, "unknown"}} {
				assert.ErrorIs(t, LayoutFeaturedArtworks(ctx, 5, invalid, c), ErrFeaturedInvalid)
			}
			assert.ErrorIs(t, LayoutFeaturedArtworks(ctx, 5, ids, ""), ErrFeaturedInvalid)
			assert.ErrorIs(t, UpdateFeaturedArtwork(ctx, 5, c, other, new(" "), new(false)), ErrFeaturedInvalid)
			assertFeaturedLayout(t, 5, c, b, c, a)
			require.NoError(t, UpdateFeaturedArtwork(ctx, 5, c, other, new("Renamed"), new(false)))
			assertFeaturedLayout(t, 6, b, b, a)
			assert.ErrorIs(t, LayoutFeaturedArtworks(ctx, 6, []string{a, b}, c), ErrFeaturedInvalid)
			assert.ErrorIs(t, LayoutFeaturedArtworks(ctx, 6, []string{a, c}, a), ErrFeaturedInvalid)
			for _, cover := range []bool{false, true} {
				_, err := GetFeaturedArtwork(ctx, c, cover)
				assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
			}
			require.NoError(t, UpdateFeaturedArtwork(ctx, 6, b, other, nil, new(false)))
			require.NoError(t, UpdateFeaturedArtwork(ctx, 7, a, other, nil, new(false)))
			assertFeaturedLayout(t, 8, "")
			retained, _, _, err := ListFeaturedArtworks(ctx, true)
			require.NoError(t, err)
			assert.Len(t, retained, 3)
			links, err := FeaturedArtworkIDs(ctx, []string{"old", "poll", "manual"})
			require.NoError(t, err)
			assert.Equal(t, map[string]string{"old": a, "poll": b, "manual": c}, links)
			removed, err := DeleteExpiredDetectionArtworks(ctx, 2)
			require.NoError(t, err)
			assert.EqualValues(t, 3, removed)
			for _, id := range []string{a, c} {
				assert.ErrorIs(t, UpdateFeaturedArtwork(ctx, 8, id, 0, new("Rejected"), new(true)), ErrFeaturedForbidden)
			}
			require.NoError(t, UpdateFeaturedArtwork(ctx, 8, b, other, nil, new(true)))
			require.NoError(t, UpdateFeaturedArtwork(ctx, 9, a, other, nil, new(true)))
			require.NoError(t, UpdateFeaturedArtwork(ctx, 10, c, other, nil, new(true)))
			assertFeaturedLayout(t, 11, b, b, a, c)
			all, _, _, err := ListFeaturedArtworks(ctx, true)
			require.NoError(t, err)
			require.Len(t, all, 3)
			assert.Equal(t, DetectionDrawingSitePoll, all[0].Source)
			assert.Equal(t, "Renamed", all[2].Title)
			assert.False(t, all[2].HasCover)
			assert.Empty(t, all[2].HTML)
			content, err := GetFeaturedArtwork(ctx, c, false)
			require.NoError(t, err)
			assert.Equal(t, markup, content.HTML)

			// Competing layouts must commit as units: both the order and the
			// independent default must come from the one winning request.
			orders := [][]string{{c, b, a}, {a, c, b}}
			winner := raceFeaturedEdits(t, func(i int) error {
				return LayoutFeaturedArtworks(ctx, 11, orders[i], orders[i][2])
			})
			assertFeaturedLayout(t, 12, orders[winner][2], orders[winner]...)
			assert.ErrorIs(t, UpdateFeaturedArtwork(ctx, 11, c, other, new("Stale"), nil), ErrFeaturedConflict)
			require.NoError(t, UpdateFeaturedArtwork(ctx, 12, c, other, new("New title"), nil))
			cards, _, _, err := ListFeaturedArtworks(ctx, false)
			require.NoError(t, err)
			require.Len(t, cards, 3)
			assert.Equal(t, "New title", cards[slices.Index(orders[winner], c)].Title)
			assertFeaturedLayout(t, 13, orders[winner][2], orders[winner]...)
		})

		t.Run(dialect+"/media-visibility", func(t *testing.T) {
			useFeaturedArtworkDB(t, dialect)
			ctx := t.Context()
			var poster bytes.Buffer
			require.NoError(t, png.Encode(&poster, image.NewRGBA(image.Rect(0, 0, 2, 2))))
			const withCover, withoutCover, unpublished = "cover-visible", "html-visible", "withdrawn"
			items := []FeaturedArtwork{
				{ID: withCover, RoundID: "round-1", Source: DetectionDrawingManual,
					TargetGroup: FeaturedArtworkGroup, TargetModel: "model-a", Title: "Cover",
					Format: "png", Image: poster.Bytes(), Cover: poster.Bytes(),
					Published: true, CreatedAt: 1, UpdatedAt: 1},
				{ID: withoutCover, RoundID: "round-2", Source: DetectionDrawingManual,
					TargetGroup: FeaturedArtworkGroup, TargetModel: "model-a", Title: "HTML",
					Format: "html", HTML: "<canvas></canvas>",
					Published: true, CreatedAt: 1, UpdatedAt: 1},
				{ID: unpublished, RoundID: "round-3", Source: DetectionDrawingManual,
					TargetGroup: FeaturedArtworkGroup, TargetModel: "model-a", Title: "Withdrawn",
					Format: "png", Image: poster.Bytes(), Cover: poster.Bytes(),
					Published: false, CreatedAt: 1, UpdatedAt: 1},
			}
			require.NoError(t, DB.Create(&items).Error)

			checkVisibility := func(id, format string, hasCover, published bool) {
				t.Helper()
				visible, err := GetFeaturedArtworkVisibility(ctx, id)
				content, contentErr := GetFeaturedArtwork(ctx, id, false)
				poster, coverErr := GetFeaturedArtwork(ctx, id, true)
				if !published {
					assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
					assert.ErrorIs(t, contentErr, gorm.ErrRecordNotFound)
					assert.ErrorIs(t, coverErr, gorm.ErrRecordNotFound)
					return
				}
				require.NoError(t, err)
				assert.Equal(t, id, visible.ID)
				assert.Equal(t, format, visible.Format)
				assert.Equal(t, hasCover, visible.HasCover)
				assert.Empty(t, visible.HTML)
				assert.Empty(t, visible.Image)
				assert.Empty(t, visible.Cover)
				require.NoError(t, contentErr)
				assert.Equal(t, id, content.ID)
				assert.Equal(t, format, content.Format)
				require.NoError(t, coverErr)
				assert.Equal(t, hasCover, len(poster.Cover) > 0)
			}

			checkVisibility(withCover, "png", true, true)
			checkVisibility(withoutCover, "html", false, true)
			checkVisibility(unpublished, "png", true, false)
			_, err := GetFeaturedArtworkVisibility(ctx, withCover+"-other")
			assert.ErrorIs(t, err, gorm.ErrRecordNotFound)

			require.NoError(t, DB.Model(&FeaturedArtwork{}).Where("id = ?", withCover).
				UpdateColumn("published", false).Error)
			checkVisibility(withCover, "png", true, false)
			require.NoError(t, DB.Model(&FeaturedArtwork{}).Where("id = ?", withCover).
				UpdateColumn("published", true).Error)
			checkVisibility(withCover, "png", true, true)
		})
	}
}

// Exactly one edit based on the same revision may commit.
func raceFeaturedEdits(t *testing.T, edit func(int) error) int {
	t.Helper()
	start := make(chan struct{})
	var wg sync.WaitGroup
	var errs [2]error
	for i := range errs {
		wg.Go(func() {
			<-start
			errs[i] = edit(i)
		})
	}
	close(start)
	wg.Wait()
	winner := 0
	if errs[0] != nil {
		winner = 1
	}
	require.NoError(t, errs[winner])
	assert.ErrorIs(t, errs[1-winner], ErrFeaturedConflict)
	return winner
}

func assertFeaturedLayout(t *testing.T, wantRevision int64, wantDefault string, wantIDs ...string) {
	t.Helper()
	items, defaultID, revision, err := ListFeaturedArtworks(t.Context(), false)
	require.NoError(t, err)
	assert.Equal(t, wantRevision, revision)
	assert.Equal(t, wantDefault, defaultID)
	var ids []string
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	assert.Equal(t, wantIDs, ids)
}
