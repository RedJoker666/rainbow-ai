package model

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"gorm.io/gorm"
)

type ModelDetectionTarget struct {
	TargetGroup string `json:"group"`
	TargetModel string `json:"model"`
}

type ModelDetectionReportSnapshot struct {
	ModelDetectionDetail
	LatestExecution string
	LatestAt        int64
}

// LatestModelDetectionReportSnapshots returns one persisted ranking per visible target.
// Keep the snapshot projection separate from the timeline UNION, which returns summaries only.
func LatestModelDetectionReportSnapshots(ctx context.Context, display *[]ModelDetectionTarget, ownerID int) ([]ModelDetectionReportSnapshot, error) {
	query := DB.WithContext(ctx).Model(&ModelDetectionRound{}).Where("kind = ? AND has_report = ?", DetectionFingerprint, true)
	if ownerID != 0 {
		query = query.Where("owner_id = ?", ownerID)
	}
	if display != nil && ownerID == 0 {
		query = restrictDetectionTargets(query, *display)
	}
	var rows []ModelDetectionReportSnapshot
	latest := ` FROM model_detection_rounds recent
		WHERE recent.target_group = model_detection_rounds.target_group AND recent.target_model = model_detection_rounds.target_model
		AND recent.kind = model_detection_rounds.kind ORDER BY recent.created_at DESC, recent.id DESC LIMIT 1)`
	err := query.Where(`NOT EXISTS (SELECT 1 FROM model_detection_rounds newer
		WHERE newer.target_group = model_detection_rounds.target_group AND newer.target_model = model_detection_rounds.target_model
		AND newer.kind = model_detection_rounds.kind AND newer.has_report = ?
		AND (newer.created_at > model_detection_rounds.created_at OR (newer.created_at = model_detection_rounds.created_at AND newer.id > model_detection_rounds.id)))`, true).
		Select("id, target_group, target_model, created_at, snapshot, (SELECT recent.execution" + latest + " AS latest_execution, (SELECT recent.created_at" + latest + " AS latest_at").Find(&rows).Error
	return rows, err
}

type ModelDetectionTargetOverview struct {
	ModelDetectionTarget
	Fingerprint []ModelDetectionSummary `json:"fingerprint"`
	Drawing     []ModelDetectionSummary `json:"drawing"`
	Latest      *ModelDetectionSummary  `json:"latest"`
	Report      *ModelDetectionSummary  `json:"latest_report"`
	Artwork     *ModelDetectionSummary  `json:"latest_artwork"`
	Stats       ModelDetectionStats     `json:"stats"`
}

type ModelDetectionStats struct {
	Fingerprint int64 `json:"fingerprint"`
	Drawing     int64 `json:"drawing"`
	Failed      int64 `json:"failed"`
	Total       int64 `json:"total"`
	Completed   int64 `json:"completed"`
}

// ModelDetectionOverview pages targets first. A bounded UNION returns the lanes
// and latest assets in one query without depending on window functions.
func ModelDetectionOverview(ctx context.Context, filter ModelDetectionFilter, after ModelDetectionTarget, limit int, since int64) ([]ModelDetectionTargetOverview, error) {
	targets, err := listModelDetectionTargets(ctx, filter, after, limit, CurrentModelDetectionSettings().Display)
	if err != nil {
		return nil, err
	}
	result := make([]ModelDetectionTargetOverview, len(targets))
	if len(targets) == 0 {
		return result, nil
	}
	slots := make(map[ModelDetectionTarget]int, len(targets))
	var parts []string
	var args []any
	conditions := DB.WithContext(ctx).Session(&gorm.Session{NewDB: true})
	for i, target := range targets {
		result[i] = ModelDetectionTargetOverview{ModelDetectionTarget: target, Fingerprint: []ModelDetectionSummary{}, Drawing: []ModelDetectionSummary{}}
		slots[target] = i
		conditions = conditions.Or("(target_group = ? AND target_model = ?)", target.TargetGroup, target.TargetModel)
		for lane, kind := range []string{DetectionFingerprint, DetectionDrawing, DetectionFingerprint, DetectionDrawing} {
			base := modelDetectionQuery(ctx, ModelDetectionFilter{OwnerID: filter.OwnerID, Kind: kind, Group: target.TargetGroup, Model: target.TargetModel}).Order("created_at DESC, id DESC")
			switch lane {
			case 2:
				base = base.Where("has_report = ?", true).Limit(1)
			case 3:
				base = base.Where("has_artwork = ?", true).Limit(1)
			default:
				base = base.Limit(48)
			}
			parts = append(parts, "SELECT ? AS lane, r.* FROM (?) AS r")
			args = append(args, lane, base.Select(detectionSummaryColumns))
		}
	}
	var rows []struct {
		ModelDetectionSummary
		Lane int
	}
	err = DB.WithContext(ctx).Raw("SELECT * FROM ("+strings.Join(parts, " UNION ALL ")+") AS lanes ORDER BY lane, created_at, id", args...).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		summary := row.ModelDetectionSummary
		slot, ok := slots[ModelDetectionTarget{TargetGroup: summary.TargetGroup, TargetModel: summary.TargetModel}]
		if !ok {
			continue
		}
		target := &result[slot]
		switch row.Lane {
		case 0:
			target.Fingerprint = append(target.Fingerprint, summary)
		case 1:
			target.Drawing = append(target.Drawing, summary)
		case 2:
			target.Report = &summary
		case 3:
			target.Artwork = &summary
		}
		if row.Lane < 2 && (target.Latest == nil || target.Latest.CreatedAt < summary.CreatedAt ||
			target.Latest.CreatedAt == summary.CreatedAt && target.Latest.ID < summary.ID) {
			target.Latest = &summary
		}
	}
	var counts []struct {
		ModelDetectionTarget
		Kind      string
		Execution string
		Count     int64
	}
	countQuery := DB.WithContext(ctx).Model(&ModelDetectionRound{}).Where(conditions).Where("created_at >= ?", since)
	if filter.OwnerID != 0 {
		countQuery = countQuery.Where("owner_id = ?", filter.OwnerID)
	}
	err = countQuery.
		Select("target_group, target_model, kind, execution, count(*) AS count").
		Group("target_group, target_model, kind, execution").Find(&counts).Error
	if err != nil {
		return nil, err
	}
	for _, count := range counts {
		if slot, ok := slots[count.ModelDetectionTarget]; ok {
			result[slot].Stats.add(count.Kind, count.Execution, count.Count)
		}
	}
	return result, nil
}

