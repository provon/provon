<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { invalidate, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import ArrowRightLeft from '@lucide/svelte/icons/arrow-right-left';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleStop from '@lucide/svelte/icons/circle-stop';
  import CornerUpLeft from '@lucide/svelte/icons/corner-up-left';
  import MessageCirclePlus from '@lucide/svelte/icons/message-circle-plus';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import PanelRight from '@lucide/svelte/icons/panel-right';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import type { ProjectMember } from '@provon/api/workbench/api-types';
  import type { InboxEntry } from '@provon/inbox/inbox';
  import {
    primaryTaskSourceFolder,
    taskSourceFolderLabel,
    type TaskRunnerView,
    type TaskRunSelection,
    type AgentTaskView,
    type AgentTaskRun,
    type AgentTaskMessage,
    type AgentTaskAttachment,
    type AgentTaskComment,
    type AgentTaskQuestion,
  } from '@provon/tasks/tasks';
  import type { Question as ProjectQuestion } from '@provon/questions/questions';
  import {
    answerProjectQuestion,
    listProjectQuestions,
  } from '$lib/api/questions';
  import { getInboxEntry, setInboxItemRead } from '$lib/api/inbox';
  import {
    acceptAgentTask,
    addAgentTaskComment,
    agentTaskEventsUrl,
    answerAgentTaskQuestion,
    cancelAgentTask,
    continueAgentTask,
    getAgentTask,
    getAgentTaskThread,
    loadAgentTaskTimeline,
    listAgentTaskRuns,
    listTaskRunners,
    queueAgentTaskFollowUp,
    removeAgentTaskQueuedFollowUp,
    requestAgentTaskChanges,
    runAgentTaskQueuedFollowUp,
    updateAgentTaskQueuedFollowUp,
  } from '$lib/api/tasks';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Textarea } from '$lib/components/ui/textarea';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';
  import { cn, identityTileClass } from '$lib/utils';
  import AgentIcon from './AgentIcon.svelte';
  import TaskAttachmentGallery from './TaskAttachmentGallery.svelte';
  import TaskChangesCard from './TaskChangesCard.svelte';
  import TaskColumnResizeHandle from './TaskColumnResizeHandle.svelte';
  import TaskCommentComposer from './TaskCommentComposer.svelte';
  import TaskCopyButton from './TaskCopyButton.svelte';
  import TaskPromptComposer from './TaskPromptComposer.svelte';
  import TaskRunPicker from './TaskRunPicker.svelte';
  import TaskMarkdown from './TaskMarkdown.svelte';
  import TaskMentionText from './TaskMentionText.svelte';
  import TaskQueuedFollowUps from './TaskQueuedFollowUps.svelte';
  import TaskReasoningRow from './TaskReasoningRow.svelte';
  import TaskRunTracePanel from './TaskRunTracePanel.svelte';
  import TaskRunningStatus from './TaskRunningStatus.svelte';
  import TaskStatusBadge from './TaskStatusBadge.svelte';
  import TaskTodoDock from './TaskTodoDock.svelte';
  import TaskToolRow from './TaskToolRow.svelte';
  import TaskTurnActions from './TaskTurnActions.svelte';
  import TaskUserMessage from './TaskUserMessage.svelte';
  import {
    TASK_DETAIL_DEFAULT_WIDTH,
    TASK_DETAIL_MIN_WIDTH,
    loadTaskDetailWidth,
    saveTaskDetailWidth,
    taskDetailMaxWidthFor,
  } from './task-column-widths';
  import { assignRunInputs, taskThreadAuthor } from './task-thread';
  import { buildTaskTimeline, visibleTranscriptItems } from './task-transcript';
  import {
    AGENT_TASK_RUN_STATUS_LABELS,
    agentTaskFailureLabel,
    agentTaskModelLabel,
    formatMessageClock,
    formatRunDuration,
    formatTaskTimestamp,
    isAgentTaskCanceling,
    isClosedAgentTaskStage,
    isTerminalAgentTaskRunStatus,
    promptExcerpt,
  } from './task-view';

  type TaskDetailView = 'chat' | 'trajectory' | 'tree';
  type ComposerMode = 'answer' | 'continue' | 'changes' | 'queue' | 'reopen';

  const TASK_DETAIL_VIEWS: readonly { id: TaskDetailView; label: string }[] = [
    { id: 'chat', label: 'Chat' },
    { id: 'trajectory', label: 'Trajectory' },
    { id: 'tree', label: 'Tree' },
  ];

  function parseTaskDetailView(value: string | null): TaskDetailView {
    return value === 'trajectory' || value === 'tree' ? value : 'chat';
  }

  let {
    projectId,
    initialTask,
    initialMessages = [],
    initialComments = [],
    initialQuestions = [],
    initialRuns = [],
    runners = [],
    members = [],
    initialInboxEntry = null,
  }: {
    projectId: string;
    initialTask: AgentTaskView;
    initialMessages?: AgentTaskMessage[];
    initialComments?: AgentTaskComment[];
    initialQuestions?: AgentTaskQuestion[];
    initialRuns?: AgentTaskRun[];
    runners?: TaskRunnerView[];
    members?: ProjectMember[];
    initialInboxEntry?: InboxEntry | null;
  } = $props();

  let task = $state<AgentTaskView>(untrack(() => initialTask));
  let runs = $state<AgentTaskRun[]>(
    untrack(() =>
      initialRuns.length > 0
        ? initialRuns
        : initialTask.latest_run
          ? [initialTask.latest_run]
          : [],
    ),
  );
  let messages = $state<AgentTaskMessage[]>(untrack(() => initialMessages));
  let comments = $state<AgentTaskComment[]>(untrack(() => initialComments));
  let questions = $state<AgentTaskQuestion[]>(untrack(() => initialQuestions));
  let error = $state<string | null>(null);
  let expandedRunIds = $state<Record<string, boolean>>({});
  let canceling = $state(false);
  let accepting = $state(false);
  let rejecting = $state(false);
  let answering = $state(false);
  let questionBasis = $state<Record<string, ProjectQuestion | null>>({});
  let basisOpen = $state<Record<string, boolean>>({});
  let overridingQuestionId = $state<string | null>(null);
  let overrideDraft = $state('');
  let overrideBusy = $state(false);
  let continuing = $state(false);
  let queueing = $state(false);
  let followUpDraft = $state('');
  let nextRunSelection = $state<TaskRunSelection>();
  let composerFocusNonce = $state(0);
  let commentOpen = $state(false);
  let replyTarget = $state<{ id: string; label: string } | null>(null);
  let composerNonce = $state(0);
  let inboxEntry = $state<InboxEntry | null>(untrack(() => initialInboxEntry ?? null));
  let activeView = $state<TaskDetailView>(
    untrack(() => parseTaskDetailView(page.url.searchParams.get('view'))),
  );
  let sidePanelPreference = $state<boolean | null>(null);
  let detailContainerWidth = $state(0);
  let sidePanelWidth = $state(TASK_DETAIL_DEFAULT_WIDTH);
  const sidePanelMaxWidth = $derived(taskDetailMaxWidthFor(detailContainerWidth));
  const renderedSidePanelWidth = $derived(Math.min(sidePanelWidth, sidePanelMaxWidth));

  onMount(() => {
    sidePanelWidth = loadTaskDetailWidth();
  });

  let refreshedRunners = $state<TaskRunnerView[] | null>(null);
  const currentRunners = $derived(refreshedRunners ?? runners);
  const taskId = $derived(task.id);
  const latestRun = $derived(task.latest_run);
  const activeRun = $derived(
    latestRun !== null && !isTerminalAgentTaskRunStatus(latestRun.status),
  );
  const sourceFolders = $derived(task.source_folders);
  const primarySourceFolder = $derived(primaryTaskSourceFolder(sourceFolders));
  const sourceFolderTitle = $derived(sourceFolders.map((folder) => folder.path).join('\n'));
  const attention = $derived(task.attention);
  const latestRunner = $derived(
    currentRunners.find((candidate) => candidate.id === latestRun?.runner_id) ?? null,
  );
  const agentId = $derived(latestRun?.agent ?? '');
  const agentLabel = $derived(agentId ? desktopAgentDefinition(agentId).label : 'Task');
  const modelLabel = $derived(agentTaskModelLabel(latestRun, latestRunner));
  const replyRunners = $derived(
    latestRunner
      ? currentRunners.filter((runner) => runner.device_id === latestRunner.device_id)
      : [],
  );
  const replySelection = $derived(
    nextRunSelection ??
      (latestRun
        ? {
            runner_id: latestRun.runner_id,
            model: latestRun.model,
            reasoning_effort: latestRun.reasoning_effort,
          }
        : undefined),
  );
  async function refreshReplyRunners(): Promise<void> {
    const result = await listTaskRunners(apiClient.withProject(projectId)).catch(() => null);
    if (result) refreshedRunners = result.runners;
  }
  const timeline = $derived(buildTaskTimeline(runs, messages));
  const runInputs = $derived(
    assignRunInputs(
      timeline.map((track) => track.run),
      comments,
    ),
  );
  const latestTranscript = $derived(timeline.at(-1)?.transcript ?? null);
  const baseCommit = $derived(
    latestTranscript?.baseCommit ??
      (typeof latestRun?.result?.['base_commit'] === 'string'
        ? latestRun.result['base_commit']
        : null),
  );
  const selectedAgentSessionId = $derived(
    latestRun ? (latestRun.agent_session_id ?? latestTranscript?.agentSessionId ?? null) : null,
  );
  const closed = $derived(isClosedAgentTaskStage(task.stage));
  const canCancel = $derived(!closed);
  const followUpBusy = $derived(answering || continuing || rejecting || queueing);
  const composerMode = $derived.by((): ComposerMode => {
    if (task.open_question) return 'answer';
    if (task.stage === 'needs_input') return 'continue';
    if (task.stage === 'review') return 'changes';
    if (task.stage === 'accepted' || task.stage === 'canceled') return 'reopen';
    return 'queue';
  });
  const composerAllowEmpty = $derived(
    composerMode === 'continue' || composerMode === 'reopen',
  );
  const composerPlaceholder = $derived.by(() => {
    switch (composerMode) {
      case 'answer':
        return 'Answer the question so the task can continue…';
      case 'continue':
        return 'Add an optional note, or continue the task…';
      case 'changes':
        return 'Describe what should change…';
      case 'queue':
        return 'Add a follow-up — it runs after the current run finishes…';
      case 'reopen':
        return 'Add an optional follow-up, or continue the task…';
    }
  });
  const composerActionLabel = $derived.by(() => {
    switch (composerMode) {
      case 'answer':
        return 'Answer and continue';
      case 'continue':
      case 'reopen':
        return 'Continue task';
      case 'changes':
        return 'Request changes';
      case 'queue':
        return 'Queue follow-up';
    }
  });
  const streamActive = $derived(!closed);
  const queueCanRunNow = $derived(
    !activeRun &&
      (task.stage === 'review' || task.stage === 'needs_input') &&
      !task.open_question,
  );

  let lastMarkedReadItemId: string | null = null;
  $effect(() => {
    const itemId = inboxEntry?.item.id ?? attention?.id ?? null;
    const taskId = task.id;
    if (!itemId || lastMarkedReadItemId === itemId) return;
    lastMarkedReadItemId = itemId;
    void setInboxItemRead(apiClient.withProject(projectId), taskId, itemId, true).catch(
      () => undefined,
    );
  });

  function runFailureMessage(run: AgentTaskRun): string | null {
    const value = run.result?.['error'];
    return typeof value === 'string' && value ? value : null;
  }

  function failureCoveredByAttention(run: AgentTaskRun): boolean {
    return run.status === 'failed' && run.id === latestRun?.id && attention !== null;
  }

  function processHeaderLabel(run: AgentTaskRun, transcript: ReturnType<typeof buildTaskTimeline>[number]['transcript']): string {
    if (run.status === 'failed') return 'Failed';
    if (run.status === 'cancelled') return 'Canceled';
    if (transcript.durationMs !== null) {
      return `Completed in ${formatRunDuration(transcript.durationMs)}`;
    }
    return 'Completed';
  }

  function toggleProcess(runId: string): void {
    expandedRunIds = { ...expandedRunIds, [runId]: !expandedRunIds[runId] };
  }

  function runModelLabel(run: AgentTaskRun): string | null {
    return agentTaskModelLabel(
      run,
      currentRunners.find((runner) => runner.id === run.runner_id) ?? null,
    );
  }

  async function refreshRunsAndTimeline(): Promise<void> {
    const client = apiClient.withProject(projectId);
    const taskId = task.id;
    const [runsResult, timelineMessages] = await Promise.all([
      listAgentTaskRuns(client, taskId).catch(() => null),
      loadAgentTaskTimeline(client, taskId).catch(() => null),
    ]);
    if (runsResult) {
      runs =
        runsResult.runs.length > 0
          ? runsResult.runs
          : task.latest_run
            ? [task.latest_run]
            : [];
    }
    if (timelineMessages) messages = timelineMessages;
  }

  async function applyTaskView(
    next: AgentTaskView,
    options: { refresh?: boolean } = {},
  ): Promise<void> {
    const previousStage = task.stage;
    const previousLatestId = task.latest_run?.id ?? null;
    const previousLatestStatus = task.latest_run?.status ?? null;
    const previousCancelRequestedAt = task.latest_run?.cancel_requested_at ?? null;
    const previousUpdatedAt = task.updated_at;
    const nextLatestId = next.latest_run?.id ?? null;
    const nextLatestStatus = next.latest_run?.status ?? null;
    const nextCancelRequestedAt = next.latest_run?.cancel_requested_at ?? null;
    const latestChanged = nextLatestId !== previousLatestId;
    const latestStatusChanged = nextLatestStatus !== previousLatestStatus;
    const listChanged =
      next.stage !== previousStage ||
      latestChanged ||
      latestStatusChanged ||
      nextCancelRequestedAt !== previousCancelRequestedAt ||
      next.updated_at !== previousUpdatedAt;
    task = next;
    if (
      latestChanged &&
      nextRunSelection?.runner_id === next.latest_run?.runner_id &&
      nextRunSelection?.model === next.latest_run?.model &&
      nextRunSelection?.reasoning_effort === next.latest_run?.reasoning_effort
    ) {
      nextRunSelection = undefined;
    }
    if (listChanged) {
      void invalidate('provon:tasks');
      void refreshInboxEntry();
    }
    if ((latestChanged || latestStatusChanged) && options.refresh !== false) {
      await refreshRunsAndTimeline();
    }
  }

  async function refreshFromServer(): Promise<void> {
    const client = apiClient.withProject(projectId);
    const taskId = task.id;
    const [taskResult, runsResult, timelineMessages, thread] = await Promise.all([
      getAgentTask(client, taskId).catch(() => null),
      listAgentTaskRuns(client, taskId).catch(() => null),
      loadAgentTaskTimeline(client, taskId).catch(() => null),
      getAgentTaskThread(client, taskId).catch(() => null),
    ]);
    if (taskResult) await applyTaskView(taskResult.task, { refresh: false });
    if (runsResult) {
      runs =
        runsResult.runs.length > 0
          ? runsResult.runs
          : taskResult?.task.latest_run
            ? [taskResult.task.latest_run]
            : [];
    }
    if (timelineMessages) messages = timelineMessages;
    if (thread) {
      comments = thread.comments;
      questions = thread.questions;
    }
  }

  $effect(() => {
    if (!streamActive) return;
    const source = new EventSource(agentTaskEventsUrl(projectId, taskId), {
      withCredentials: true,
    });
    let disposed = false;
    const parse = (event: Event): unknown => {
      try {
        return JSON.parse(String((event as MessageEvent).data));
      } catch {
        return null;
      }
    };
    const onSnapshot = (event: Event) => {
      const data = parse(event) as { task?: AgentTaskView; messages?: AgentTaskMessage[] } | null;
      if (!data?.task || disposed) return;
      const incoming = data.messages ?? [];
      const seen = new Set(messages.map((message) => message.id));
      const missing = incoming.filter((message) => !seen.has(message.id));
      if (missing.length > 0) messages = [...messages, ...missing];
      void applyTaskView(data.task);
    };
    const onTask = (event: Event) => {
      const next = parse(event) as AgentTaskView | null;
      if (!next || disposed) return;
      const updatedAtChanged = next.updated_at !== task.updated_at;
      void applyTaskView(next);
      if (updatedAtChanged) void refreshThread();
    };
    const onMessage = (event: Event) => {
      const message = parse(event) as AgentTaskMessage | null;
      if (!message || disposed) return;
      if (messages.some((existing) => existing.id === message.id)) return;
      messages = [...messages, message];
    };
    const onDone = () => {
      if (disposed) return;
      void (async () => {
        await refreshFromServer();
        // A queued follow-up auto-starts in the same completion request; if the
        // stream observed the brief review transition first, catch up once.
        if (
          !isClosedAgentTaskStage(task.stage) &&
          task.stage === 'review' &&
          task.queued_follow_ups.length > 0
        ) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          if (!disposed) await refreshFromServer();
        }
      })();
    };
    source.addEventListener('snapshot', onSnapshot);
    source.addEventListener('task', onTask);
    source.addEventListener('message', onMessage);
    source.addEventListener('done', onDone);
    return () => {
      disposed = true;
      source.removeEventListener('snapshot', onSnapshot);
      source.removeEventListener('task', onTask);
      source.removeEventListener('message', onMessage);
      source.removeEventListener('done', onDone);
      source.close();
    };
  });

  async function refreshThread(): Promise<void> {
    const thread = await getAgentTaskThread(apiClient.withProject(projectId), task.id);
    comments = thread.comments;
    questions = thread.questions;
  }

  async function refreshInboxEntry(): Promise<void> {
    const result = await getInboxEntry(apiClient.withProject(projectId), task.id).catch(
      () => null,
    );
    if (result) inboxEntry = result.entry;
  }

  function selectView(next: TaskDetailView): void {
    if (activeView === next) return;
    activeView = next;
    const url = new URL(page.url);
    if (next === 'chat') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    replaceState(url, page.state);
  }

  async function cancel(): Promise<void> {
    if (canceling || task.latest_run?.cancel_requested_at) return;
    canceling = true;
    error = null;
    try {
      const result = await cancelAgentTask(apiClient.withProject(projectId), task.id);
      await applyTaskView(result.task);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not cancel the task.';
    } finally {
      canceling = false;
    }
  }

  async function submitAnswerText(answer: string, images: readonly File[] = []): Promise<void> {
    const question = task.open_question;
    const trimmed = answer.trim();
    if (!question || (!trimmed && images.length === 0) || answering) return;
    answering = true;
    error = null;
    try {
      const result = await answerAgentTaskQuestion(
        apiClient.withProject(projectId),
        task.id,
        question.id,
        trimmed,
        images,
        nextRunSelection,
      );
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      throw cause instanceof Error ? cause : new Error('Could not send the answer.');
    } finally {
      answering = false;
    }
  }

  async function loadLedgerQuestion(taskQuestionId: string): Promise<ProjectQuestion | null> {
    const result = await listProjectQuestions(apiClient.withProject(projectId), {
      external_key: `task:${taskQuestionId}`,
      limit: 1,
    });
    return result.questions[0] ?? null;
  }

  async function toggleQuestionBasis(taskQuestionId: string): Promise<void> {
    if (basisOpen[taskQuestionId]) {
      basisOpen = { ...basisOpen, [taskQuestionId]: false };
      return;
    }
    basisOpen = { ...basisOpen, [taskQuestionId]: true };
    if (questionBasis[taskQuestionId] !== undefined) return;
    try {
      const ledger = await loadLedgerQuestion(taskQuestionId);
      questionBasis = { ...questionBasis, [taskQuestionId]: ledger };
    } catch {
      error = 'Could not load the basis for this answer.';
    }
  }

  function startQuestionOverride(taskQuestionId: string): void {
    overridingQuestionId = taskQuestionId;
    overrideDraft = '';
    error = null;
  }

  function cancelQuestionOverride(): void {
    overridingQuestionId = null;
    overrideDraft = '';
  }

  async function submitQuestionOverride(taskQuestionId: string): Promise<void> {
    const draft = overrideDraft.trim();
    if (!draft || overrideBusy) return;
    overrideBusy = true;
    error = null;
    try {
      const ledger = await loadLedgerQuestion(taskQuestionId);
      if (!ledger) throw new Error('Question record not found.');
      await answerProjectQuestion(apiClient.withProject(projectId), ledger.id, { text: draft });
      await refreshThread();
      const updated = await loadLedgerQuestion(taskQuestionId);
      questionBasis = { ...questionBasis, [taskQuestionId]: updated };
      overridingQuestionId = null;
      overrideDraft = '';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not save the corrected answer.';
    } finally {
      overrideBusy = false;
    }
  }

  async function submitContinueText(
    note: string,
    images: readonly File[] = [],
  ): Promise<void> {
    if (continuing) return;
    continuing = true;
    error = null;
    try {
      const result = await continueAgentTask(
        apiClient.withProject(projectId),
        task.id,
        note.trim() || null,
        images,
        nextRunSelection,
      );
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      throw cause instanceof Error ? cause : new Error('Could not continue the task.');
    } finally {
      continuing = false;
    }
  }

  async function retryFromFailure(): Promise<void> {
    if (continuing) return;
    try {
      await submitContinueText('', []);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not continue the task.';
    }
  }

  async function requestChangesWithFeedback(
    feedback: string,
    images: readonly File[] = [],
  ): Promise<void> {
    const trimmed = feedback.trim();
    if ((!trimmed && images.length === 0) || rejecting) return;
    rejecting = true;
    error = null;
    try {
      const result = await requestAgentTaskChanges(
        apiClient.withProject(projectId),
        task.id,
        trimmed,
        images,
        nextRunSelection,
      );
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      throw cause instanceof Error ? cause : new Error('Could not request changes.');
    } finally {
      rejecting = false;
    }
  }

  async function submitQueuedFollowUp(
    text: string,
    images: readonly File[] = [],
  ): Promise<void> {
    if ((!text.trim() && images.length === 0) || queueing) return;
    queueing = true;
    error = null;
    try {
      const result = await queueAgentTaskFollowUp(
        apiClient.withProject(projectId),
        task.id,
        text.trim(),
        images,
        nextRunSelection,
      );
      await applyTaskView(result.task);
    } catch (cause) {
      throw cause instanceof Error ? cause : new Error('Could not queue the follow-up.');
    } finally {
      queueing = false;
    }
  }

  async function submitFollowUp(text: string, images: readonly File[] = []): Promise<void> {
    if ((!text.trim() && images.length === 0 && !composerAllowEmpty) || followUpBusy) return;
    switch (composerMode) {
      case 'answer':
        await submitAnswerText(text, images);
        return;
      case 'continue':
      case 'reopen':
        await submitContinueText(text, images);
        return;
      case 'changes':
        await requestChangesWithFeedback(text, images);
        return;
      case 'queue':
        await submitQueuedFollowUp(text, images);
    }
  }

  async function updateQueuedFollowUp(followUpId: string, text: string): Promise<void> {
    const result = await updateAgentTaskQueuedFollowUp(
      apiClient.withProject(projectId),
      task.id,
      followUpId,
      text,
    );
    await applyTaskView(result.task);
  }

  async function removeQueuedFollowUp(followUpId: string): Promise<void> {
    const result = await removeAgentTaskQueuedFollowUp(
      apiClient.withProject(projectId),
      task.id,
      followUpId,
    );
    await applyTaskView(result.task);
  }

  async function runQueuedFollowUpNow(followUpId: string): Promise<void> {
    const result = await runAgentTaskQueuedFollowUp(
      apiClient.withProject(projectId),
      task.id,
      followUpId,
    );
    await applyTaskView(result.task);
    await refreshThread();
  }

  async function accept(): Promise<void> {
    if (accepting) return;
    accepting = true;
    error = null;
    try {
      const result = await acceptAgentTask(apiClient.withProject(projectId), task.id);
      await applyTaskView(result.task);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not accept the task.';
    } finally {
      accepting = false;
    }
  }

  function openCommentComposer(): void {
    replyTarget = null;
    commentOpen = true;
    composerNonce += 1;
  }

  function replyToComment(entry: { id: string; authorType: string; authorId: string }): void {
    const author = taskThreadAuthor(entry.authorType, entry.authorId, members);
    replyTarget = { id: entry.id, label: author.label };
    commentOpen = true;
    composerNonce += 1;
  }

  function closeCommentComposer(): void {
    commentOpen = false;
    replyTarget = null;
  }

  async function submitComment(body: string, images: readonly File[] = []): Promise<void> {
    const result = await addAgentTaskComment(
      apiClient.withProject(projectId),
      task.id,
      body,
      images,
      replyTarget?.id ?? null,
    );
    closeCommentComposer();
    task = result.task;
    comments = [...untrack(() => comments), result.comment];
    void invalidate('provon:tasks');
  }

  const threadItems = $derived.by(() => {
    type Entry =
      | {
          id: string;
          at: number;
          kind: 'comment' | 'rejection';
          body: string;
          attachments: AgentTaskAttachment[];
          authorType: string;
          authorId: string;
          replyToLabel: string | null;
        }
      | {
          id: string;
          at: number;
          kind: 'question';
          body: string;
          answer: string | null;
          answerAttachments: AgentTaskAttachment[];
          answerStatus: AgentTaskQuestion['status'];
          answeredByType: string | null;
          answeredById: string | null;
        };
    const commentById = new Map(comments.map((comment) => [comment.id, comment]));
    const entries: Entry[] = [
      ...comments.map((comment): Entry => {
        const parent = comment.reply_to_comment_id
          ? (commentById.get(comment.reply_to_comment_id) ?? null)
          : null;
        return {
          id: comment.id,
          at: comment.created_at,
          kind: comment.kind,
          body: comment.body,
          attachments: comment.attachments,
          authorType: comment.author_type,
          authorId: comment.author_id,
          replyToLabel: parent
            ? taskThreadAuthor(parent.author_type, parent.author_id, members).label
            : null,
        };
      }),
      ...questions
        .filter((question) => question.id !== task.open_question?.id)
        .map(
          (question): Entry => ({
            id: question.id,
            at: question.asked_at,
            kind: 'question',
            body: question.text,
            answer: question.answer,
            answerAttachments: question.answer_attachments,
            answerStatus: question.status,
            answeredByType: question.answered_by_type,
            answeredById: question.answered_by_id,
          }),
        ),
    ];
    return entries.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
  });
  const sidePanelOpen = $derived(sidePanelPreference ?? false);
