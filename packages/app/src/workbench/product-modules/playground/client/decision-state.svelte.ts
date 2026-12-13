import { apiClient } from '$lib/api/browser-client';
import { executeInstantDecision } from '$lib/api/playground';
import {
  isGatewayModelSelectionReady,
  type GatewayModelOption,
} from '$lib/gateway/provider-catalog';
import type {
  SystemOneQuestion,
  SystemOneResponse,
} from '@provon/gateway/providers/systemone/types';
import { DECISION_EXAMPLES, type DecisionExample } from './decision-examples';

export type DecisionEditorMode = 'form' | 'json';
export type DecisionQuestionKind = 'noul' | 'choice' | 'score';

export interface DecisionChoiceOptionDraft {
  id: string;
  key: string;
  description: string;
}

export interface DecisionQuestionDraft {
  localId: string;
  key: string;
  type: DecisionQuestionKind;
  instructions: string;
  choiceOptions: DecisionChoiceOptionDraft[];
  scoreLevels: string[];
  trueCriteria: string;
  falseCriteria: string;
}

export interface DecisionRunMetrics {
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface DecisionRequestBody {
  state?: unknown;
  questions: Record<string, SystemOneQuestion>;
  [key: string]: unknown;
}

export interface DecisionPlaygroundState {
  readonly modelOptions: GatewayModelOption[];
  readonly model: string;
  readonly hasReadyModel: boolean;
  readonly selectedExampleId: string | null;
  readonly editorMode: DecisionEditorMode;
  readonly editorNotice: string | null;
  readonly stateText: string;
  readonly questions: DecisionQuestionDraft[];
  readonly jsonText: string;
  readonly activeRequest: DecisionRequestBody | null;
  readonly activeError: string | null;
  readonly running: boolean;
  readonly result: SystemOneResponse | null;
  readonly resultRaw: string | null;
  readonly error: string | null;
  readonly metrics: DecisionRunMetrics | null;
  readonly canRun: boolean;

