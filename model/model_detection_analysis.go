package model

import (
	"context"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

type DetectionMeasure struct {
	Total      int   `json:"total"`
	Successful int   `json:"successful"`
	Timed      int   `json:"timed"`
	Seconds    int64 `json:"seconds"`
}

type DetectionBucket struct {
	Start       int64            `json:"start"`
	Fingerprint DetectionMeasure `json:"fingerprint"`
	Drawing     DetectionMeasure `json:"drawing"`
}

func (bucket *DetectionBucket) add(r ModelDetectionRound) {
	measure := &bucket.Fingerprint
	success := r.Result == "scored" && r.HasReport
	if r.Kind == DetectionDrawing {
		measure = &bucket.Drawing
		success = r.HasArtwork && (r.Result == "html" || r.Result == "rendered")
	}
	measure.Total++
	if r.Execution != DetectionCompleted {
		return
	}
	if success {
		measure.Successful++
	}
	if r.CreatedAt > 0 && r.EndedAt > r.CreatedAt {
		measure.Timed++
		measure.Seconds += r.EndedAt - r.CreatedAt
	}
}

type DetectionAnalysis struct {
	DetectionBucket
	Until      int64             `json:"until"`
	Trend      []DetectionBucket `json:"trend"`
	Leaders    map[string]int    `json:"leaders"`
	Exclusions map[string]int    `json:"exclusions"`
	Included   int               `json:"included"`
}

func fingerprintLeader(r ModelDetectionRound) (string, string) {
	var data struct {
		Report struct {
			Status       string `json:"status"`
			Used         int    `json:"used"`
			Insufficient bool   `json:"evidence_insufficient"`
			Candidates   []struct {
				Model string   `json:"model"`
				Score *float64 `json:"score"`
			} `json:"candidates"`
		} `json:"report"`
	}
	if r.Execution != DetectionCompleted || !r.HasReport || common.UnmarshalJsonStr(string(r.Snapshot), &data) != nil {
		return "", "no_ranking"
	}
	report := data.Report
	if report.Status == "partial" || report.Used > 0 && report.Used < 3 {
		return "", "partial"
	}
	if report.Status != "scored" || report.Used != 3 {
		return "", "no_ranking"
	}
	if report.Insufficient {
		return "", "insufficient"
	}
	top, best, tied := "", 0.0, false
	for _, candidate := range report.Candidates {
		if candidate.Score == nil || *candidate.Score <= 0 {
			continue
		}
		if *candidate.Score > best {
			top, best, tied = candidate.Model, *candidate.Score, false
		} else if *candidate.Score == best {
			tied = true
		}
	}
	switch {
	case top == "":
		return "", "no_ranking"
	case tied:
		return "", "tie"
	case top == "gpt-6-astra" || top == "gpt-6.1-sol":
		return "", "shared"
	}
	return top, ""
}

// Use UTC time and a single cutoff across engines. Only fingerprint batches
// include snapshots, so a trend request never scans drawing source code.
func AnalyzeDetections(ctx context.Context, target ModelDetectionTarget, window string, until time.Time) (DetectionAnalysis, error) {
	count, step := 24, int64(3600)
	switch window {
	case "7d":
		count, step = 7, 86400
	case "30d":
		count, step = 30, 86400
	case "24h":
	default:
		return DetectionAnalysis{}, ErrDrawingConflict
	}
	a := DetectionAnalysis{Until: until.Unix(), Trend: make([]DetectionBucket, count), Leaders: map[string]int{}, Exclusions: map[string]int{}}
	a.Start = a.Until - int64(count)*step
	for i := range a.Trend {
		a.Trend[i].Start = a.Start + int64(i)*step
	}
	for _, kind := range []string{DetectionFingerprint, DetectionDrawing} {
		columns := detectionSummaryColumns
		if kind == DetectionFingerprint {
			columns += ", snapshot"
		}
		var batch []ModelDetectionRound
		query := modelDetectionQuery(ctx, ModelDetectionFilter{Group: target.TargetGroup, Model: target.TargetModel, Kind: kind}).Select(columns).Where("created_at >= ? AND created_at <= ?", a.Start, a.Until)
		err := query.FindInBatches(&batch, 64, func(_ *gorm.DB, _ int) error {
			for _, r := range batch {
				if r.TargetGroup != target.TargetGroup || r.TargetModel != target.TargetModel {
					continue
				}
				a.DetectionBucket.add(r)
				a.Trend[min(count-1, int((r.CreatedAt-a.Start)/step))].add(r)
				if kind == DetectionFingerprint {
					leader, excluded := fingerprintLeader(r)
					if excluded != "" {
						a.Exclusions[excluded]++
					} else {
						a.Included++
						a.Leaders[leader]++
					}
				}
			}
			return nil
		}).Error
		if err != nil {
			return DetectionAnalysis{}, err
		}
	}
	return a, nil
}