</script>

{#snippet sidePanel()}
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex shrink-0 items-center justify-between gap-2 px-4" data-window-chrome-row>
      <h2 class="m-0 min-w-0 truncate whitespace-nowrap text-label font-medium text-muted-foreground">
        Task thread
      </h2>
      {#if !commentOpen}
        <Button
          variant="ghost"
          size="sm"
          class="h-7 shrink-0 gap-1.5 px-2 text-caption text-muted-foreground hover:text-foreground"
          onclick={openCommentComposer}
        >
          <MessageCirclePlus class="size-3.5" />
          Add comment
        </Button>
      {/if}
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-4" data-slot="task-detail-side-scroll">
      {#if threadItems.length > 0}
        <ul class="m-0 flex list-none flex-col gap-4 p-0">
          {#each threadItems as entry (entry.id)}
            <li class="group flex items-start gap-3">
              {#if entry.kind === 'question'}
                <span
                  class="flex size-8 shrink-0 items-center justify-center rounded-full bg-info-muted text-info-muted-foreground"
                  aria-hidden="true"
                >
                  <Sparkles class="size-4" />
                </span>
                <div class="min-w-0 flex-1">
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <div class="flex min-w-0 items-baseline gap-2">
                      <span class="min-w-0 truncate text-label font-medium text-foreground">
                        Agent question
                      </span>
                      <time
                        class="shrink-0 whitespace-nowrap text-caption tabular-nums text-muted-foreground"
                        datetime={new Date(entry.at).toISOString()}
                        title={formatTaskTimestamp(entry.at)}
                      >
                        {formatMessageClock(entry.at)}
                      </time>
                    </div>
                    <div class="-mr-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      <TaskCopyButton text={entry.body} label="Copy question" />
                    </div>
                  </div>
                  <p class="m-0 mt-0.5 whitespace-pre-wrap break-words text-body leading-body text-foreground [overflow-wrap:anywhere]">
                    <TaskMentionText text={entry.body} {members} />
                  </p>
                  {#if entry.answerStatus === 'answered' && (entry.answer || entry.answerAttachments.length > 0)}
                    <div class="mt-2 border-l-2 border-border pl-2.5">
                      <p class="m-0 text-caption font-medium text-muted-foreground">
                        {entry.answeredByType === 'provon'
                          ? 'Provon answered automatically'
                          : `${taskThreadAuthor(entry.answeredByType ?? 'user', entry.answeredById ?? '', members).label} answered`}
                      </p>
                      {#if entry.answer}
                        <p class="m-0 mt-0.5 whitespace-pre-wrap break-words text-label leading-[1.4] text-foreground [overflow-wrap:anywhere]">
                          <TaskMentionText text={entry.answer} {members} />
                        </p>
                      {/if}
                      <TaskAttachmentGallery
                        class="mt-1.5"
                        {projectId}
                        taskId={task.id}
                        attachments={entry.answerAttachments}
                      />
                    </div>
                    {#if entry.answeredByType === 'provon'}
                      <div class="mt-1 flex flex-wrap items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          class="h-7 px-2 text-caption"
                          onclick={() => void toggleQuestionBasis(entry.id)}
                        >
                          {basisOpen[entry.id] ? 'Hide basis' : 'Why?'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          class="h-7 px-2 text-caption"
                          onclick={() => startQuestionOverride(entry.id)}
                        >
                          Change answer
                        </Button>
                      </div>
                      {#if basisOpen[entry.id]}
                        {@const ledger = questionBasis[entry.id] ?? null}
                        <div class="mt-1.5 rounded-md border border-border-subtle bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground">
                          {#if ledger}
                            {#if ledger.answer_confidence !== null}
                              <p class="m-0">Confidence {Math.round(ledger.answer_confidence * 100)}%</p>
                            {/if}
                            {#if ledger.answer_evidence.length > 0}
                              <ul class="m-0 mt-1 list-none space-y-1 p-0">
                                {#each ledger.answer_evidence as evidence}
                                  <li>
                                    <span class="font-medium text-foreground">
                                      {evidence.kind}{evidence.label ? ` · ${evidence.label}` : ''}:
                                    </span>
                                    {evidence.excerpt}
                                  </li>
                                {/each}
                              </ul>
                            {:else}
                              <p class="m-0 mt-1">No basis was recorded for this answer.</p>
                            {/if}
                          {:else}
                            <p class="m-0">No question record was found for this answer.</p>
                          {/if}
                        </div>
                      {/if}
                      {#if overridingQuestionId === entry.id}
                        <div class="mt-2 flex flex-col gap-2">
                          <Textarea
                            bind:value={overrideDraft}
                            rows={2}
                            aria-label="Correct the automatic answer"
                            placeholder="Write the answer the team would give…"
                            class="min-h-16"
                          />
                          <div class="flex justify-end gap-2">
                            <Button variant="ghost" size="sm" onclick={cancelQuestionOverride}>
                              Cancel
                            </Button>
                            <Button
                              size="sm"
                              disabled={!overrideDraft.trim() || overrideBusy}
                              onclick={() => void submitQuestionOverride(entry.id)}
                            >
                              {#if overrideBusy}
                                <Spinner class="size-3.5" />
                              {/if}
                              Save corrected answer
                            </Button>
                          </div>
                        </div>
                      {/if}
                    {/if}
                  {:else if entry.answerStatus === 'withdrawn'}
                    <p class="m-0 mt-1 text-caption text-muted-foreground">Replaced by a newer question.</p>
                  {/if}
                </div>
              {:else}
                {@const author = taskThreadAuthor(entry.authorType, entry.authorId, members)}
                <span
                  class={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-full text-caption font-medium',
                    identityTileClass(entry.authorId || entry.id),
                  )}
                  aria-hidden="true"
                  title={author.detail}
                >
                  {author.initials}
                </span>
                <div class="min-w-0 flex-1">
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <div class="flex min-w-0 items-baseline gap-2">
                      <span
                        class="min-w-0 truncate text-label font-medium text-foreground"
                        title={author.detail}
                      >
                        {author.label}
                      </span>
                      <time
                        class="shrink-0 whitespace-nowrap text-caption tabular-nums text-muted-foreground"
                        datetime={new Date(entry.at).toISOString()}
                        title={formatTaskTimestamp(entry.at)}
                      >
                        {formatMessageClock(entry.at)}
                      </time>
                    </div>
                    <div class="-mr-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      <button
                        type="button"
                        class="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                        aria-label={`Reply to ${author.label}`}
                        title={`Reply to ${author.label}`}
                        onclick={() => replyToComment(entry)}
                      >
                        <CornerUpLeft class="size-3.5" aria-hidden="true" />
                      </button>
                      {#if entry.body.trim().length > 0}
                        <TaskCopyButton text={entry.body} label="Copy comment" />
                      {/if}
                    </div>
                  </div>
                  {#if entry.kind === 'rejection'}
                    <span
                      class="mt-1 inline-flex h-5 w-fit shrink-0 items-center whitespace-nowrap rounded-full bg-warning-muted px-2 text-micro font-medium leading-none text-warning-muted-foreground"
                    >
                      Requested changes
                    </span>
                  {/if}
                  {#if entry.replyToLabel}
                    <p class="m-0 mt-0.5 text-caption text-muted-foreground">
                      Replying to {entry.replyToLabel}
                    </p>
                  {/if}
                  {#if entry.body.trim().length > 0}
                    <p class="m-0 mt-0.5 whitespace-pre-wrap break-words text-body leading-body text-foreground [overflow-wrap:anywhere]">
                      <TaskMentionText text={entry.body} {members} />
                    </p>
                  {/if}
                  <TaskAttachmentGallery
                    class="mt-2"
                    {projectId}
                    taskId={task.id}
                    attachments={entry.attachments}
                  />
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {:else if !commentOpen}
        <div class="flex flex-col items-center px-4 py-10 text-center">
          <MessageCirclePlus class="size-5 text-muted-foreground" aria-hidden="true" />
          <p class="m-0 mt-2 text-label font-medium text-foreground">No comments yet</p>
          <p class="m-0 mt-1 text-caption leading-4 text-muted-foreground">
            Leave feedback for the team or mention someone with @.
          </p>
        </div>
      {/if}
    </div>

    {#if commentOpen}
      <div class="shrink-0 px-4 pt-2 pb-4">
        {#key composerNonce}
          <TaskCommentComposer
            {members}
            submitLabel={replyTarget ? 'Reply' : 'Send'}
            replyToLabel={replyTarget?.label ?? null}
            onSubmit={submitComment}
            onCancel={closeCommentComposer}
            onCancelReply={() => (replyTarget = null)}
          />
        {/key}
      </div>
    {/if}
  </div>
{/snippet}

<div
  class="flex h-full min-h-0 w-full min-w-0 bg-card"
  bind:clientWidth={detailContainerWidth}
>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <header class="flex shrink-0 flex-col border-b border-border-subtle">
      <div
        class="flex min-w-0 items-center gap-2 px-4 pt-3 pb-1.5 sm:px-5"
        data-window-chrome-leading
        data-window-chrome-row
      >
        <div class="flex min-w-0 flex-1 items-center gap-2">
          <h1 class="min-w-0 truncate whitespace-nowrap text-subhead font-medium text-foreground">
            {promptExcerpt(task.prompt, 120) || 'Task'}
          </h1>
          <TaskStatusBadge {task} />
        </div>
        <div class="flex shrink-0 items-center gap-0.5">
          {#if activeRun && canCancel}
            <Button
              variant="ghost"
              size="sm"
              class="gap-1.5 px-2 text-muted-foreground hover:text-foreground"
              disabled={canceling || Boolean(task.latest_run?.cancel_requested_at)}
              title={task.latest_run?.cancel_requested_at ? 'Stopping the current run…' : 'Stop this run'}
              onclick={() => void cancel()}
            >
              {#if canceling || task.latest_run?.cancel_requested_at}
                <Spinner class="size-3.5" />
              {:else}
                <CircleStop class="size-3.5" aria-hidden="true" />
              {/if}
              <span>{task.latest_run?.cancel_requested_at ? 'Stopping…' : 'Stop'}</span>
            </Button>
          {/if}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="ghost"
                  size="icon-sm"
                  class="text-muted-foreground hover:text-foreground"
                  aria-label="Task actions and details"
                  title="Task actions and details"
                >
                  <MoreHorizontal class="size-4" />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" sideOffset={6} class="z-(--z-popover) w-72">
              {#if canCancel && !activeRun}
                <DropdownMenu.Item
                  class="cursor-pointer rounded-md text-label text-destructive"
                  disabled={canceling || Boolean(task.latest_run?.cancel_requested_at)}
                  onclick={() => void cancel()}
                >
                  {#if canceling}
                    <Spinner class="size-3.5" />
                  {:else}
                    <CircleStop class="size-3.5" />
                  {/if}
                  <span>{canceling ? 'Canceling…' : 'Cancel task'}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Separator />
              {/if}
              <div class="flex flex-col gap-1.5 px-1 py-1.5 text-caption">
                <div class="flex items-start justify-between gap-3">
                  <span class="shrink-0 text-muted-foreground">Created</span>
                  <span class="min-w-0 text-right text-foreground tabular-nums">
                    {formatTaskTimestamp(task.created_at)}
                  </span>
                </div>
                {#if task.stage === 'accepted' && task.accepted_at}
                  <div class="flex items-start justify-between gap-3">
                    <span class="shrink-0 text-muted-foreground">Accepted</span>
                    <span class="min-w-0 text-right text-foreground tabular-nums">
                      {formatTaskTimestamp(task.accepted_at)}
                    </span>
                  </div>
                {/if}
                <div class="flex items-start justify-between gap-3">
                  <span class="shrink-0 text-muted-foreground">Folder</span>
                  <span class="min-w-0 truncate text-right text-foreground" title={sourceFolderTitle}>
                    {primarySourceFolder ? taskSourceFolderLabel(primarySourceFolder.path) : 'No folder'}
                    {#if sourceFolders.length > 1}
                      <span class="text-muted-foreground"> +{sourceFolders.length - 1}</span>
                    {/if}
                    {#if baseCommit}
                      <span class="font-mono"> · {baseCommit.slice(0, 7)}</span>
                    {/if}
                  </span>
                </div>
                {#if latestRun}
                  <div class="flex items-start justify-between gap-3">
                    <span class="shrink-0 text-muted-foreground">Agent</span>
                    <span class="flex min-w-0 items-center justify-end gap-1.5 text-right text-foreground">
                      <AgentIcon agent={latestRun.agent} class="size-3.5 shrink-0" />
                      <span class="min-w-0 truncate" title={agentLabel}>
                        {agentLabel}{#if latestRunner}<span class="text-muted-foreground"> · {latestRunner.device_name}</span>{/if}
                      </span>
                    </span>
                  </div>
                  {#if modelLabel}
                    <div class="flex items-start justify-between gap-3">
                      <span class="shrink-0 text-muted-foreground">Model</span>
                      <span class="min-w-0 truncate text-right text-foreground">
                        {modelLabel}{latestRun.reasoning_effort ? ` (${latestRun.reasoning_effort})` : ''}
                      </span>
                    </div>
                  {/if}
                  {#if selectedAgentSessionId}
                    <div class="flex items-start justify-between gap-3">
                      <span class="shrink-0 text-muted-foreground">Agent session ID</span>
                      <span class="min-w-0 truncate text-right font-mono text-foreground" title={selectedAgentSessionId}>
                        {selectedAgentSessionId}
                      </span>
                    </div>
                  {/if}
                {/if}
              </div>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <Button
            variant="ghost"
            size="sm"
            class={cn(
              'gap-1.5 rounded-md px-2 text-caption',
              sidePanelOpen
                ? 'bg-foreground/[0.06] text-foreground'
                : 'text-muted-foreground',
            )}
            aria-label={sidePanelOpen ? 'Hide task details' : 'Show task details'}
            aria-pressed={sidePanelOpen}
            title={sidePanelOpen ? 'Hide task details' : 'Show task details'}
            onclick={() => (sidePanelPreference = !sidePanelOpen)}
          >
            <PanelRight class="size-4" aria-hidden="true" />
            <span>Details</span>
            {#if threadItems.length > 0}
              <span class="tabular-nums text-muted-foreground">{threadItems.length}</span>
            {/if}
          </Button>
        </div>
      </div>
      <div class="flex items-center gap-5 px-4 sm:px-5" role="tablist" aria-label="Task views">
        {#each TASK_DETAIL_VIEWS as view (view.id)}
          <button
            type="button"
            role="tab"
            aria-selected={activeView === view.id}
            class={cn(
              '-mb-px inline-flex h-9 items-center border-b-2 px-0 text-label font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
              activeView === view.id
                ? 'border-foreground text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
            onclick={() => selectView(view.id)}
          >
            {view.label}
          </button>
        {/each}
      </div>
    </header>

    <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
      {#if activeView === 'chat'}
        <div class="h-full overflow-y-auto overscroll-contain bg-card">
          <div class="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 pt-6 pb-12 sm:px-6">
            <TaskUserMessage
              {projectId}
              taskId={task.id}
              prompt={task.prompt}
              at={task.created_at}
              attachments={task.attachments}
            />

            {#each timeline as track, index (track.run.id)}
              {@const run = track.run}
              {@const previous = timeline[index - 1]?.run}
              {@const transcript = track.transcript}
              {@const runActive = !isTerminalAgentTaskRunStatus(run.status)}
              {@const foldable = run.status === 'completed' && transcript.hasProcess}
              {@const folded = foldable && !expandedRunIds[run.id]}
              {@const visibleItems = visibleTranscriptItems(transcript, { folded })}
              {@const failureMessage = runFailureMessage(run)}
              {#if previous && previous.runner_id !== run.runner_id}
                <div class="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                  <ArrowRightLeft class="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Context handoff</span>
                  <AgentIcon agent={previous.agent} class="size-3.5 shrink-0" />
                  <span>{desktopAgentDefinition(previous.agent).label}</span>
                  <span aria-label="to">→</span>
                  <AgentIcon agent={run.agent} class="size-3.5 shrink-0" />
                  <span>{desktopAgentDefinition(run.agent).label}</span>
                </div>
              {/if}
              <section class="flex flex-col" aria-label={`Run ${index + 1}`}>
                {#each runInputs.get(run.id) ?? [] as input (input.id)}
                  <div class="mb-3">
                    <TaskUserMessage
                      {projectId}
                      taskId={task.id}
                      prompt={input.kind === 'rejection' && input.body.trim()
                        ? `Requested changes: ${input.body}`
                        : input.body}
                      at={input.created_at}
                      attachments={input.attachments}
                    />
                  </div>
                {/each}
                {#if timeline.length > 1}
                  <div class="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                    <span class="font-medium text-foreground">Run {index + 1}</span>
                    <span>· {AGENT_TASK_RUN_STATUS_LABELS[run.status]}</span>
                    {#if run.completed_at !== null}
                      <span>· {formatMessageClock(run.completed_at)}</span>
                    {/if}
                  </div>
                {/if}

                {#if run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled'}
                  <button
                    type="button"
                    class={cn(
                      'mt-1 inline-flex w-fit items-center gap-1 border-0 bg-transparent p-0 text-left text-label text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
                      foldable && 'cursor-pointer hover:text-foreground',
                      !foldable && 'cursor-default',
                    )}
                    disabled={!foldable}
                    aria-expanded={foldable ? !folded : undefined}
                    onclick={() => {
                      if (foldable) toggleProcess(run.id);
                    }}
                  >
                    <span>{processHeaderLabel(run, transcript)}</span>
                    {#if foldable}
                      <ChevronDown
                        class={cn('size-3.5 shrink-0 transition-transform', !folded && 'rotate-180')}
                        aria-hidden="true"
                      />
                    {/if}
                  </button>
                {/if}

                {#if visibleItems.length > 0}
                  <div class="mt-2 flex flex-col">
                    {#each visibleItems as item (item.id)}
                      {#if item.kind === 'reasoning'}
                        <div class="mt-1.5 first:mt-0">
                          <TaskReasoningRow
                            text={item.text}
                            running={run.status === 'running' && transcript.items.at(-1)?.id === item.id}
                          />
                        </div>
                      {:else if item.kind === 'tool'}
                        <div class="mt-1.5 first:mt-0">
                          <TaskToolRow {item} />
                        </div>
                      {:else if item.kind === 'text'}
                        <div class="mt-4 first:mt-0">
                          <TaskMarkdown text={item.text} />
                        </div>
                      {:else if item.kind === 'error'}
                        {#if !(run.status === 'failed' && failureMessage && failureMessage === item.message)}
                          <div
                            class="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-label text-destructive-muted-foreground"
                            role="alert"
                          >
                            <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                            <span class="min-w-0 whitespace-pre-wrap break-words">{item.message}</span>
                          </div>
                        {/if}
                      {/if}
                    {/each}
                  </div>
                {/if}

                {#if runActive}
                  <div class="mt-3">
                    <TaskRunningStatus run={run} />
                  </div>
                {/if}

                {#if !runActive && visibleItems.length === 0 && transcript.finalText.trim() === '' && !(transcript.changes && transcript.changes.files.length > 0)}
                  <p class="m-0 mt-2 text-label text-muted-foreground">This run reported no messages.</p>
                {/if}

                {#if run.status === 'failed' && !failureCoveredByAttention(run)}
                  <div
                    class="mt-2 flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive-muted p-3 text-label text-destructive-muted-foreground"
                    role="alert"
                  >
                    <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <div class="min-w-0 flex-1">
                      <p class="m-0 font-medium">
                        {agentTaskFailureLabel(run.failure_reason) ?? 'Run failed'}
                      </p>
                      {#if failureMessage}
                        <p class="m-0 mt-0.5 break-words text-caption">{failureMessage}</p>
                      {/if}
                      {#if run.id === latestRun?.id && task.stage === 'needs_input' && !task.open_question}
                        <Button
                          variant="outline"
                          size="sm"
                          class="mt-2"
                          disabled={continuing}
                          onclick={() => void retryFromFailure()}
                        >
                          {#if continuing}<Spinner class="size-3.5" />{/if}
                          Continue task
                        </Button>
                      {/if}
                    </div>
                  </div>
                {/if}

                {#if transcript.changes && transcript.changes.files.length > 0}
                  <div class="mt-3">
                    <TaskChangesCard changes={transcript.changes} />
                  </div>
                {/if}

                {#if run.status === 'completed'}
                  <div class="mt-3">
                    <TaskTurnActions
                      text={transcript.finalText}
                      usage={transcript.usage}
                      modelLabel={runModelLabel(run)}
                      at={run.completed_at}
                    />
                  </div>
                {/if}
              </section>
            {/each}

            {#if latestTranscript?.todos && latestTranscript.todos.length > 0}
              <TaskTodoDock todos={latestTranscript.todos} />
            {/if}
          </div>
        </div>
      {:else}
        <TaskRunTracePanel
          {projectId}
          run={latestRun}
          view={activeView === 'tree' ? 'tree' : 'trajectory'}
        />
      {/if}
    </div>

    <footer class="shrink-0 bg-card px-4 pt-2 pb-4 sm:px-6">
      <div class="mx-auto flex w-full max-w-3xl flex-col gap-3">
        {#if error}
          <div
            class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-label text-destructive-muted-foreground"
            role="alert"
          >
            <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span class="min-w-0 flex-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{error}</span>
          </div>
        {/if}

        {#if task.queued_follow_ups.length > 0}
          <TaskQueuedFollowUps
            items={task.queued_follow_ups}
            runners={currentRunners}
            canRunNow={queueCanRunNow}
            disabled={canceling}
            onUpdate={updateQueuedFollowUp}
            onRemove={removeQueuedFollowUp}
            onRunNow={runQueuedFollowUpNow}
          />
        {/if}

        {#if composerMode === 'answer' && task.open_question}
          <section
            id="task-inbox-item"
            class="flex flex-col gap-2 rounded-xl border border-border bg-card px-3.5 py-3"
            aria-label="Agent question"
          >
            <div class="flex items-start gap-2.5">
              <Sparkles class="mt-0.5 size-4 shrink-0 text-info" aria-hidden="true" />
              <div class="min-w-0 flex-1" aria-live="polite">
                <h2 class="m-0 text-label font-semibold text-foreground">Agent question</h2>
                <p class="m-0 mt-1 whitespace-pre-wrap break-words text-body leading-body text-foreground [overflow-wrap:anywhere]">
                  {task.open_question.text}
                </p>
                {#if attention?.progress.length}
                  <p class="m-0 mt-1 text-caption text-muted-foreground">
                    Last confirmed: {attention.progress
                      .map((item) => `${item.label} ${item.value}`)
                      .join(' · ')}{#if attention.continuesContext} · Continuing keeps the recorded context.{/if}
                  </p>
                {/if}
              </div>
            </div>
          </section>
        {:else if attention}
          {#if attention.kind === 'review'}
            <section
              id="task-inbox-item"
              class="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-3"
              aria-labelledby="task-inbox-item-title"
            >
              <div class="flex min-w-0 flex-1 items-start gap-2.5">
                <CircleAlert class="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                <div class="min-w-0">
                  <h2 id="task-inbox-item-title" class="m-0 text-label font-semibold text-foreground">
                    {attention.headline}
                  </h2>
                  {#if attention.guidance}
                    <p class="m-0 mt-0.5 text-caption text-muted-foreground">{attention.guidance}</p>
                  {/if}
                </div>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={accepting || rejecting}
                  onclick={() => (composerFocusNonce += 1)}
                >
                  Request changes
                </Button>
                <Button
                  size="sm"
                  class="gap-1.5"
                  disabled={accepting || rejecting}
                  onclick={() => void accept()}
                >
                  {#if accepting}
                    <Spinner class="size-3.5" />
                  {:else}
                    <Check class="size-3.5" />
                  {/if}
                  Accept
                </Button>
              </div>
            </section>
          {:else}
            <section
              id="task-inbox-item"
              class="flex flex-col gap-2 rounded-xl border border-border bg-card px-3.5 py-3"
              aria-labelledby="task-inbox-item-title"
            >
              <div class="flex items-start gap-2.5">
                <CircleAlert class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div class="min-w-0 flex-1" aria-live="polite">
                  <h2 id="task-inbox-item-title" class="m-0 text-label font-semibold text-foreground">
                    {attention.headline}
                  </h2>
                  {#if attention.guidance}
                    <p class="m-0 mt-1 text-label text-foreground">{attention.guidance}</p>
                  {/if}
                  {#if attention.progress.length > 0}
                    <p class="m-0 mt-1 text-caption text-muted-foreground">
                      Last confirmed: {attention.progress
                        .map((item) => `${item.label} ${item.value}`)
                        .join(' · ')}{#if attention.continuesContext} · Continuing keeps the recorded context.{/if}
                    </p>
                  {:else if attention.kind === 'unblock' || attention.kind === 'reconnect' || attention.kind === 'decide'}
                    <p class="m-0 mt-1 text-caption text-muted-foreground">
                      No confirmed progress reported.{#if attention.continuesContext}{' '}Continuing keeps the recorded context.{/if}
                    </p>
                  {:else if attention.continuesContext}
                    <p class="m-0 mt-1 text-caption text-muted-foreground">
                      Continuing keeps the recorded context.
                    </p>
                  {/if}
                  {#if latestRun?.status === 'failed' && typeof latestRun.result?.['error'] === 'string' && latestRun.result['error']}
                    <details class="mt-2 text-caption text-muted-foreground">
                      <summary class="cursor-pointer select-none hover:text-foreground">Error details</summary>
                      <p class="m-0 mt-1 whitespace-pre-wrap break-words font-mono text-caption text-destructive-muted-foreground">{latestRun.result['error']}</p>
                    </details>
                  {/if}
                </div>
              </div>
            </section>
          {/if}
        {/if}

        <TaskPromptComposer
          bind:value={followUpDraft}
          placeholder={composerPlaceholder}
          busy={followUpBusy}
          actionLabel={composerActionLabel}
          allowEmpty={composerAllowEmpty}
          autoFocus={composerMode === 'answer'}
          focusNonce={composerFocusNonce}
          onSubmit={submitFollowUp}
        >
          {#snippet actions()}
            {#if replySelection && replyRunners.length > 0}
              <TaskRunPicker
                runners={replyRunners}
                selection={replySelection}
                disabled={followUpBusy}
                allowDefaults
                onSelect={(selection) => (nextRunSelection = selection)}
                onOpen={refreshReplyRunners}
              />
            {:else if agentId}
              <div
                class="inline-flex h-7 min-w-0 items-center gap-1.5 px-2.5 text-label font-medium text-foreground"
                title={[agentLabel, modelLabel].filter(Boolean).join(' · ')}
              >
                <AgentIcon agent={agentId} class="size-3.5 shrink-0" />
                <span class="min-w-0 truncate">
                  {agentLabel}
                  {#if modelLabel}
                    <span class="text-muted-foreground"> · {modelLabel}</span>
                  {/if}
                </span>
              </div>
            {/if}
          {/snippet}
        </TaskPromptComposer>
      </div>
    </footer>
  </div>

  {#if sidePanelOpen}
    <TaskColumnResizeHandle
      width={renderedSidePanelWidth}
      min={TASK_DETAIL_MIN_WIDTH}
      max={sidePanelMaxWidth}
      side="end"
      label="Resize task details"
      onResize={(width) => (sidePanelWidth = width)}
      onCommit={(width) => saveTaskDetailWidth(width)}
    />
    <aside
      class="flex min-h-0 shrink-0 flex-col bg-background"
      style="width: {renderedSidePanelWidth}px"
      aria-label="Task details"
    >
      {@render sidePanel()}
    </aside>
  {/if}
</div>