  setModel(value: string): void;
  selectExample(id: string): void;
  resetExample(): void;
  setEditorMode(mode: DecisionEditorMode): void;
  setStateText(value: string): void;
  setJsonText(value: string): void;
  addQuestion(): void;
  updateQuestion(localId: string, patch: Partial<Omit<DecisionQuestionDraft, 'localId'>>): void;
  setQuestionType(localId: string, type: DecisionQuestionKind): void;
  removeQuestion(localId: string): void;
  addChoiceOption(localId: string): void;
  updateChoiceOption(
    localId: string,
    optionId: string,
    patch: Partial<DecisionChoiceOptionDraft>,
  ): void;
  removeChoiceOption(localId: string, optionId: string): void;
  addScoreLevel(localId: string): void;
  updateScoreLevel(localId: string, index: number, value: string): void;
  removeScoreLevel(localId: string, index: number): void;
  run(): Promise<void>;
  stop(): void;
  dispose(): void;
}

let draftCounter = 0;
function nextDraftId(prefix: string): string {
  draftCounter += 1;
  return `${prefix}-${draftCounter}`;
}

export function createDecisionPlaygroundState(
  getProjectId: () => string,
  modelOptions: GatewayModelOption[],
  initialModel?: string | null,
): DecisionPlaygroundState {
  const options = [...modelOptions];
  const initialExample = DECISION_EXAMPLES[0]!;
  const requestedModel = initialModel?.trim();
  let model = $state(
    requestedModel && isGatewayModelSelectionReady(options, requestedModel)
      ? requestedModel
      : defaultModel(options),
  );
  let selectedExampleId = $state<string | null>(initialExample.id);
  let stateText = $state(formatState(initialExample.request.state));
  let questions = $state<DecisionQuestionDraft[]>(draftsForRequest(initialExample.request).drafts);
  let jsonText = $state(prettyJson(initialExample.request));
  let extraFields = $state<Record<string, unknown>>({});
  let editorMode = $state<DecisionEditorMode>('form');
  let editorNotice = $state<string | null>(null);
  let running = $state(false);
  let result = $state<SystemOneResponse | null>(null);
  let resultRaw = $state<string | null>(null);
  let error = $state<string | null>(null);
  let metrics = $state<DecisionRunMetrics | null>(null);
  let abortController: AbortController | null = null;
  let disposed = false;

  const formBuild = $derived(buildFormRequest(stateText, questions, extraFields));
  const jsonParse = $derived(parseJsonRequest(jsonText));
  const activeRequest = $derived(editorMode === 'form' ? formBuild.request : jsonParse.request);
  const activeError = $derived(editorMode === 'form' ? formBuild.error : jsonParse.error);
  const hasReadyModel = $derived(
    options.some((option) => isGatewayModelSelectionReady(options, option.value)),
  );
  const canRun = $derived(
    !running &&
      !disposed &&
      Boolean(model) &&
      isGatewayModelSelectionReady(options, model) &&
      !activeError &&
      activeRequest !== null,
  );

  function clearOutcome(): void {
    result = null;
    resultRaw = null;
    error = null;
    metrics = null;
  }

  function applyRequest(request: DecisionExample['request'] | DecisionRequestBody): void {
    stateText = formatState(request.state);
    jsonText = prettyJson(request);
    extraFields = extraRequestFields(request);
    const converted = draftsForRequest(request);
    if (converted.error) {
      editorMode = 'json';
      editorNotice = converted.error;
      questions = [];
    } else {
      questions = converted.drafts;
      editorMode = 'form';
      editorNotice = null;
    }
    clearOutcome();
  }

  function selectExample(id: string): void {
    const example = DECISION_EXAMPLES.find((candidate) => candidate.id === id);
    if (!example) return;
    selectedExampleId = example.id;
    applyRequest(example.request);
  }

  function resetExample(): void {
    const example =
      DECISION_EXAMPLES.find((candidate) => candidate.id === selectedExampleId) ??
      DECISION_EXAMPLES[0]!;
    selectExample(example.id);
  }

  function setEditorMode(mode: DecisionEditorMode): void {
    if (mode === editorMode) return;
    if (mode === 'json') {
      jsonText = prettyJson(
        formBuild.request ?? bestEffortFormRequest(stateText, questions, extraFields),
      );
      editorMode = 'json';
      return;
    }
    const parsed = parseJsonRequest(jsonText);
    if (parsed.error || !parsed.request) {
      editorNotice = parsed.error ?? 'Request body is not valid JSON.';
      return;
    }
    const converted = draftsForRequest(parsed.request);
    if (converted.error) {
      editorNotice = converted.error;
      return;
    }
    stateText = formatState(parsed.request.state);
    extraFields = extraRequestFields(parsed.request);
    questions = converted.drafts;
    editorMode = 'form';
    editorNotice = null;
  }

  function updateQuestion(
    localId: string,
    patch: Partial<Omit<DecisionQuestionDraft, 'localId'>>,
  ): void {
    questions = questions.map((question) =>
      question.localId === localId ? { ...question, ...patch } : question,
    );
  }

  async function run(): Promise<void> {
    if (running || !activeRequest) return;
    if (!model || !isGatewayModelSelectionReady(options, model)) {
      error = 'Choose a decision model before running.';
      return;
    }
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    running = true;
    error = null;
    result = null;
    resultRaw = null;
    metrics = null;
    const startedAt = performance.now();
    try {
      const { decision, raw } = await executeInstantDecision(
        apiClient.withProject(getProjectId()),
        {
          model,
          request: activeRequest,
          signal: controller.signal,
        },
      );
      if (disposed) return;
      result = decision;
      resultRaw = raw;
      metrics = {
        durationMs: performance.now() - startedAt,
        inputTokens: decision.usage?.input_tokens ?? null,
        outputTokens: decision.usage?.output_tokens ?? null,
      };
    } catch (cause) {
      if (disposed || (cause instanceof DOMException && cause.name === 'AbortError')) return;
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (!disposed) running = false;
    }
  }

  return {
    get modelOptions() {
      return options;
    },
    get model() {
      return model;
    },
    setModel(value: string) {
      if (value === model) return;
      model = value;
      clearOutcome();
    },
    get hasReadyModel() {
      return hasReadyModel;
    },
    get selectedExampleId() {
      return selectedExampleId;
    },
    get editorMode() {
      return editorMode;
    },
    get editorNotice() {
      return editorNotice;
    },
    get stateText() {
      return stateText;
    },
    get questions() {
      return questions;
    },
    get jsonText() {
      return jsonText;
    },
    get activeRequest() {
      return activeRequest;
    },
    get activeError() {
      return activeError;
    },
    get running() {
      return running;
    },
    get result() {
      return result;
    },
    get resultRaw() {
      return resultRaw;
    },
    get error() {
      return error;
    },
    get metrics() {
      return metrics;
    },
    get canRun() {
      return canRun;
    },
    selectExample,
    resetExample,
    setEditorMode,
    setStateText(value: string) {
      stateText = value;
    },
    setJsonText(value: string) {
      jsonText = value;
      editorNotice = parseJsonRequest(value).error;
    },
    addQuestion() {
      questions = [
        ...questions,
        {
          localId: nextDraftId('question'),
          key: nextQuestionKey(questions),
          type: 'noul',
          instructions: '',
          choiceOptions: [],
          scoreLevels: [],
          trueCriteria: '',
          falseCriteria: '',
        },
      ];
    },
    updateQuestion,
    setQuestionType(localId: string, type: DecisionQuestionKind) {
      const question = questions.find((candidate) => candidate.localId === localId);
      if (!question) return;
      if (type === 'choice' && question.choiceOptions.length < 2) {
        updateQuestion(localId, {
          type,
          choiceOptions: [
            { id: nextDraftId('option'), key: 'option_1', description: '' },
            { id: nextDraftId('option'), key: 'option_2', description: '' },
          ],
        });
        return;
      }
      if (type === 'score' && question.scoreLevels.length < 2) {
        updateQuestion(localId, { type, scoreLevels: ['Low', 'Medium', 'High'] });
        return;
      }
      updateQuestion(localId, { type });
    },
    removeQuestion(localId: string) {
      questions = questions.filter((question) => question.localId !== localId);
    },
    addChoiceOption(localId: string) {
      updateQuestion(localId, {
        choiceOptions: [
          ...(questions.find((question) => question.localId === localId)?.choiceOptions ?? []),
          { id: nextDraftId('option'), key: '', description: '' },
        ],
      });
    },
    updateChoiceOption(
      localId: string,
      optionId: string,
      patch: Partial<DecisionChoiceOptionDraft>,
    ) {
      const question = questions.find((candidate) => candidate.localId === localId);
      if (!question) return;
      updateQuestion(localId, {
        choiceOptions: question.choiceOptions.map((option) =>
          option.id === optionId ? { ...option, ...patch } : option,
        ),
      });
    },
    removeChoiceOption(localId: string, optionId: string) {
      const question = questions.find((candidate) => candidate.localId === localId);
      if (!question) return;
      updateQuestion(localId, {
        choiceOptions: question.choiceOptions.filter((option) => option.id !== optionId),
      });
    },
    addScoreLevel(localId: string) {
      const question = questions.find((candidate) => candidate.localId === localId);
      if (!question) return;
      updateQuestion(localId, { scoreLevels: [...question.scoreLevels, ''] });
    },
    updateScoreLevel(localId: string, index: number, value: string) {
      const question = questions.find((candidate) => candidate.localId === localId);
      if (!question) return;
      updateQuestion(localId, {
        scoreLevels: question.scoreLevels.map((level, current) =>
          current === index ? value : level,
        ),
      });
    },
    removeScoreLevel(localId: string, index: number) {
      const question = questions.find((candidate) => candidate.localId === localId);
      if (!question) return;
      updateQuestion(localId, {
        scoreLevels: question.scoreLevels.filter((_, current) => current !== index),
      });
    },
    run,
    stop() {
      abortController?.abort();
    },
    dispose() {
      disposed = true;
      abortController?.abort();
    },
  };
}

function defaultModel(options: readonly GatewayModelOption[]): string {
  return options.find((option) => isGatewayModelSelectionReady(options, option.value))?.value ?? '';
}

function nextQuestionKey(questions: readonly DecisionQuestionDraft[]): string {
  const keys = new Set(questions.map((question) => question.key));
  let index = questions.length + 1;
  while (keys.has(`question_${index}`)) index += 1;
  return `question_${index}`;
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function formatState(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  return prettyJson(value);
}

function parseStateText(text: string): { value: unknown; error: string | null } {
  const trimmed = text.trim();
  if (!trimmed) return { value: undefined, error: null };
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { value: JSON.parse(trimmed) as unknown, error: null };
    } catch {
      return { value: undefined, error: 'State looks like JSON but is not valid.' };
    }
  }
  return { value: text, error: null };
}

