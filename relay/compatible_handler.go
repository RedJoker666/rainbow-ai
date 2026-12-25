package relay

import (
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relay/requestplugin"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/model_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/samber/lo"

	"github.com/gin-gonic/gin"
)

func ModelDetectionTokenBudget(drawing bool) uint {
	if drawing {
		return 128 << 10
	}
	return 4096
}

// ValidModelDetectionRequest keeps detector probes bounded after configured
// request mutations. It is also checked on the final outbound JSON.
func ValidModelDetectionRequest(c *gin.Context, request *dto.GeneralOpenAIRequest) bool {
	limit := max(lo.FromPtr(request.MaxTokens), lo.FromPtr(request.MaxCompletionTokens))
	budget := ModelDetectionTokenBudget(common.GetContextKeyBool(c, constant.ContextKeyModelDetectionDrawing))
	if d, ok := common.GetContextKeyType[*relaycommon.ModelDetectionDiagnostics](c, constant.ContextKeyModelDetectionDiagnostics); ok && d != nil && d.TokenBudget > 0 {
		budget = min(budget, d.TokenBudget)
	}
	return limit > 0 && limit <= budget &&
		lo.FromPtr(request.Stream) == common.GetContextKeyBool(c, constant.ContextKeyModelDetectionStream) &&
		lo.FromPtrOr(request.N, 1) == 1 && len(request.Tools) == 0 && len(request.Functions) == 0 &&
		request.WebSearchOptions == nil && len(request.SearchParameters) == 0 &&
		len(request.Audio) == 0 && len(request.Modalities) == 0 && len(request.ExtraBody) == 0
}

func modelDetectionRejected() *types.NewAPIError {
	return types.NewErrorWithStatusCode(fmt.Errorf("incompatible detection sample"), types.ErrorCodeRequestRejected, http.StatusBadRequest)
}

func validModelDetectionChatSample(c *gin.Context, request *dto.GeneralOpenAIRequest) bool {
	if request == nil || request.Model != common.GetContextKeyString(c, constant.ContextKeyModelDetectionTarget) ||
		!ValidModelDetectionRequest(c, request) || len(request.Messages) != 1 {
		return false
	}
	message := request.Messages[0]
	text, ok := message.Content.(string)
	return ok && message.Role == "user" && text == common.GetContextKeyString(c, constant.ContextKeyModelDetectionPrompt)
}

