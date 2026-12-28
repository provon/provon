<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { page } from '$app/state';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleStop from '@lucide/svelte/icons/circle-stop';
  import Cpu from '@lucide/svelte/icons/cpu';
  import Folder from '@lucide/svelte/icons/folder';
  import GitPullRequest from '@lucide/svelte/icons/git-pull-request';
  import ListTodo from '@lucide/svelte/icons/list-todo';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import Send from '@lucide/svelte/icons/send';
  import WifiOff from '@lucide/svelte/icons/wifi-off';
  import { checkTaskBlocker } from '@provon/checks/task-blocker';
  import {
    primaryTaskSourceFolder,
    taskSourceFolderLabel,
    type TaskRunnerView,
    type AgentTaskView,
    type AgentTaskRun,
    type AgentTaskMessage,
    type AgentTaskComment,
    type AgentTaskQuestion,
  } from '@provon/tasks/tasks';
  import {
    TASK_WATCH_MAX_COMMENT_WAKES,
    TASK_WATCH_MAX_FIX_CYCLES,
    taskWatchPauseNote,
    type TaskWatch,
    type TaskWatchEventRecord,
  } from '@provon/tasks/task-watch';
  import type { Question as ProjectQuestion } from '@provon/questions/questions';
  import {
    answerProjectQuestion,
    listProjectQuestions,
  } from '$lib/api/questions';
  import {
    acceptAgentTask,
    addAgentTaskComment,
    answerAgentTaskQuestion,
    cancelAgentTask,
    continueAgentTask,
    createTaskWatch,
    getAgentTask,
    getAgentTaskThread,
    listTaskWatchEvents,
    listTaskWatches,
    listAgentTaskMessages,
    listAgentTaskRuns,
    listTaskRunners,
    requestAgentTaskChanges,
    resumeTaskWatch,
    stopTaskWatch,
  } from '$lib/api/tasks';
  import { apiClient } from '$lib/api/browser-client';
  import { presetViewTabClass } from '$lib/components/data-views/PresetViewTabs.svelte';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Textarea } from '$lib/components/ui/textarea';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';
  import { cn } from '$lib/utils';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import AgentIcon from './AgentIcon.svelte';
  import TaskChangesCard from './TaskChangesCard.svelte';
  import TaskMarkdown from './TaskMarkdown.svelte';
  import TaskReasoningRow from './TaskReasoningRow.svelte';
  import TaskRunningStatus from './TaskRunningStatus.svelte';
  import TaskStageBadge from './TaskStageBadge.svelte';
  import TaskTodoDock from './TaskTodoDock.svelte';
  import TaskToolRow from './TaskToolRow.svelte';
  import TaskTurnActions from './TaskTurnActions.svelte';
  import TaskUserMessage from './TaskUserMessage.svelte';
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

  let {
    projectId,
    projectSlug,
    initialTask,
    initialMessages = [],
    initialComments = [],
    initialQuestions = [],
    initialRuns = [],
    initialWatches = [],
    initialWatchEvents = [],
    runners = [],
  }: {
    projectId: string;
    projectSlug: string;
    initialTask: AgentTaskView;
    initialMessages?: AgentTaskMessage[];
    initialComments?: AgentTaskComment[];
    initialQuestions?: AgentTaskQuestion[];
    initialRuns?: AgentTaskRun[];
    initialWatches?: TaskWatch[];
    initialWatchEvents?: TaskWatchEventRecord[];
    runners?: TaskRunnerView[];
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
  let watches = $state<TaskWatch[]>(untrack(() => initialWatches));
  let watchEvents = $state<TaskWatchEventRecord[]>(untrack(() => initialWatchEvents));
  let watchRepo = $state('');
  let watchNumber = $state('');
  let watchingBusy = $state(false);
  let updatingWatchId = $state<string | null>(null);
  let lastSeq = untrack(() =>
    initialMessages.reduce((max, message) => Math.max(max, message.seq), 0),
  );
  let error = $state<string | null>(null);
  let processExpanded = $state(false);
  let loadingRun = $state(false);
  let canceling = $state(false);
  let accepting = $state(false);
  let rejecting = $state(false);
  let changeRequestOpen = $state(false);
  let changeRequestDraft = $state('');
  let answering = $state(false);
  let answerDraft = $state('');
  let questionBasis = $state<Record<string, ProjectQuestion | null>>({});
  let basisOpen = $state<Record<string, boolean>>({});
  let overridingQuestionId = $state<string | null>(null);
  let overrideDraft = $state('');
  let overrideBusy = $state(false);
  let continuing = $state(false);
  let continueDraft = $state('');
  let commenting = $state(false);
  let commentDraft = $state('');

  const latestRun = $derived(task.latest_run);
  const sourceFolders = $derived(task.source_folders);
  const primarySourceFolder = $derived(primaryTaskSourceFolder(sourceFolders));
  const sourceFolderTitle = $derived(sourceFolders.map((folder) => folder.path).join('\n'));
  const selectedRun = $derived.by(() => {
    if (selectedRunId) return runs.find((run) => run.id === selectedRunId) ?? latestRun;
    return latestRun;
  });
  const viewingLatest = $derived(selectedRun !== null && selectedRun.id === latestRun?.id);
  const currentRunners = $derived(refreshedRunners ?? runners);
  const runner = $derived(currentRunners.find((candidate) => candidate.id === selectedRun?.runner_id) ?? null);
  const blocker = $derived(checkTaskBlocker(
    task,
    currentRunners.find((candidate) => candidate.id === latestRun?.runner_id),
  ));
  const agentId = $derived(selectedRun?.agent ?? latestRun?.agent ?? '');
  const agentLabel = $derived(agentId ? desktopAgentDefinition(agentId).label : 'Task');
  const modelLabel = $derived(agentTaskModelLabel(selectedRun, runner));
  const active = $derived(selectedRun !== null && !isTerminalAgentTaskRunStatus(selectedRun.status));
  const transcript = $derived(buildTaskTranscript(selectedRun, messages));
  const breadcrumbLabel = $derived(promptExcerpt(task.prompt, 64) || 'Task');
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
  const selectedSessionId = $derived(
    typeof selectedRun?.result?.['session_id'] === 'string' &&
      selectedRun.result['session_id'].trim()
      ? selectedRun.result['session_id'].trim()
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
    if (selectedRun.status === 'cancelled') return 'Stopped';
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
  const threadItems = $derived.by(() => {
    type Entry =
      | {
          id: string;
          at: number;
          kind: 'comment' | 'rejection';
          body: string;
          authorType: string;
          authorId: string;
        }
      | {
          id: string;
          at: number;
          kind: 'question';
          body: string;
          answer: string | null;
          answerStatus: AgentTaskQuestion['status'];
          answeredByType: string | null;
        };
    const entries: Entry[] = [
      ...comments.map(
        (comment): Entry => ({
          id: comment.id,
          at: comment.created_at,
          kind: comment.kind,
          body: comment.body,
          authorType: comment.author_type,
          authorId: comment.author_id,
        }),
      ),
      ...questions
        .filter((question) => question.id !== task.open_question?.id)
        .map(
          (question): Entry => ({
            id: question.id,
            at: question.asked_at,
            kind: 'question',
            body: question.text,
            answer: question.answer,
            answerStatus: question.status,
            answeredByType: question.answered_by_type,
          }),
        ),
    ];
    return entries.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
  });

  $effect(() => {
    setPageBreadcrumb({ label: breadcrumbLabel, pathname: page.url.pathname });
  });
  onDestroy(() => setPageBreadcrumb(null));

  /** The run the detail view currently renders; a null selection follows the latest run. */
  function viewedRunId(): string | null {
    return selectedRunId ?? task.latest_run?.id ?? null;
  }

  async function applyTaskView(next: AgentTaskView): Promise<void> {
    const previousLatestId = task.latest_run?.id ?? null;
    const nextLatestId = next.latest_run?.id ?? null;
    const latestChanged = nextLatestId !== previousLatestId;
    task = next;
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
        const [taskResult, thread, watchResult, eventResult] = await Promise.all([
          getAgentTask(client, task.id),
          getAgentTaskThread(client, task.id),
          listTaskWatches(client, task.id),
          listTaskWatchEvents(client, task.id, { limit: 8 }),
        ]);
        if (cancelled) return;
        comments = thread.comments;
        questions = thread.questions;
        watches = watchResult.watches;
        watchEvents = eventResult.events;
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

  async function submitAnswer(): Promise<void> {
    const question = task.open_question;
    const answer = answerDraft.trim();
    if (!question || !answer || answering) return;
    answering = true;
    error = null;
    try {
      const result = await answerAgentTaskQuestion(
        apiClient.withProject(projectId),
        task.id,
        question.id,
        answer,
      );
      answerDraft = '';
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not send the answer.';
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

  async function submitContinue(): Promise<void> {
    if (continuing) return;
    continuing = true;
    error = null;
    try {
      const result = await continueAgentTask(
        apiClient.withProject(projectId),
        task.id,
        continueDraft.trim() || null,
      );
      continueDraft = '';
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not continue the task.';
    } finally {
      continuing = false;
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

  async function requestChanges(): Promise<void> {
    const feedback = changeRequestDraft.trim();
    if (!feedback || rejecting) return;
    rejecting = true;
    error = null;
    try {
      const result = await requestAgentTaskChanges(
        apiClient.withProject(projectId),
        task.id,
        feedback,
      );
      changeRequestDraft = '';
      changeRequestOpen = false;
      await applyTaskView(result.task);
      await refreshThread();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not request changes.';
    } finally {
      rejecting = false;
    }
  }

  async function submitComment(): Promise<void> {
    const body = commentDraft.trim();
    if (!body || commenting) return;
    commenting = true;
    error = null;
    try {
      const result = await addAgentTaskComment(
        apiClient.withProject(projectId),
        task.id,
        body,
      );
      commentDraft = '';
      task = result.task;
      comments = [...untrack(() => comments), result.comment];
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not add the comment.';
    } finally {
      commenting = false;
    }
  }

  function threadAuthor(entry: { authorType?: string; authorId?: string }): string {
    if (!entry.authorType) return 'Agent';
    if (entry.authorType === 'system') return 'Provon';
    return entry.authorType === 'user' ? 'Team' : 'API';
  }

  function watchStatusLabel(status: TaskWatch['status']): string {
    switch (status) {
      case 'watching':
        return 'Watching';
      case 'paused':
        return 'Paused';
      case 'stopped':
        return 'Stopped';
      case 'merged':
        return 'Merged';
      case 'closed':
        return 'Closed';
    }
  }

  function watchStatusDotClass(status: TaskWatch['status']): string {
    if (status === 'watching') return 'bg-success';
    if (status === 'paused') return 'bg-warning';
    return 'bg-muted-foreground/40';
  }

  function watchDecisionLabel(decision: TaskWatchEventRecord['decision']): string {
    switch (decision) {
      case 'wake':
        return 'Woke the task';
      case 'pause':
        return 'Paused the watch';
      case 'drop':
        return 'Ignored';
    }
  }

  async function addWatch(): Promise<void> {
    const repo = watchRepo.trim();
    const number = Number.parseInt(watchNumber.trim(), 10);
    if (!repo || !Number.isInteger(number) || number < 1 || watchingBusy) return;
    watchingBusy = true;
    error = null;
    try {
      const result = await createTaskWatch(apiClient.withProject(projectId), task.id, {
        provider: 'github',
        kind: 'pull_request',
        repo,
        number,
      });
      watches = [
        ...untrack(() => watches).filter((watch) => watch.id !== result.watch.id),
        result.watch,
      ];
      watchRepo = '';
      watchNumber = '';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not watch this pull request.';
    } finally {
      watchingBusy = false;
    }
  }

  async function toggleWatch(watch: TaskWatch, action: 'stop' | 'resume'): Promise<void> {
    if (updatingWatchId) return;
    updatingWatchId = watch.id;
    error = null;
    try {
      const client = apiClient.withProject(projectId);
      const result =
        action === 'stop'
          ? await stopTaskWatch(client, task.id, watch.id)
          : await resumeTaskWatch(client, task.id, watch.id);
      watches = untrack(() => watches).map((candidate) =>
        candidate.id === result.watch.id ? result.watch : candidate,
      );
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not update the watch.';
    } finally {
      updatingWatchId = null;
    }
  }
</script>

<div class="flex w-full min-w-0 flex-col gap-6">
  <header class="flex flex-col gap-3">
    <div class="flex min-w-0 items-center gap-2.5">
      <Button
        href={workspaceProjectRoutes.tasks(projectSlug)}
        variant="ghost"
        size="icon"
        class="size-8 shrink-0 rounded-full text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        aria-label="Back to tasks"
        title="Back to tasks"
      >
        <ChevronLeft class="size-4" />
      </Button>
      <span
        class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground"
      >
        <ListTodo class="size-4" aria-hidden="true" />
      </span>
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <h1 class="min-w-0 truncate text-title-lg font-medium tracking-tight-title text-foreground">
          {promptExcerpt(task.prompt, 120) || 'Task'}
        </h1>
        <TaskStageBadge stage={task.stage} />
        {#if isAgentTaskCanceling(task)}
          <Badge variant="outline" class="hidden shrink-0 text-muted-foreground sm:inline-flex">
            <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
            Cancellation requested
          </Badge>
        {/if}
      </div>
      {#if canCancel}
        <Button
          variant="outline"
          size="sm"
          class="shrink-0 gap-1.5"
          disabled={canceling || Boolean(task.latest_run?.cancel_requested_at)}
          onclick={() => void cancel()}
        >
          {#if canceling}
            <Spinner class="size-3.5" />
          {:else}
            <CircleStop class="size-3.5" />
          {/if}
          {task.latest_run?.cancel_requested_at ? 'Cancelling…' : 'Cancel task'}
        </Button>
      {/if}
    </div>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-caption text-muted-foreground">
      <span class="tabular-nums">Created {formatTaskTimestamp(task.created_at)}</span>
      {#if task.stage === 'accepted' && task.accepted_at}
        <span class="tabular-nums">Accepted {formatTaskTimestamp(task.accepted_at)}</span>
      {/if}
      <span class="inline-flex min-w-0 items-center gap-1.5" title={sourceFolderTitle}>
        <Folder class="size-3.5 shrink-0" aria-hidden="true" />
        <span class="break-all">
          {primarySourceFolder ? taskSourceFolderLabel(primarySourceFolder.path) : 'No source folders'}
          {#if sourceFolders.length > 1}
            <span class="text-muted-foreground"> +{sourceFolders.length - 1}</span>
          {/if}
          {#if baseCommit}
            <span class="font-mono" title={baseCommit}> · {baseCommit.slice(0, 7)}</span>
          {/if}
        </span>
      </span>
      {#if selectedRun}
        <span class="inline-flex items-center gap-1.5" title={agentLabel}>
          <AgentIcon agent={selectedRun.agent} class="size-3.5" />
          {#if runner}
            <span>{runner.device_name}</span>
          {/if}
        </span>
        {#if modelLabel}
          <span class="inline-flex items-center gap-1.5">
            <Cpu class="size-3.5" aria-hidden="true" />
            {modelLabel}{selectedRun.reasoning_effort ? ` (${selectedRun.reasoning_effort})` : ''}
          </span>
        {/if}
        {#if selectedSessionId}
          <span class="inline-flex items-center gap-1.5" title={selectedSessionId}>
            Session <span class="font-mono">{selectedSessionId.slice(0, 8)}</span>
          </span>
        {/if}
      {/if}
    </div>
  </header>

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

  {#if blocker}
    <section
      id="task-blocker"
      class="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      aria-labelledby="task-blocker-title"
    >
      <div class="flex items-start gap-2.5">
        <CircleAlert class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div class="min-w-0" aria-live="polite">
          <h2 id="task-blocker-title" class="m-0 text-body font-semibold text-foreground">{blocker.title}</h2>
          <p class="m-0 mt-1 text-label text-muted-foreground">
            {#if blocker.localCommit}
              The runner last saw local commit <code>{blocker.localCommit.slice(0, 12)}</code>.
              {#if blocker.sessionRecorded}The agent session was recorded.{/if}
            {:else if blocker.sessionRecorded}
              The agent session was recorded. No new local commit was confirmed.
            {:else}
              The runner did not report a checkpoint. Check the workspace for existing changes.
            {/if}
          </p>
          <p class="m-0 mt-1 text-label text-foreground">{blocker.nextStep}</p>
        </div>
      </div>
      {#if task.open_question}
        <div class="min-w-0 rounded-md bg-muted px-3 py-2">
          <p class="m-0 mt-1 whitespace-pre-wrap break-words text-body text-foreground [overflow-wrap:anywhere]">
            {task.open_question.text}
          </p>
        </div>
        <Textarea
          bind:value={answerDraft}
          rows={2}
          aria-label="Answer the question"
          placeholder="Answer the agent so it can continue…"
          class="min-h-16"
        />
        <div class="flex justify-end">
          <Button
            size="sm"
            class="gap-1.5"
            disabled={!answerDraft.trim() || answering}
            onclick={() => void submitAnswer()}
          >
            {#if answering}
              <Spinner class="size-3.5" />
            {:else}
              <Send class="size-3.5" />
            {/if}
            Answer and continue
          </Button>
        </div>
      {:else if task.stage === 'needs_you'}
        <Textarea
          bind:value={continueDraft}
          rows={2}
          aria-label="Note for the next run"
          placeholder="Optional note for the next run…"
          class="min-h-16"
        />
        <div class="flex justify-end">
          <Button
            size="sm"
            class="gap-1.5"
            disabled={continuing}
            onclick={() => void submitContinue()}
          >
            {#if continuing}
              <Spinner class="size-3.5" />
            {:else}
              <RotateCcw class="size-3.5" />
            {/if}
            Continue task
          </Button>
        </div>
      {/if}
    </section>
  {/if}

  {#if task.stage === 'review'}
    <section
      class="flex flex-col gap-3 rounded-lg border border-border bg-card p-3"
      aria-label="Review the result"
    >
      <div class="flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={rejecting || accepting}
          onclick={() => (changeRequestOpen = !changeRequestOpen)}
        >
          Request changes
        </Button>
        <Button size="sm" class="gap-1.5" disabled={accepting || rejecting} onclick={() => void accept()}>
          {#if accepting}
            <Spinner class="size-3.5" />
          {:else}
            <Check class="size-3.5" />
          {/if}
          Accept
        </Button>
      </div>
      {#if changeRequestOpen}
        <div class="flex flex-col gap-2">
          <Textarea
            bind:value={changeRequestDraft}
            rows={2}
            aria-label="Requested changes"
            placeholder="What should the next run change?"
            class="min-h-16"
          />
          <div class="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={rejecting}
              onclick={() => {
                changeRequestOpen = false;
                changeRequestDraft = '';
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              class="gap-1.5"
              disabled={!changeRequestDraft.trim() || rejecting}
              onclick={() => void requestChanges()}
            >
              {#if rejecting}
                <Spinner class="size-3.5" />
              {/if}
              Send request
            </Button>
          </div>
        </div>
      {/if}
    </section>
  {/if}

  {#if runs.length > 1}
    <div class="flex flex-wrap items-center gap-1" aria-label="Runs">
      {#each runs as run, index (run.id)}
        <button
          type="button"
          class={presetViewTabClass(selectedRun?.id === run.id)}
          onclick={() => void selectRun(run.id === task.latest_run?.id ? null : run.id)}
        >
          <span>Run {index + 1}</span>
          <span class="text-caption font-normal text-muted-foreground">
            {AGENT_TASK_RUN_STATUS_LABELS[run.status]}
            {#if run.resume_session_id}
              · resumed
            {/if}
            {#if run.id === task.latest_run?.id}
              · latest
            {/if}
          </span>
        </button>
      {/each}
    </div>
  {/if}

  <section
    class="flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
    aria-label="Task run"
  >
    <TaskUserMessage prompt={task.prompt} at={task.created_at} />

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
            <div class="mt-1 first:mt-0">
              <TaskReasoningRow
                text={item.text}
                running={selectedRun?.status === 'running' && lastItemId === item.id}
              />
            </div>
          {:else if item.kind === 'tool'}
            <div class="mt-1 first:mt-0">
              <TaskToolRow {item} />
            </div>
          {:else if item.kind === 'text'}
            <div class="mt-3 first:mt-0">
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

    {#if selectedRun?.status === 'failed'}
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
  </section>

  {#if transcript.todos && transcript.todos.length > 0}
    <TaskTodoDock todos={transcript.todos} />
  {/if}

  <section class="flex flex-col gap-3" aria-label="Task thread">
    <h2 class="text-title font-medium">Task thread</h2>
    {#if threadItems.length > 0}
      <ul class="m-0 list-none overflow-hidden rounded-lg border border-border bg-card p-0">
        {#each threadItems as entry (entry.id)}
          <li class="border-b border-border-subtle px-3.5 py-2.5 last:border-b-0">
            {#if entry.kind === 'question'}
              <div class="flex items-center justify-between gap-2 text-caption text-muted-foreground">
                <span class="font-medium text-foreground">Agent question</span>
                <span class="tabular-nums">{formatMessageClock(entry.at)}</span>
              </div>
              <p class="m-0 mt-1 whitespace-pre-wrap break-words text-body text-foreground [overflow-wrap:anywhere]">
                {entry.body}
              </p>
              {#if entry.answerStatus === 'answered' && entry.answer}
                <p class="m-0 mt-2 whitespace-pre-wrap break-words rounded-md bg-muted/50 px-2.5 py-1.5 text-label text-foreground [overflow-wrap:anywhere]">
                  <span class="font-medium text-muted-foreground">
                    {entry.answeredByType === 'provon' ? 'Provon answer (automatic):' : 'Team answer:'}
                  </span>
                  {entry.answer}
                </p>
                {#if entry.answeredByType === 'provon'}
                  <div class="mt-1.5 flex flex-wrap items-center gap-1">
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
            {:else}
              <div class="flex items-center justify-between gap-2 text-caption text-muted-foreground">
                <span class="font-medium text-foreground">
                  {entry.kind === 'rejection' ? 'Requested changes' : 'Comment'}
                  <span class="font-normal text-muted-foreground" title={entry.authorId}>
                    · {threadAuthor(entry)}
                  </span>
                </span>
                <span class="tabular-nums">{formatMessageClock(entry.at)}</span>
              </div>
              <p class="m-0 mt-1 whitespace-pre-wrap break-words text-body text-foreground [overflow-wrap:anywhere]">
                {entry.body}
              </p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    <div class="flex flex-col gap-2">
      <Textarea
        bind:value={commentDraft}
        rows={2}
        aria-label="Add a comment"
        placeholder="Add a comment for the team or the next run…"
        class="min-h-16"
      />
      <div class="flex justify-end">
        <Button
          variant="outline"
          size="sm"
          class="gap-1.5"
          disabled={!commentDraft.trim() || commenting}
          onclick={() => void submitComment()}
        >
          {#if commenting}
            <Spinner class="size-3.5" />
          {:else}
            <Send class="size-3.5" />
          {/if}
          Add comment
        </Button>
      </div>
    </div>
  </section>

  <section class="flex flex-col gap-3" aria-label="Pull requests">
    <h2 class="text-title font-medium">Pull requests</h2>
    {#if watches.length > 0}
      <ul class="m-0 flex list-none flex-col gap-2 p-0">
        {#each watches as watch (watch.id)}
          <li class="rounded-lg border border-border bg-card px-3.5 py-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <a
                href={`https://github.com/${watch.repo}/pull/${watch.number}`}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1.5 text-body font-medium text-foreground underline-offset-2 hover:underline"
              >
                <GitPullRequest class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                {watch.repo}#{watch.number}
              </a>
              <div class="flex shrink-0 items-center gap-2">
                <Badge variant="outline" class="text-muted-foreground">
                  <span
                    class={cn('size-1.5 shrink-0 rounded-full', watchStatusDotClass(watch.status))}
                    aria-hidden="true"
                  ></span>
                  {watchStatusLabel(watch.status)}
                </Badge>
                {#if watch.status === 'paused' || watch.status === 'stopped'}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={updatingWatchId === watch.id}
                    onclick={() => void toggleWatch(watch, 'resume')}
                  >
                    Resume
                  </Button>
                {/if}
                {#if watch.status === 'watching' || watch.status === 'paused'}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={updatingWatchId === watch.id}
                    onclick={() => void toggleWatch(watch, 'stop')}
                  >
                    Stop
                  </Button>
                {/if}
              </div>
            </div>
            <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
              <span>Fix cycles {watch.fix_cycles}/{TASK_WATCH_MAX_FIX_CYCLES}</span>
              <span>Comment wakes {watch.comment_wakes}/{TASK_WATCH_MAX_COMMENT_WAKES}</span>
              {#if watch.head_sha}
                <span class="font-mono">{watch.head_sha.slice(0, 7)}</span>
              {/if}
            </div>
            {#if watch.status === 'paused' && watch.paused_reason}
              <p class="m-0 mt-1.5 whitespace-pre-wrap break-words text-label text-foreground [overflow-wrap:anywhere]">
                {taskWatchPauseNote(watch, watch.paused_reason)}
              </p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    <form
      class="flex flex-wrap items-center gap-2"
      onsubmit={(event) => {
        event.preventDefault();
        void addWatch();
      }}
    >
      <Input
        aria-label="Repository"
        placeholder="owner/repo"
        bind:value={watchRepo}
        class="h-8 w-44 font-mono text-label"
      />
      <span class="text-label text-muted-foreground">#</span>
      <Input
        inputmode="numeric"
        aria-label="Pull request number"
        placeholder="123"
        bind:value={watchNumber}
        class="h-8 w-24 font-mono text-label"
      />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        class="h-8"
        disabled={!watchRepo.trim() || !watchNumber.trim() || watchingBusy}
      >
        Watch pull request
      </Button>
    </form>
    {#if watchEvents.length > 0}
      <div class="flex flex-col gap-1.5">
        <h3 class="m-0 text-caption font-medium text-muted-foreground">
          Recent activity
        </h3>
        <ul class="m-0 flex list-none flex-col gap-1 p-0">
          {#each watchEvents as event (event.id)}
            <li class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
              <span class="min-w-0 flex-1 break-words text-foreground [overflow-wrap:anywhere]">
                {watchDecisionLabel(event.decision)} · {event.action} · {event.reason}
                <span class="text-muted-foreground"> · {event.repo}#{event.number}</span>
                {#if event.detail}
                  <span class="block truncate text-muted-foreground" title={event.detail}>{event.detail}</span>
                {/if}
              </span>
              <span class="tabular-nums">{formatMessageClock(event.received_at)}</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  </section>
</div>