function parseJsonRequest(text: string): {
  request: DecisionRequestBody | null;
  error: string | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { request: null, error: 'Request body is not valid JSON.' };
  }
  if (!isRecord(parsed)) return { request: null, error: 'Request body must be a JSON object.' };
  if (!isRecord(parsed.questions)) {
    return { request: null, error: 'Request body needs a "questions" object.' };
  }
  if (Object.keys(parsed.questions).length === 0) {
    return { request: null, error: 'Add at least one question.' };
  }
  return { request: parsed as DecisionRequestBody, error: null };
}

function buildFormRequest(
  stateTextValue: string,
  drafts: readonly DecisionQuestionDraft[],
  extraFields: Record<string, unknown>,
): { request: DecisionRequestBody | null; error: string | null } {
  const state = parseStateText(stateTextValue);
  if (state.error) return { request: null, error: state.error };
  if (drafts.length === 0) return { request: null, error: 'Add at least one question.' };

  const questions: Record<string, SystemOneQuestion> = {};
  const keys = new Set<string>();
  for (const draft of drafts) {
    const key = draft.key.trim();
    if (!key) return { request: null, error: 'Every question needs a key.' };
    if (keys.has(key)) return { request: null, error: `Question key "${key}" is used twice.` };
    keys.add(key);
    const instructions = draft.instructions.trim();
    if (!instructions) {
      return { request: null, error: `Question "${key}" needs instructions.` };
    }
    if (draft.type === 'choice') {
      const options: Record<string, string> = {};
      for (const option of draft.choiceOptions) {
        const optionKey = option.key.trim();
        if (!optionKey) continue;
        if (options[optionKey] !== undefined) {
          return { request: null, error: `Choice "${key}" repeats option "${optionKey}".` };
        }
        options[optionKey] = option.description.trim();
      }
      if (Object.keys(options).length < 2) {
        return { request: null, error: `Choice "${key}" needs at least two options.` };
      }
      questions[key] = { type: 'choice', instructions, criteria: options };
      continue;
    }
    if (draft.type === 'score') {
      const levels = draft.scoreLevels.map((level) => level.trim()).filter(Boolean);
      if (levels.length < 2) {
        return { request: null, error: `Score "${key}" needs at least two levels.` };
      }
      questions[key] = { type: 'score', instructions, criteria: levels };
      continue;
    }
    const trueCriteria = draft.trueCriteria.trim();
    const falseCriteria = draft.falseCriteria.trim();
    questions[key] = {
      type: 'noul',
      instructions,
      ...(trueCriteria && falseCriteria
        ? { criteria: { true: trueCriteria, false: falseCriteria } }
        : {}),
    };
  }
  return {
    request: {
      ...extraFields,
      ...(state.value === undefined ? {} : { state: state.value }),
      questions,
    },
    error: null,
  };
}