func TextHelper(c *gin.Context, info *relaycommon.RelayInfo) (newAPIError *types.NewAPIError) {
	detection := common.GetContextKeyBool(c, constant.ContextKeyModelDetectionSample)
	info.InitChannelMeta(c)

	textReq, ok := info.Request.(*dto.GeneralOpenAIRequest)
	if !ok {
		return types.NewErrorWithStatusCode(fmt.Errorf("invalid request type, expected dto.GeneralOpenAIRequest, got %T", info.Request), types.ErrorCodeInvalidRequest, http.StatusBadRequest, types.ErrOptionWithSkipRetry())
	}

	request, err := common.DeepCopy(textReq)
	if err != nil {
		return types.NewError(fmt.Errorf("failed to copy request to GeneralOpenAIRequest: %w", err), types.ErrorCodeInvalidRequest, types.ErrOptionWithSkipRetry())
	}

	if request.WebSearchOptions != nil {
		c.Set("chat_completion_web_search_context_size", request.WebSearchOptions.SearchContextSize)
	}

	err = helper.ModelMappedHelper(c, info, request)
	if err != nil {
		return types.NewError(err, types.ErrorCodeChannelModelMappedError, types.ErrOptionWithSkipRetry())
	}
	if err := helper.ApplyReasoningModelSuffix(c, info, request); err != nil {
		return newConvertRequestFailedError(c, info, err)
	}

	includeUsage := true
	// 判断用户是否需要返回使用情况
	if request.StreamOptions != nil {
		includeUsage = request.StreamOptions.IncludeUsage
	}

	// 如果不支持StreamOptions，将StreamOptions设置为nil
	if !info.SupportStreamOptions || !lo.FromPtrOr(request.Stream, false) {
		request.StreamOptions = nil
	} else {
		// 如果支持StreamOptions，且请求中没有设置StreamOptions，根据配置文件设置StreamOptions
		if constant.ForceStreamOption {
			request.StreamOptions = &dto.StreamOptions{
				IncludeUsage: true,
			}
		}
	}

	info.ShouldIncludeUsage = includeUsage

	adaptor := GetAdaptor(info.ApiType)
	if adaptor == nil {
		return types.NewError(fmt.Errorf("invalid api type: %d", info.ApiType), types.ErrorCodeInvalidApiType, types.ErrOptionWithSkipRetry())
	}
	adaptor.Init(info)

	passThroughGlobal := model_setting.GetGlobalSettings().PassThroughRequestEnabled
	viaResponses := info.RelayMode == relayconstant.RelayModeChatCompletions && !passThroughGlobal &&
		!info.ChannelSetting.PassThroughBodyEnabled && service.ShouldChatCompletionsUseResponsesGlobal(info.ChannelId, info.ChannelType, info.OriginModelName)
	detectionResponses := detection && common.GetContextKeyBool(c, constant.ContextKeyModelDetectionResponses)
	if detection && (info.ChannelType != constant.ChannelTypeOpenAI || passThroughGlobal || info.ChannelSetting.PassThroughBodyEnabled || (viaResponses && !detectionResponses)) {
		return modelDetectionRejected()
	}
	if detectionResponses {
		viaResponses = true
	}
	if viaResponses {
		if detection && !validModelDetectionChatSample(c, request) {
			return modelDetectionRejected()
		}
		applySystemPromptIfNeeded(c, info, request)
		if detection && !validModelDetectionChatSample(c, request) {
			return modelDetectionRejected()
		}
		usage, newApiErr := textRequestViaResponses(c, info, adaptor, request)
		if newApiErr != nil {
			return newApiErr
		}

		var containAudioTokens = usage.CompletionTokenDetails.AudioTokens > 0 || usage.PromptTokensDetails.AudioTokens > 0
		var containsAudioRatios = ratio_setting.ContainsAudioRatio(info.OriginModelName) || ratio_setting.ContainsAudioCompletionRatio(info.OriginModelName)

		if containAudioTokens && containsAudioRatios {
			service.PostAudioConsumeQuota(c, info, usage, nil)
		} else {
			service.PostTextConsumeQuota(c, info, usage, nil)
		}
		return nil
	}

	var requestBody io.Reader

	if passThroughGlobal || info.ChannelSetting.PassThroughBodyEnabled {
		storage, err := common.GetBodyStorage(c)
		if err != nil {
			return types.NewErrorWithStatusCode(err, types.ErrorCodeReadRequestBodyFailed, http.StatusBadRequest, types.ErrOptionWithSkipRetry())
		}
		if newAPIError = requestplugin.PassThrough(c, info, storage); newAPIError != nil {
			return newAPIError
		}
		if common.DebugEnabled {
			if debugBytes, bErr := storage.Bytes(); bErr == nil {
				logger.LogDebug(c, "requestBody: %s", debugBytes)
			}
		}
		requestBody = common.NewReplayableBodyReader(storage)
	} else {
		convertedRequest, err := adaptor.ConvertOpenAIRequest(c, info, request)
		if err != nil {
			return newConvertRequestFailedError(c, info, err)
		}
		relaycommon.AppendRequestConversionFromRequest(info, convertedRequest)

		if req, ok := convertedRequest.(*dto.GeneralOpenAIRequest); ok {
			applySystemPromptIfNeeded(c, info, req)
		}

		jsonData, err := common.Marshal(convertedRequest)
		if err != nil {
			return types.NewError(err, types.ErrorCodeJsonMarshalFailed, types.ErrOptionWithSkipRetry())
		}

		// remove disabled fields for OpenAI API
		jsonData, err = relaycommon.RemoveDisabledFields(jsonData, info.ChannelOtherSettings, info.ChannelSetting.PassThroughBodyEnabled)
		if err != nil {
			return types.NewError(err, types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
		}

		if jsonData, newAPIError = requestplugin.Outbound(c, info, jsonData); newAPIError != nil {
			return newAPIError
		}
		// apply param override
		if len(info.ParamOverride) > 0 {
			jsonData, err = relaycommon.ApplyParamOverrideWithRelayInfo(jsonData, info)
			if err != nil {
				return newAPIErrorFromParamOverride(err)
			}
		}
		if newAPIError = requestplugin.Egress(c, info, jsonData); newAPIError != nil {
			return newAPIError
		}

		if detection {
			var outbound dto.GeneralOpenAIRequest
			if len(jsonData) > constant.ModelDetectionRequestMaxBytes || common.Unmarshal(jsonData, &outbound) != nil ||
				outbound.Model != common.GetContextKeyString(c, constant.ContextKeyModelDetectionTarget) ||
				!ValidModelDetectionRequest(c, &outbound) || len(outbound.Messages) != 1 {
				return modelDetectionRejected()
			}
			message := outbound.Messages[0]
			text, ok := message.Content.(string)
			if !ok || message.Role != "user" || text != common.GetContextKeyString(c, constant.ContextKeyModelDetectionPrompt) {
				return modelDetectionRejected()
			}
		} else {
			logger.LogDebug(c, "text request body: %s", jsonData)
		}

		body, closer, err := relaycommon.NewOutboundJSONBody(jsonData)
		if err != nil {
			return types.NewError(err, types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
		}
		defer closer.Close()
		jsonData = nil
		requestBody = body
	}

	diagnostics, _ := common.GetContextKeyType[*relaycommon.ModelDetectionDiagnostics](c, constant.ContextKeyModelDetectionDiagnostics)
	var httpResp *http.Response
	resp, err := adaptor.DoRequest(c, info, requestBody)
	if err != nil {
		if diagnostics != nil {
			diagnostics.Stage = relaycommon.ModelDetectionStageRequestTransport
		}
		return types.NewOpenAIError(err, types.ErrorCodeDoRequestFailed, http.StatusInternalServerError)
	}

	statusCodeMappingStr := c.GetString("status_code_mapping")

	if resp != nil {
		httpResp = resp.(*http.Response)
		if diagnostics != nil {
			diagnostics.UpstreamStatus = httpResp.StatusCode
		}
		stream := strings.HasPrefix(httpResp.Header.Get("Content-Type"), "text/event-stream")
		if httpResp.StatusCode != http.StatusOK {
			if diagnostics != nil {
				diagnostics.Stage = relaycommon.ModelDetectionStageUpstreamStatus
			}
			newApiErr := service.RelayErrorHandler(c.Request.Context(), httpResp, false, detection)
			// reset status code 重置状态码
			service.ResetStatusCode(newApiErr, statusCodeMappingStr)
			return newApiErr
		}
		if detection && stream != common.GetContextKeyBool(c, constant.ContextKeyModelDetectionStream) {
			if diagnostics != nil {
				diagnostics.Stage = relaycommon.ModelDetectionStageReplyValidation
			}
			service.CloseResponseBodyGracefully(httpResp)
			return types.NewErrorWithStatusCode(fmt.Errorf("unexpected detection response format"), types.ErrorCodeBadResponseBody, http.StatusBadGateway)
		}
		info.IsStream = info.IsStream || stream
	}

	usage, newApiErr := adaptor.DoResponse(c, httpResp, info)
	if newApiErr != nil {
		if diagnostics != nil {
			switch newApiErr.GetErrorCode() {
			case types.ErrorCodeReadResponseBodyFailed:
				diagnostics.Stage = relaycommon.ModelDetectionStageResponseRead
			case types.ErrorCodeBadResponseBody:
				diagnostics.Stage = relaycommon.ModelDetectionStageReplyValidation
			}
		}
		// reset status code 重置状态码
		service.ResetStatusCode(newApiErr, statusCodeMappingStr)
		return newApiErr
	}

	var containAudioTokens = usage.(*dto.Usage).CompletionTokenDetails.AudioTokens > 0 || usage.(*dto.Usage).PromptTokensDetails.AudioTokens > 0
	var containsAudioRatios = ratio_setting.ContainsAudioRatio(info.OriginModelName) || ratio_setting.ContainsAudioCompletionRatio(info.OriginModelName)

	if containAudioTokens && containsAudioRatios {
		service.PostAudioConsumeQuota(c, info, usage.(*dto.Usage), nil)
	} else {
		service.PostTextConsumeQuota(c, info, usage.(*dto.Usage), nil)
	}
	return nil
}
