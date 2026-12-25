package relay

import (
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/relay/channel"
	openaichannel "github.com/QuantumNous/new-api/relay/channel/openai"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relay/requestplugin"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
)

func applySystemPromptIfNeeded(c *gin.Context, info *relaycommon.RelayInfo, request *dto.GeneralOpenAIRequest) {
	if info == nil || request == nil {
		return
	}
	if info.ChannelSetting.SystemPrompt == "" {
		return
	}

	systemRole := request.GetSystemRoleName()

	// A Kimi K3 dynamic tool loading message ({"role":"system","tools":[...]})
	// declares tools rather than a system prompt and must never receive content.
	containSystemPrompt := false
	for _, message := range request.Messages {
		if message.Role == systemRole && len(message.Tools) == 0 {
			containSystemPrompt = true
			break
		}
	}
	if !containSystemPrompt {
		systemMessage := dto.Message{
			Role:    systemRole,
			Content: info.ChannelSetting.SystemPrompt,
		}
		request.Messages = append([]dto.Message{systemMessage}, request.Messages...)
		return
	}

	if !info.ChannelSetting.SystemPromptOverride {
		return
	}

	common.SetContextKey(c, constant.ContextKeySystemPromptOverride, true)
	for i, message := range request.Messages {
		if message.Role != systemRole || len(message.Tools) > 0 {
			continue
		}
		if message.IsStringContent() {
			request.Messages[i].SetStringContent(info.ChannelSetting.SystemPrompt + "\n" + message.StringContent())
			return
		}
		contents := message.ParseContent()
		contents = append([]dto.MediaContent{
			{
				Type: dto.ContentTypeText,
				Text: info.ChannelSetting.SystemPrompt,
			},
		}, contents...)
		request.Messages[i].Content = contents
		return
	}
}

