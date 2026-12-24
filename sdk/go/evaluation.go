package provon

var (
	evaluationStatuses  = []string{"completed", "not_evaluated", "failed", "timed_out", "aborted"}
	decisionValues      = []string{"allow", "deny", "ask"}
	decisionSources     = []string{"rule", "model", "fallback", "none"}
	guardrailModes      = []string{"off", "enforce"}
	assessmentOutcomes  = []string{"allow", "deny", "ask"}
	riskLevels          = []string{"low", "medium", "high", "critical"}
	userAuthorizations  = []string{"unknown", "low", "medium", "high"}
	failureKinds        = []string{"timeout", "unavailable", "parse", "budget", "cancelled"}
	notEvaluatedReasons = []string{"missing_transcript", "missing_user_instruction", "missing_root_instruction", "no_applicable_rule"}
)

func parseEvaluation(value any) (*GuardEvaluation, error) {
	raw, err := parseRecord(value, "response")
	if err != nil {
		return nil, err
	}
	status, err := requireEnum(raw, "status", "response", evaluationStatuses)
	if err != nil {
		return nil, err
	}
	decision, err := requireEnum(raw, "decision", "response", decisionValues)
	if err != nil {
		return nil, err
	}
	assessment, err := parseNullableAssessment(raw, "assessment", "response")
	if err != nil {
		return nil, err
	}
	rule, err := parseNullableRule(raw, "rule", "response")
	if err != nil {
		return nil, err
	}
	failure, err := parseNullableFailure(raw, "failure", "response")
	if err != nil {
		return nil, err
	}
	evaluationID, err := requireString(raw, "evaluationId", "response")
	if err != nil {
		return nil, err
	}
	cursor, err := requireNullableString(raw, "cursor", "response")
	if err != nil {
		return nil, err
	}
	mode, err := requireEnum(raw, "mode", "response", guardrailModes)
	if err != nil {
		return nil, err
	}
	callID, err := requireString(raw, "callId", "response")
	if err != nil {
		return nil, err
	}
	actionHash, err := requireString(raw, "actionHash", "response")
	if err != nil {
		return nil, err
	}
	matched, err := requireBool(raw, "matched", "response")
	if err != nil {
		return nil, err
	}
	wouldBlock, err := requireBool(raw, "wouldBlock", "response")
	if err != nil {
		return nil, err
	}
	wouldAsk, err := requireBool(raw, "wouldAsk", "response")
	if err != nil {
		return nil, err
	}
	decisionSource, err := requireEnum(raw, "decisionSource", "response", decisionSources)
	if err != nil {
		return nil, err
	}
	reason, err := requireNullableString(raw, "reason", "response")
	if err != nil {
		return nil, err
	}
	durationMS, err := requireInt64(raw, "durationMs", "response")
	if err != nil {
		return nil, err
	}

	evaluation := &GuardEvaluation{
		EvaluationID:   evaluationID,
		Status:         EvaluationStatus(status),
		Cursor:         cursor,
		Decision:       Decision(decision),
		Allowed:        status == "completed" && decision == "allow",
		Mode:           GuardrailMode(mode),
		CallID:         callID,
		ActionHash:     actionHash,
		Matched:        matched,
		WouldBlock:     wouldBlock,
		WouldAsk:       wouldAsk,
		DecisionSource: DecisionSource(decisionSource),
		Assessment:     assessment,
		Rule:           rule,
		Failure:        failure,
		DurationMS:     durationMS,
	}
	if reason != nil {
		evaluation.Reason = *reason
	}
	if rawReason, ok := raw["notEvaluatedReason"]; ok {
		parsed, err := parseEnumValue(rawReason, "response.notEvaluatedReason", notEvaluatedReasons)
		if err != nil {
			return nil, err
		}
		evaluation.NotEvaluatedReason = NotEvaluatedReason(parsed)
	}
	return evaluation, nil
}

