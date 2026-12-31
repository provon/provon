<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { invalidate, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleStop from '@lucide/svelte/icons/circle-stop';
  import CornerUpLeft from '@lucide/svelte/icons/corner-up-left';
  import MessageCirclePlus from '@lucide/svelte/icons/message-circle-plus';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import PanelRight from '@lucide/svelte/icons/panel-right';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import WifiOff from '@lucide/svelte/icons/wifi-off';
  import type { ProjectMember } from '@provon/api/workbench/api-types';
  import { inboxItemForTask, type InboxEntry } from '@provon/inbox/inbox';
  import {
    primaryTaskSourceFolder,
    taskSourceFolderLabel,
    type TaskRunnerView,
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
    answerAgentTaskQuestion,
    cancelAgentTask,
    continueAgentTask,
    getAgentTask,
    getAgentTaskThread,
    listAgentTaskMessages,
    listAgentTaskRuns,
    listTaskRunners,
    requestAgentTaskChanges,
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
  import TaskFollowUpComposer from './TaskFollowUpComposer.svelte';
  import TaskMarkdown from './TaskMarkdown.svelte';
  import TaskMentionText from './TaskMentionText.svelte';
  import TaskReasoningRow from './TaskReasoningRow.svelte';
  import TaskRunTracePanel from './TaskRunTracePanel.svelte';
  import TaskRunningStatus from './TaskRunningStatus.svelte';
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
  import { taskThreadAuthor } from './task-thread';
  import { buildTaskTranscript, visibleTranscriptItems } from './task-transcript';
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

  const TASK_DETAIL_VIEWS: readonly { id: TaskDetailView; label: string }[] = [
    { id: 'chat', label: 'Chat' },
    { id: 'trajectory', label: 'Trajectory' },
    { id: 'tree', label: 'Tree' },
  ];

  type FollowUpMode = 'answer' | 'continue' | 'changes' | 'running' | 'waiting' | 'closed';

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

  const POLL_INTERVAL_MS = 1_500;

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
  let refreshedRunners = $state<TaskRunnerView[] | null>(null);
  let selectedRunId = $state<string | null>(null);
  let messages = $state<AgentTaskMessage[]>(untrack(() => initialMessages));
  let comments = $state<AgentTaskComment[]>(untrack(() => initialComments));
  let questions = $state<AgentTaskQuestion[]>(untrack(() => initialQuestions));
  let lastSeq = untrack(() =>
    initialMessages.reduce((max, message) => Math.max(max, message.seq), 0),
  );
  let error = $state<string | null>(null);
  let processExpanded = $state(false);
  let loadingRun = $state(false);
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
  let followUpDraft = $state('');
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

  const latestRun = $derived(task.latest_run);
  const sourceFolders = $derived(task.source_folders);
  const primarySourceFolder = $derived(primaryTaskSourceFolder(sourceFolders));
  const sourceFolderTitle = $derived(sourceFolders.map((folder) => folder.path).join('\n'));
  const selectedRun = $derived.by(() => {
    if (selectedRunId) return runs.find((run) => run.id === selectedRunId) ?? latestRun;
    return latestRun;
  });
  const currentRunners = $derived(refreshedRunners ?? runners);
  const runner = $derived(currentRunners.find((candidate) => candidate.id === selectedRun?.runner_id) ?? null);
  const latestRunner = $derived(
    currentRunners.find((candidate) => candidate.id === latestRun?.runner_id) ?? null,
  );
  const inboxItem = $derived(inboxItemForTask(task, latestRunner));

  let lastMarkedReadItemId: string | null = null;
  $effect(() => {
    const itemId = inboxEntry?.item.id ?? inboxItem?.id ?? null;
    const taskId = task.id;
    if (!itemId || lastMarkedReadItemId === itemId) return;
    lastMarkedReadItemId = itemId;
    void setInboxItemRead(apiClient.withProject(projectId), taskId, itemId, true).catch(
      () => undefined,
    );
  });
  const agentId = $derived(selectedRun?.agent ?? latestRun?.agent ?? '');
  const agentLabel = $derived(agentId ? desktopAgentDefinition(agentId).label : 'Task');
  const modelLabel = $derived(agentTaskModelLabel(selectedRun, runner));
  const composerAgent = $derived(latestRun?.agent ?? agentId);
  const composerModelLabel = $derived(agentTaskModelLabel(latestRun, latestRunner));
  const active = $derived(selectedRun !== null && !isTerminalAgentTaskRunStatus(selectedRun.status));
  const selectedRunMessages = $derived(
    selectedRun ? messages.filter((message) => message.run_id === selectedRun.id) : messages,
  );
  const transcript = $derived(buildTaskTranscript(selectedRun, selectedRunMessages));
  const selectedAgentSessionId = $derived(
    selectedRun ? (selectedRun.agent_session_id ?? transcript.agentSessionId ?? null) : null,
  );
  const baseCommit = $derived(
    transcript.baseCommit ??
      (typeof selectedRun?.result?.['base_commit'] === 'string'
        ? selectedRun.result['base_commit']
        : null),
  );
  const failureMessage = $derived(
    typeof selectedRun?.result?.['error'] === 'string' && selectedRun.result['error']
      ? selectedRun.result['error']
      : null,
  );
  const processFoldable = $derived(selectedRun?.status === 'completed' && transcript.hasProcess);
  const processFolded = $derived(processFoldable && !processExpanded);
  const visibleItems = $derived(visibleTranscriptItems(transcript, { folded: processFolded }));
  const lastItemId = $derived(transcript.items.at(-1)?.id ?? null);
  const showProcessHeader = $derived(
    selectedRun !== null &&
      (selectedRun.status === 'completed' ||
        selectedRun.status === 'failed' ||
        selectedRun.status === 'cancelled'),
  );
  const processHeaderLabel = $derived.by(() => {
    if (!selectedRun) return '';
    if (selectedRun.status === 'failed') return 'Failed';
    if (selectedRun.status === 'cancelled') return 'Canceled';
    return transcript.durationMs !== null
      ? `Completed in ${formatRunDuration(transcript.durationMs)}`
      : 'Completed';
  });
  const noMessages = $derived(
    selectedRun !== null &&
      !active &&
      visibleItems.length === 0 &&
      transcript.finalText.trim() === '' &&
      !(transcript.changes && transcript.changes.files.length > 0),
  );
  const closed = $derived(isClosedAgentTaskStage(task.stage));
  const canCancel = $derived(!closed);
  const followUpBusy = $derived(answering || continuing || rejecting);
  const followUpMode = $derived.by((): FollowUpMode => {
    if (task.open_question) return 'answer';
    if (task.stage === 'needs_input') return 'continue';
    if (task.stage === 'review') return 'changes';
    if (task.stage === 'waiting') return 'waiting';
    if (task.stage === 'planned' || task.stage === 'working') return 'running';
    return 'closed';
  });
  const showFollowUp = $derived(
    followUpMode === 'answer' || followUpMode === 'continue' || followUpMode === 'changes',
  );
  const followUpPlaceholder = $derived.by(() => {
    switch (followUpMode) {
      case 'answer':
        return 'Answer the question so the task can continue…';
      case 'continue':
        return 'Add an optional note, or continue the task…';
      case 'changes':
        return 'Describe what should change, or accept the run above…';
      default:
        return '';
    }
  });
  const footerVisible = $derived(
    Boolean(error || task.stage === 'waiting' || inboxItem || showFollowUp),
  );
  const failureCoveredByInboxItem = $derived(
    selectedRun?.status === 'failed' && selectedRun.id === latestRun?.id && inboxItem !== null,
  );
  const followUpActionLabel = $derived.by(() => {
    switch (followUpMode) {
      case 'answer':
        return 'Answer and continue';
      case 'continue':
        return 'Continue task';
      case 'changes':
        return 'Request changes';
      default:
        return 'Send';
    }
  });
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
  const sidePanelOpen = $derived(sidePanelPreference ?? threadItems.length > 0);

  function selectView(next: TaskDetailView): void {
    if (activeView === next) return;
    activeView = next;
    const url = new URL(page.url);
    if (next === 'chat') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    replaceState(url, page.state);
  }

  /** The run the detail view currently renders; a null selection follows the latest run. */
  function viewedRunId(): string | null {
    return selectedRunId ?? task.latest_run?.id ?? null;
  }

  async function applyTaskView(next: AgentTaskView): Promise<void> {
    const previousStage = task.stage;
    const previousLatestId = task.latest_run?.id ?? null;
    const previousLatestStatus = task.latest_run?.status ?? null;
    const nextLatestId = next.latest_run?.id ?? null;
    const nextLatestStatus = next.latest_run?.status ?? null;
    const latestChanged = nextLatestId !== previousLatestId;
    const listChanged =
      next.stage !== previousStage ||
      latestChanged ||
      nextLatestStatus !== previousLatestStatus;
    task = next;
    if (listChanged) {
      void invalidate('provon:tasks');
      void refreshInboxEntry();
    }
    if (!latestChanged) return;
    const client = apiClient.withProject(projectId);
    const selection = selectedRunId;
    const loadedRuns = await listAgentTaskRuns(client, task.id).catch(
      () => ({ runs: [] as AgentTaskRun[] }),
    );
    if (task.latest_run?.id !== nextLatestId) return;
    if (loadedRuns.runs.length > 0) {
      runs = loadedRuns.runs;
    } else if (next.latest_run) {
      runs = [...untrack(() => runs), next.latest_run];
    }
    // A run selected while loading keeps the view; only an untouched view
    // follows the new latest run.
    if (selectedRunId !== selection) return;
    selectedRunId = null;
    messages = [];
    lastSeq = 0;
    processExpanded = false;
    if (nextLatestId) {
      const loadedMessages = await listAgentTaskMessages(client, task.id, {
        run_id: nextLatestId,
      }).catch(() => ({ messages: [] as AgentTaskMessage[] }));
      if (task.latest_run?.id !== nextLatestId || selectedRunId !== null) return;
      messages = loadedMessages.messages;
      lastSeq = messages.reduce((max, message) => Math.max(max, message.seq), 0);
    }
  }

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

  $effect(() => {
    if (task.stage !== 'working') return;
    const client = apiClient.withProject(projectId);
    let stopped = false;
    async function refreshRunner() {
      const result = await listTaskRunners(client).catch(() => null);
      if (result && !stopped) refreshedRunners = result.runners;
    }
    void refreshRunner();
    const timer = setInterval(() => void refreshRunner(), 15_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  });

  $effect(() => {
    if (closed) return;
    const client = apiClient.withProject(projectId);
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const [taskResult, thread] = await Promise.all([
          getAgentTask(client, task.id),
          getAgentTaskThread(client, task.id),
        ]);
        if (cancelled) return;
        const previousCommentCount = untrack(() => comments.length);
        const previousCommentId = untrack(() => comments.at(-1)?.id ?? null);
        comments = thread.comments;
        questions = thread.questions;
        if (
          thread.comments.length !== previousCommentCount ||
          (thread.comments.at(-1)?.id ?? null) !== previousCommentId
        ) {
          void refreshInboxEntry();
        }
        const previousLatestId = untrack(() => task.latest_run?.id ?? null);
        const next = taskResult.task;
        const latestChanged = (next.latest_run?.id ?? null) !== previousLatestId;
        await applyTaskView(next);
        if (cancelled || latestChanged) return;
        const selectedId = untrack(() => selectedRunId);
        const viewingLatestRun = selectedId === null || selectedId === next.latest_run?.id;
        if (
          viewingLatestRun &&
          next.latest_run &&
          !isTerminalAgentTaskRunStatus(next.latest_run.status)
        ) {
          const incoming = await listAgentTaskMessages(client, task.id, {
            run_id: next.latest_run.id,
            after_seq: untrack(() => lastSeq),
          });
          if (cancelled) return;
          // The view may have switched to an older run while the request was
          // in flight; never append this run's messages to another run's list.
          if (viewedRunId() !== next.latest_run.id) return;
          const fresh = incoming.messages.filter((message) => message.seq > untrack(() => lastSeq));
          if (fresh.length > 0) {
            lastSeq = Math.max(
              untrack(() => lastSeq),
              ...fresh.map((message) => message.seq),
            );
            messages = [...untrack(() => messages), ...fresh];
          }
        }
      } catch {
        // Transient polling failures keep the last rendered state.
      }
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  });

  async function selectRun(runId: string | null): Promise<void> {
    if (loadingRun) return;
    const client = apiClient.withProject(projectId);
    const targetId = runId ?? task.latest_run?.id ?? null;
    loadingRun = true;
    error = null;
    try {
      selectedRunId = runId;
      processExpanded = false;
      if (!targetId) {
        messages = [];
        lastSeq = 0;
        return;
      }
      const loaded = await listAgentTaskMessages(client, task.id, { run_id: targetId });
      if (viewedRunId() !== targetId) return;
      messages = loaded.messages;
      lastSeq = loaded.messages.reduce((max, message) => Math.max(max, message.seq), 0);
    } catch (cause) {
      if (viewedRunId() === targetId) {
        error = cause instanceof Error ? cause.message : 'Could not load this run.';
      }
    } finally {
      loadingRun = false;
    }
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
      );
      followUpDraft = '';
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
      );
      followUpDraft = '';
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      throw cause instanceof Error ? cause : new Error('Could not continue the task.');
    } finally {
      continuing = false;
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
      );
      followUpDraft = '';
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      throw cause instanceof Error ? cause : new Error('Could not request changes.');
    } finally {
      rejecting = false;
    }
  }

  async function submitFollowUp(text: string, images: readonly File[] = []): Promise<void> {
    if ((!text.trim() && images.length === 0 && followUpMode !== 'continue') || followUpBusy)
      return;
    if (task.open_question) {
      await submitAnswerText(text, images);
      return;
    }
    if (task.stage === 'needs_input') {
      await submitContinueText(text, images);
      return;
    }
    if (task.stage === 'review') {
      await requestChangesWithFeedback(text, images);
    }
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
        {#if isAgentTaskCanceling(task)}
          <span class="hidden shrink-0 items-center gap-1.5 text-caption text-muted-foreground sm:inline-flex">
            <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
            Cancelling…
          </span>
        {/if}
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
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
            {#if runs.length > 1}
              <DropdownMenu.Label class="text-caption text-muted-foreground">Runs</DropdownMenu.Label>
              {#each runs as run, index (run.id)}
                <DropdownMenu.Item
                  class="cursor-pointer rounded-md text-label"
                  onclick={() => void selectRun(run.id === task.latest_run?.id ? null : run.id)}
                >
                  <span class="flex w-full min-w-0 items-center justify-between gap-2">
                    <span class="min-w-0 truncate">
                      Run {index + 1} · {AGENT_TASK_RUN_STATUS_LABELS[run.status]}
                      {run.id === task.latest_run?.id ? ' · latest' : ''}
                      {run.resume_agent_session_id ? ' · resumed' : ''}
                    </span>
                    {#if run.id === selectedRun?.id}
                      <Check class="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                    {/if}
                  </span>
                </DropdownMenu.Item>
              {/each}
              <DropdownMenu.Separator />
            {/if}
            {#if canCancel}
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
                <span>{task.latest_run?.cancel_requested_at ? 'Cancelling…' : 'Cancel task'}</span>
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
                  {primarySourceFolder ? taskSourceFolderLabel(primarySourceFolder.path) : 'No source folders'}
                  {#if sourceFolders.length > 1}
                    <span class="text-muted-foreground"> +{sourceFolders.length - 1}</span>
                  {/if}
                  {#if baseCommit}
                    <span class="font-mono"> · {baseCommit.slice(0, 7)}</span>
                  {/if}
                </span>
              </div>
              {#if selectedRun}
                <div class="flex items-start justify-between gap-3">
                  <span class="shrink-0 text-muted-foreground">Agent</span>
                  <span class="flex min-w-0 items-center justify-end gap-1.5 text-right text-foreground">
                    <AgentIcon agent={selectedRun.agent} class="size-3.5 shrink-0" />
                    <span class="min-w-0 truncate" title={agentLabel}>
                      {agentLabel}{#if runner}<span class="text-muted-foreground"> · {runner.device_name}</span>{/if}
                    </span>
                  </span>
                </div>
                {#if modelLabel}
                  <div class="flex items-start justify-between gap-3">
                    <span class="shrink-0 text-muted-foreground">Model</span>
                    <span class="min-w-0 truncate text-right text-foreground">
                      {modelLabel}{selectedRun.reasoning_effort ? ` (${selectedRun.reasoning_effort})` : ''}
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
          size="icon-sm"
          class="rounded-md {sidePanelOpen
            ? 'bg-foreground/[0.06] text-foreground'
            : 'text-muted-foreground'} hover:text-foreground"
          aria-label={sidePanelOpen ? 'Hide task details' : 'Show task details'}
          aria-pressed={sidePanelOpen}
          title={sidePanelOpen ? 'Hide task details' : 'Show task details'}
          onclick={() => (sidePanelPreference = !sidePanelOpen)}
        >
          <PanelRight class="size-4" />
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

          {#if showProcessHeader}
            <button
              type="button"
              class={cn(
                'inline-flex w-fit items-center gap-1 border-0 bg-transparent p-0 text-left text-label text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
                processFoldable && 'cursor-pointer hover:text-foreground',
                !processFoldable && 'cursor-default',
              )}
              disabled={!processFoldable}
              aria-expanded={processFoldable ? !processFolded : undefined}
              onclick={() => {
                if (processFoldable) processExpanded = !processExpanded;
              }}
            >
              <span>{processHeaderLabel}</span>
              {#if processFoldable}
                <ChevronDown
                  class={cn('size-3.5 shrink-0 transition-transform', !processFolded && 'rotate-180')}
                  aria-hidden="true"
                />
              {/if}
            </button>
          {/if}

          {#if visibleItems.length > 0}
            <div class="flex flex-col">
              {#each visibleItems as item (item.id)}
                {#if item.kind === 'reasoning'}
                  <div class="mt-1.5 first:mt-0">
                    <TaskReasoningRow
                      text={item.text}
                      running={selectedRun?.status === 'running' && lastItemId === item.id}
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
                  {#if !(selectedRun?.status === 'failed' && failureMessage && failureMessage === item.message)}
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

          {#if active && selectedRun}
            <TaskRunningStatus run={selectedRun} />
          {/if}

          {#if noMessages}
            <p class="m-0 text-label text-muted-foreground">This run reported no messages.</p>
          {/if}

          {#if selectedRun?.status === 'failed' && !failureCoveredByInboxItem}
            <div
              class="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive-muted p-3 text-label text-destructive-muted-foreground"
              role="alert"
            >
              <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div class="min-w-0">
                <p class="m-0 font-medium">
                  {agentTaskFailureLabel(selectedRun.failure_reason) ?? 'Run failed'}
                </p>
                {#if failureMessage}
                  <p class="m-0 mt-0.5 break-words text-caption">{failureMessage}</p>
                {/if}
              </div>
            </div>
          {/if}

          {#if transcript.changes && transcript.changes.files.length > 0}
            <TaskChangesCard changes={transcript.changes} />
          {/if}

          {#if selectedRun?.status === 'completed'}
            <TaskTurnActions
              text={transcript.finalText}
              usage={transcript.usage}
              {modelLabel}
              at={selectedRun.completed_at}
            />
          {/if}

          {#if transcript.todos && transcript.todos.length > 0}
            <TaskTodoDock todos={transcript.todos} />
          {/if}

        </div>
      </div>
    {:else}
      <TaskRunTracePanel
        {projectId}
        run={selectedRun}
        view={activeView === 'tree' ? 'tree' : 'trajectory'}
      />
    {/if}
  </div>

  {#if footerVisible}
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

      {#if task.stage === 'waiting'}
        <div
          class="flex items-start gap-2.5 rounded-lg border border-border bg-card p-3 text-label"
          role="status"
        >
          <WifiOff class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="text-foreground">
            {task.wait_note ?? 'Waiting for the next step before this task can continue.'}
          </span>
        </div>
      {/if}

      {#if inboxItem}
        <section
          id="task-inbox-item"
          class="flex flex-col gap-2 rounded-xl border border-border bg-card px-3.5 py-3"
          aria-labelledby="task-inbox-item-title"
        >
          <div class="flex items-start gap-2.5">
            <CircleAlert class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div class="min-w-0 flex-1" aria-live="polite">
              <h2 id="task-inbox-item-title" class="m-0 text-label font-semibold text-foreground">{inboxItem.headline}</h2>
              {#if inboxItem.guidance}
                <p class="m-0 mt-1 text-label text-foreground">{inboxItem.guidance}</p>
              {/if}
              {#if inboxItem.kind !== 'review'}
                {#if inboxItem.progress.length > 0}
                  <p class="m-0 mt-1 text-caption text-muted-foreground">
                    Last confirmed: {inboxItem.progress
                      .map((item) => `${item.label} ${item.value}`)
                      .join(' · ')}{#if inboxItem.continuesContext} · Continuing keeps the recorded context.{/if}
                  </p>
                {:else if inboxItem.kind === 'unblock' || inboxItem.kind === 'reconnect' || inboxItem.kind === 'decide'}
                  <p class="m-0 mt-1 text-caption text-muted-foreground">
                    No confirmed progress reported.{#if inboxItem.continuesContext} Continuing keeps the recorded context.{/if}
                  </p>
                {:else if inboxItem.continuesContext}
                  <p class="m-0 mt-1 text-caption text-muted-foreground">
                    Continuing keeps the recorded context.
                  </p>
                {/if}
              {/if}
              {#if selectedRun?.status === 'failed' && selectedRun.id === latestRun?.id && failureMessage}
                <details class="mt-2 text-caption text-muted-foreground">
                  <summary class="cursor-pointer select-none hover:text-foreground">Error details</summary>
                  <p class="m-0 mt-1 whitespace-pre-wrap break-words font-mono text-caption text-destructive-muted-foreground">{failureMessage}</p>
                </details>
              {/if}
            </div>
            {#if inboxItem.kind === 'review'}
              <Button
                size="sm"
                class="shrink-0 gap-1.5"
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
            {/if}
          </div>
          {#if task.open_question}
            <div class="min-w-0 rounded-lg bg-muted px-3 py-2 text-label text-foreground">
              <span class="font-medium text-muted-foreground">Agent question: </span>
              <span class="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{task.open_question.text}</span>
            </div>
          {/if}
        </section>
      {/if}

      {#if showFollowUp}
        <TaskFollowUpComposer
          bind:value={followUpDraft}
          placeholder={followUpPlaceholder}
          busy={followUpBusy}
          actionLabel={followUpActionLabel}
          allowEmpty={followUpMode === 'continue'}
          agent={composerAgent}
          runnerName={latestRunner?.device_name ?? ''}
          modelLabel={composerModelLabel ?? ''}
          onSubmit={submitFollowUp}
        />
      {/if}
    </div>
  </footer>
  {/if}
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