func textRequestViaResponses(c *gin.Context, info *relaycommon.RelayInfo, adaptor channel.Adaptor, request any) (*dto.Usage, *types.NewAPIError) {
	// A chat request takes the outbound plugins and the param override in
	// chat form, before the conversion.
	outboundApplied := false
	if chatRequest, ok := request.(*dto.GeneralOpenAIRequest); ok {
		chatJSON, err := common.Marshal(chatRequest)
		if err != nil {
			return nil, types.NewError(err, types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
		}

		chatJSON, err = relaycommon.RemoveDisabledFields(chatJSON, info.ChannelOtherSettings, info.ChannelSetting.PassThroughBodyEnabled)
		if err != nil {
			return nil, types.NewError(err, types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
		}

		chatJSON, apiErr := requestplugin.Outbound(c, info, chatJSON)
		if apiErr != nil {
			return nil, apiErr
		}
		if len(info.ParamOverride) > 0 {
			chatJSON, err = relaycommon.ApplyParamOverrideWithRelayInfo(chatJSON, info)
			if err != nil {
				return nil, newAPIErrorFromParamOverride(err)
			}
		}
		outboundApplied = true

		var overriddenChatReq dto.GeneralOpenAIRequest
		if err := common.Unmarshal(chatJSON, &overriddenChatReq); err != nil {
			return nil, types.NewError(err, types.ErrorCodeChannelParamOverrideInvalid, types.ErrOptionWithSkipRetry())
		}
		if common.GetContextKeyBool(c, constant.ContextKeyModelDetectionSample) && !validModelDetectionChatSample(c, &overriddenChatReq) {
			return nil, modelDetectionRejected()
		}
		request = &overriddenChatReq
	}

	result, err := service.ConvertRequest(c, info, types.RelayFormatOpenAIResponses, request)
	if err != nil {
		return nil, types.NewErrorWithStatusCode(err, types.ErrorCodeInvalidRequest, http.StatusBadRequest, types.ErrOptionWithSkipRetry())
	}
	responsesReq, ok := result.Value.(*dto.OpenAIResponsesRequest)
	if !ok {
		return nil, types.NewError(fmt.Errorf("expected OpenAI responses request, got %T", result.Value), types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
	}
	if common.GetContextKeyBool(c, constant.ContextKeyModelDetectionSample) &&
		(responsesReq.Model != common.GetContextKeyString(c, constant.ContextKeyModelDetectionTarget) ||
			responsesReq.Stream == nil || !*responsesReq.Stream ||
			responsesReq.MaxOutputTokens == nil || *responsesReq.MaxOutputTokens == 0 ||
			*responsesReq.MaxOutputTokens > ModelDetectionTokenBudget(true)) {
		return nil, modelDetectionRejected()
	}
	return relayResponsesRequest(c, info, adaptor, responsesReq, outboundApplied)
}

func relayResponsesRequest(c *gin.Context, info *relaycommon.RelayInfo, adaptor channel.Adaptor, responsesReq *dto.OpenAIResponsesRequest, outboundApplied bool) (*dto.Usage, *types.NewAPIError) {
	diagnostics, _ := common.GetContextKeyType[*relaycommon.ModelDetectionDiagnostics](c, constant.ContextKeyModelDetectionDiagnostics)
	detection := common.GetContextKeyBool(c, constant.ContextKeyModelDetectionSample)
	savedRelayMode := info.RelayMode
	savedRequestURLPath := info.RequestURLPath
	defer func() {
		info.RelayMode = savedRelayMode
		info.RequestURLPath = savedRequestURLPath
	}()

	info.RelayMode = relayconstant.RelayModeResponses
	info.RequestURLPath = "/v1/responses"

	convertedRequest, err := adaptor.ConvertOpenAIResponsesRequest(c, info, *responsesReq)
	if err != nil {
		return nil, newConvertRequestFailedError(c, info, err)
	}
	relaycommon.AppendRequestConversionFromRequest(info, convertedRequest)

	jsonData, err := common.Marshal(convertedRequest)
	if err != nil {
		return nil, types.NewError(err, types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
	}

	jsonData, err = relaycommon.RemoveDisabledFields(jsonData, info.ChannelOtherSettings, info.ChannelSetting.PassThroughBodyEnabled)
	if err != nil {
		return nil, types.NewError(err, types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
	}
	if !outboundApplied {
		var apiErr *types.NewAPIError
		if jsonData, apiErr = requestplugin.Outbound(c, info, jsonData); apiErr != nil {
			return nil, apiErr
		}
		if len(info.ParamOverride) > 0 {
			jsonData, err = relaycommon.ApplyParamOverrideWithRelayInfo(jsonData, info)
			if err != nil {
				return nil, newAPIErrorFromParamOverride(err)
			}
		}
	}
	if detection {
		var outgoing struct {
			Model        string                           `json:"model"`
			Input        []struct{ Role, Content string } `json:"input"`
			Stream       bool                             `json:"stream"`
			N            *int                             `json:"n"`
			MaxTokens    uint                             `json:"max_output_tokens"`
			Tools        []common.RawMessage              `json:"tools"`
			Instructions string                           `json:"instructions"`
		}
		if diagnostics == nil || len(jsonData) > constant.ModelDetectionRequestMaxBytes || common.Unmarshal(jsonData, &outgoing) != nil ||
			outgoing.Model != common.GetContextKeyString(c, constant.ContextKeyModelDetectionTarget) || !outgoing.Stream || outgoing.MaxTokens == 0 || outgoing.MaxTokens > diagnostics.TokenBudget ||
			outgoing.N != nil && *outgoing.N != 1 || len(outgoing.Tools) > 0 || outgoing.Instructions != "" || len(outgoing.Input) != 1 || outgoing.Input[0].Role != "user" || outgoing.Input[0].Content != common.GetContextKeyString(c, constant.ContextKeyModelDetectionPrompt) {
			return nil, modelDetectionRejected()
		}
	}
	if apiErr := requestplugin.Egress(c, info, jsonData); apiErr != nil {
		return nil, apiErr
	}

	body, closer, err := relaycommon.NewOutboundJSONBody(jsonData)
	if err != nil {
		return nil, types.NewError(err, types.ErrorCodeConvertRequestFailed, types.ErrOptionWithSkipRetry())
	}
	defer closer.Close()
	jsonData = nil
	var requestBody io.Reader = body

	var httpResp *http.Response
	resp, err := adaptor.DoRequest(c, info, requestBody)
	if err != nil {
		if diagnostics != nil {
			diagnostics.Stage = relaycommon.ModelDetectionStageRequestTransport
		}
		return nil, types.NewOpenAIError(err, types.ErrorCodeDoRequestFailed, http.StatusInternalServerError)
	}
	if resp == nil {
		if diagnostics != nil {
			diagnostics.Stage = relaycommon.ModelDetectionStageRequestTransport
		}
		return nil, types.NewOpenAIError(nil, types.ErrorCodeBadResponse, http.StatusInternalServerError)
	}

	statusCodeMappingStr := c.GetString("status_code_mapping")

	httpResp = resp.(*http.Response)
	if diagnostics != nil {
		diagnostics.UpstreamStatus = httpResp.StatusCode
	}
	clientStream := info.IsStream
	upstreamStream := isResponsesEventStreamContentType(httpResp.Header.Get("Content-Type"))
	info.IsStream = clientStream || upstreamStream
	if httpResp.StatusCode != http.StatusOK {
		if diagnostics != nil {
			diagnostics.Stage = relaycommon.ModelDetectionStageUpstreamStatus
		}
		newApiErr := service.RelayErrorHandler(c.Request.Context(), httpResp, false, detection)
		service.ResetStatusCode(newApiErr, statusCodeMappingStr)
		return nil, newApiErr
	}
	if detection && upstreamStream != common.GetContextKeyBool(c, constant.ContextKeyModelDetectionStream) {
		if diagnostics != nil {
			diagnostics.Stage = relaycommon.ModelDetectionStageReplyValidation
		}
		service.CloseResponseBodyGracefully(httpResp)
		return nil, types.NewErrorWithStatusCode(fmt.Errorf("unexpected detection response format"), types.ErrorCodeBadResponseBody, http.StatusBadGateway)
	}

	if upstreamStream && clientStream {
		usage, newApiErr := openaichannel.OaiResponsesToChatStreamHandler(c, info, httpResp)
		if newApiErr != nil {
			recordModelDetectionResponseError(diagnostics, newApiErr)
			service.ResetStatusCode(newApiErr, statusCodeMappingStr)
			return nil, newApiErr
		}
		return usage, nil
	}
	if upstreamStream {
		info.IsStream = false
		usage, newApiErr := openaichannel.OaiResponsesToChatBufferedStreamHandler(c, info, httpResp)
		if newApiErr != nil {
			recordModelDetectionResponseError(diagnostics, newApiErr)
			service.ResetStatusCode(newApiErr, statusCodeMappingStr)
			return nil, newApiErr
		}
		return usage, nil
	}

	usage, newApiErr := openaichannel.OaiResponsesToChatHandler(c, info, httpResp)
	if newApiErr != nil {
		recordModelDetectionResponseError(diagnostics, newApiErr)
		service.ResetStatusCode(newApiErr, statusCodeMappingStr)
		return nil, newApiErr
	}
	return usage, nil
}

func recordModelDetectionResponseError(diagnostics *relaycommon.ModelDetectionDiagnostics, newApiErr *types.NewAPIError) {
	if diagnostics == nil || newApiErr == nil {
		return
	}
	switch newApiErr.GetErrorCode() {
	case types.ErrorCodeReadResponseBodyFailed:
		diagnostics.Stage = relaycommon.ModelDetectionStageResponseRead
	case types.ErrorCodeBadResponseBody:
		diagnostics.Stage = relaycommon.ModelDetectionStageReplyValidation
	}
}

func isResponsesEventStreamContentType(contentType string) bool {
	return strings.Contains(strings.ToLower(contentType), "text/event-stream")
}