function bestEffortFormRequest(
  stateTextValue: string,
  drafts: readonly DecisionQuestionDraft[],
  extraFields: Record<string, unknown>,
): DecisionRequestBody {
  const state = parseStateText(stateTextValue);
  const questions: Record<string, SystemOneQuestion> = {};
  for (const draft of drafts) {
    const key = draft.key.trim() || draft.localId;
    if (draft.type === 'choice') {
      questions[key] = {
        type: 'choice',
        instructions: draft.instructions,
        criteria: Object.fromEntries(
          draft.choiceOptions
            .filter((option) => option.key.trim())
            .map((option) => [option.key.trim(), option.description]),
        ),
      };
    } else if (draft.type === 'score') {
      questions[key] = {
        type: 'score',
        instructions: draft.instructions,
        criteria: draft.scoreLevels.map((level) => level.trim()).filter(Boolean),
      };
    } else {
      questions[key] = {
        type: 'noul',
        instructions: draft.instructions,
        ...(draft.trueCriteria.trim() && draft.falseCriteria.trim()
          ? {
              criteria: {
                true: draft.trueCriteria.trim(),
                false: draft.falseCriteria.trim(),
              },
            }
          : {}),
      };
    }
  }
  return {
    ...extraFields,
    ...(state.value === undefined ? {} : { state: state.value }),
    questions,
  };
}