func (stat *ModelDetectionStats) add(kind, execution string, count int64) {
	stat.Total += count
	switch kind {
	case DetectionFingerprint:
		stat.Fingerprint += count
	case DetectionDrawing:
		stat.Drawing += count
	}
	switch execution {
	case DetectionFailed, DetectionInterrupted:
		stat.Failed += count
	case DetectionCompleted:
		stat.Completed += count
	}
}

func listModelDetectionTargets(ctx context.Context, filter ModelDetectionFilter, after ModelDetectionTarget, limit int, display *[]ModelDetectionTarget) ([]ModelDetectionTarget, error) {
	var targets []ModelDetectionTarget
	if display == nil || filter.Status != "" || filter.OwnerID != 0 {
		query := modelDetectionQuery(ctx, filter)
		if display != nil {
			query = restrictDetectionTargets(query, *display)
		}
		if after.TargetGroup != "" {
			query = query.Where("target_group > ? OR (target_group = ? AND target_model > ?)", after.TargetGroup, after.TargetGroup, after.TargetModel)
		}
		err := query.Select("target_group, target_model").Group("target_group, target_model").Order("target_group, target_model").Limit(limit).Find(&targets).Error
		return targets, err
	}
	compare := func(a, b ModelDetectionTarget) int {
		if n := cmp.Compare(a.TargetGroup, b.TargetGroup); n != 0 {
			return n
		}
		return cmp.Compare(a.TargetModel, b.TargetModel)
	}
	for _, target := range *display {
		if (filter.Group == "" || target.TargetGroup == filter.Group) && (filter.Model == "" || target.TargetModel == filter.Model) && compare(target, after) > 0 {
			targets = append(targets, target)
		}
	}
	slices.SortFunc(targets, compare)
	return targets[:min(limit, len(targets))], nil
}

func restrictDetectionTargets(query *gorm.DB, targets []ModelDetectionTarget) *gorm.DB {
	if len(targets) == 0 {
		return query.Where("1 = 0")
	}
	conditions := query.Session(&gorm.Session{NewDB: true})
	for _, target := range targets {
		conditions = conditions.Or("(target_group = ? AND target_model = ?)", target.TargetGroup, target.TargetModel)
	}
	return query.Where(conditions)
}

type ModelDetectionOverviewTotals struct {
	Group  string `json:"group"`
	Models int64  `json:"models"`
	ModelDetectionStats
}

// ModelDetectionOverviewTotalsByGroup aggregates across all visible targets, independently of page size.
func ModelDetectionOverviewTotalsByGroup(ctx context.Context, display *[]ModelDetectionTarget, since, until int64, ownerID int) ([]ModelDetectionOverviewTotals, error) {
	groups := make(map[string]*ModelDetectionOverviewTotals)
	if display == nil || ownerID != 0 {
		var counts []struct {
			TargetGroup string
			Count       int64
		}
		targets := modelDetectionQuery(ctx, ModelDetectionFilter{OwnerID: ownerID}).Select("target_group, target_model").Group("target_group, target_model")
		if err := DB.WithContext(ctx).Table("(?) AS targets", targets).Select("target_group, count(*) AS count").Group("target_group").Scan(&counts).Error; err != nil {
			return nil, err
		}
		for _, row := range counts {
			groups[row.TargetGroup] = &ModelDetectionOverviewTotals{Group: row.TargetGroup, Models: row.Count}
		}
	} else {
		for _, target := range *display {
			if groups[target.TargetGroup] == nil {
				groups[target.TargetGroup] = &ModelDetectionOverviewTotals{Group: target.TargetGroup}
			}
			groups[target.TargetGroup].Models++
		}
	}
	var counts []struct {
		TargetGroup, Kind, Execution string
		Count                        int64
	}
	query := modelDetectionQuery(ctx, ModelDetectionFilter{OwnerID: ownerID}).Where("created_at >= ? AND created_at <= ?", since, until)
	if display != nil && ownerID == 0 {
		query = restrictDetectionTargets(query, *display)
	}
	if err := query.Select("target_group, kind, execution, count(*) AS count").Group("target_group, kind, execution").Find(&counts).Error; err != nil {
		return nil, err
	}
	for _, row := range counts {
		if group := groups[row.TargetGroup]; group != nil {
			group.add(row.Kind, row.Execution, row.Count)
		}
	}
	result := make([]ModelDetectionOverviewTotals, 0, len(groups))
	for _, group := range groups {
		result = append(result, *group)
	}
	slices.SortFunc(result, func(a, b ModelDetectionOverviewTotals) int { return cmp.Compare(a.Group, b.Group) })
	return result, nil
}
