package common

import "time"

type ModelDetectionStage string

const (
	ModelDetectionStageUnknown          ModelDetectionStage = "unknown"
	ModelDetectionStageRequestTransport ModelDetectionStage = "request_transport"
	ModelDetectionStageUpstreamStatus   ModelDetectionStage = "upstream_status"
	ModelDetectionStageResponseRead     ModelDetectionStage = "response_read"
	ModelDetectionStageReplyValidation  ModelDetectionStage = "reply_validation"
	ModelDetectionStageLocalTimeout     ModelDetectionStage = "local_timeout"
	ModelDetectionStageLocalCancel      ModelDetectionStage = "local_cancel"
)

// ModelDetectionDiagnostics carries log-only observations for an internal
// drawing sample. It must not hold upstream error messages or URLs.
type ModelDetectionDiagnostics struct {
	TokenBudget    uint
	MaxBytes       int
	Idle           time.Duration
	Activity       func()
	StreamLimit    bool
	RequestID      string
	Stage          ModelDetectionStage
	UpstreamStatus int // 0 means no HTTP status was observed.
}