function extraRequestFields(request: DecisionRequestBody): Record<string, unknown> {
  const {
    state: _state,
    questions: _questions,
    model: _model,
    ...rest
  } = request as DecisionRequestBody & { model?: unknown };
  void _state;
  void _questions;
  void _model;
  return rest;
}

function draftsForRequest(request: { questions: Record<string, SystemOneQuestion> }): {
  drafts: DecisionQuestionDraft[];
  error: string | null;
} {
  const drafts: DecisionQuestionDraft[] = [];
  for (const [key, question] of Object.entries(request.questions)) {
    if (!isRecord(question)) {
      return { drafts: [], error: `Question "${key}" is not an object.` };
    }
    const type = question.type;
    if (type !== 'noul' && type !== 'choice' && type !== 'score') {
      return {
        drafts: [],
        error: `Question "${key}" uses type "${String(type)}". Edit it in JSON.`,
      };
    }
    const instructions =
      typeof question.instructions === 'string'
        ? question.instructions
        : prettyJson(question.instructions);
    if (typeof question.instructions !== 'string') {
      return {
        drafts: [],
        error: `Question "${key}" has structured instructions. Edit it in JSON.`,
      };
    }
    const base: DecisionQuestionDraft = {
      localId: `question:${key}`,
      key,
      type,
      instructions,
      choiceOptions: [],
      scoreLevels: [],
      trueCriteria: '',
      falseCriteria: '',
    };
    if (type === 'choice') {
      if (!isRecord(question.criteria)) {
        return {
          drafts: [],
          error: `Choice "${key}" needs an options object. Edit it in JSON.`,
        };
      }
      const entries = Object.entries(question.criteria);
      if (
        entries.some(([, description]) => description !== null && typeof description !== 'string')
      ) {
        return {
          drafts: [],
          error: `Choice "${key}" has a non-text option. Edit it in JSON.`,
        };
      }
      base.choiceOptions = entries.map(([optionKey, description]) => ({
        id: `option:${key}:${optionKey}`,
        key: optionKey,
        description: typeof description === 'string' ? description : '',
      }));
    } else if (type === 'score') {
      if (
        !Array.isArray(question.criteria) ||
        !question.criteria.every((level) => typeof level === 'string')
      ) {
        return {
          drafts: [],
          error: `Score "${key}" needs a text level list. Edit it in JSON.`,
        };
      }
      base.scoreLevels = [...question.criteria];
    } else if (isRecord(question.criteria)) {
      base.trueCriteria = typeof question.criteria.true === 'string' ? question.criteria.true : '';
      base.falseCriteria =
        typeof question.criteria.false === 'string' ? question.criteria.false : '';
    }
    drafts.push(base);
  }
  for (const draft of drafts) {
    if (draft.type === 'choice' && draft.choiceOptions.length < 2) {
      return {
        drafts: [],
        error: `Choice "${draft.key}" has fewer than two options. Edit it in JSON.`,
      };
    }
    if (draft.type === 'score' && draft.scoreLevels.length < 2) {
      return {
        drafts: [],
        error: `Score "${draft.key}" has fewer than two levels. Edit it in JSON.`,
      };
    }
  }
  return { drafts, error: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