func parseNullableAssessment(raw map[string]any, key, path string) (*Assessment, error) {
	value, err := requireField(raw, key, path)
	if err != nil {
		return nil, err
	}
	if value == nil {
		return nil, nil
	}
	record, err := parseRecord(value, path+"."+key)
	if err != nil {
		return nil, err
	}
	outcome, err := requireEnum(record, "outcome", path+"."+key, assessmentOutcomes)
	if err != nil {
		return nil, err
	}
	riskLevel, err := requireEnum(record, "riskLevel", path+"."+key, riskLevels)
	if err != nil {
		return nil, err
	}
	authorization, err := requireEnum(record, "userAuthorization", path+"."+key, userAuthorizations)
	if err != nil {
		return nil, err
	}
	pDeny, err := requireInt64(record, "pDeny", path+"."+key)
	if err != nil {
		return nil, err
	}
	rationale, err := requireString(record, "rationale", path+"."+key)
	if err != nil {
		return nil, err
	}
	return &Assessment{
		Outcome:           AssessmentOutcome(outcome),
		RiskLevel:         RiskLevel(riskLevel),
		UserAuthorization: UserAuthorization(authorization),
		PDeny:             int(pDeny),
		Rationale:         rationale,
	}, nil
}

func parseNullableRule(raw map[string]any, key, path string) (*RuleDetail, error) {
	value, err := requireField(raw, key, path)
	if err != nil {
		return nil, err
	}
	if value == nil {
		return nil, nil
	}
	rulePath := path + "." + key
	record, err := parseRecord(value, rulePath)
	if err != nil {
		return nil, err
	}
	pluginID, err := requireString(record, "pluginId", rulePath)
	if err != nil {
		return nil, err
	}
	action, err := requireString(record, "action", rulePath)
	if err != nil {
		return nil, err
	}
	direction, err := requireEnum(record, "direction", rulePath, []string{"output"})
	if err != nil {
		return nil, err
	}
	rule := &RuleDetail{
		PluginID:  pluginID,
		Action:    action,
		Direction: direction,
	}
	if value, ok, err := optionalString(record, "policyId", rulePath); err != nil {
		return nil, err
	} else if ok {
		rule.PolicyID = value
	}
	if value, ok, err := optionalString(record, "category", rulePath); err != nil {
		return nil, err
	} else if ok {
		rule.Category = value
	}
	if value, ok, err := optionalString(record, "metric", rulePath); err != nil {
		return nil, err
	} else if ok {
		rule.Metric = value
	}
	if value, err := optionalNumber(record, "value", rulePath); err != nil {
		return nil, err
	} else {
		rule.Value = value
	}
	if value, err := optionalNumber(record, "limit", rulePath); err != nil {
		return nil, err
	} else {
		rule.Limit = value
	}
	if value, ok, err := optionalString(record, "reason", rulePath); err != nil {
		return nil, err
	} else if ok {
		rule.Reason = value
	}
	if locationValue, ok := record["location"]; ok && locationValue != nil {
		locationPath := rulePath + ".location"
		locationRecord, err := parseRecord(locationValue, locationPath)
		if err != nil {
			return nil, err
		}
		location := &RuleLocation{}
		location.Path, err = requireString(locationRecord, "path", locationPath)
		if err != nil {
			return nil, err
		}
		if start, err := optionalNumber(locationRecord, "start", locationPath); err != nil {
			return nil, err
		} else if start != nil {
			value := int(*start)
			location.Start = &value
		}
		if end, err := optionalNumber(locationRecord, "end", locationPath); err != nil {
			return nil, err
		} else if end != nil {
			value := int(*end)
			location.End = &value
		}
		rule.Location = location
	}
	return rule, nil
}

func parseNullableFailure(raw map[string]any, key, path string) (*EvaluationFailure, error) {
	value, err := requireField(raw, key, path)
	if err != nil {
		return nil, err
	}
	if value == nil {
		return nil, nil
	}
	failurePath := path + "." + key
	record, err := parseRecord(value, failurePath)
	if err != nil {
		return nil, err
	}
	kind, err := requireEnum(record, "kind", failurePath, failureKinds)
	if err != nil {
		return nil, err
	}
	retryable, err := requireBool(record, "retryable", failurePath)
	if err != nil {
		return nil, err
	}
	message, err := requireString(record, "message", failurePath)
	if err != nil {
		return nil, err
	}
	return &EvaluationFailure{Kind: FailureKind(kind), Retryable: retryable, Message: message}, nil
}
