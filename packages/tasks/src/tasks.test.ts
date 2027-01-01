import { describe, expect, it } from 'vitest';
import {
  AGENT_TASK_MAX_ATTEMPTS,
  AGENT_TASK_STAGES,
  AGENT_TASK_STATUS_GROUPS,
  AGENT_TASK_STATUS_GROUP_STAGES,
  TASK_RUNNER_LIVENESS_TTL_MS,
  agentTaskListRank,
  agentTaskStatusGroup,
  decodeAgentTaskListCursor,
  encodeAgentTaskListCursor,
  applyAgentTaskAccepted,
  applyAgentTaskCanceled,
  applyAgentTaskEnqueued,
  applyAgentTaskQuestionAsked,
  applyAgentTaskRunCancelAck,
  applyAgentTaskRunCancelRequest,
  applyAgentTaskRunClaim,
  applyAgentTaskRunComplete,
  applyAgentTaskRunCompleted,
  applyAgentTaskRunDispatched,
  applyAgentTaskRunFailed,
  applyAgentTaskRunFailure,
  applyAgentTaskRunQueued,
  applyAgentTaskRunStart,
  applyAgentTaskRunStarted,
  applyAgentTaskRunCancelled,
  agentTaskRunAgentSessionId,
  buildAgentTaskRunPrompt,
  canClaimAgentTaskRun,
  isAgentTaskClosed,
  isAgentTaskStatusGroup,
  isTaskRunnerOnline,
  normalizeAgentTaskContextRefs,
  normalizeTaskSourceFolders,
  parseTaskChanges,
  primaryTaskSourceFolder,
  reclaimExpiredAgentTaskRun,
  taskSourceFolderLabel,
  validateAgentTaskSelection,
  type AgentTask,
  type AgentTaskComment,
  type AgentTaskQuestion,
  type AgentTaskRun,
  type TaskRunner,
} from './tasks.js';

function runner(overrides: Partial<TaskRunner> = {}): TaskRunner {
  return {
    id: 'atrt_1',
    project_id: 'project-1',
    device_id: 'device-1',
    device_name: 'macbook',
    agent: 'claude',
    agent_version: '1.0.0',
    status: 'online',
    capabilities: {
      models: [{ id: 'sonnet', label: 'Sonnet', reasoning_efforts: ['low', 'high'] }],
      model_discovery: { source: 'probe', reason: null },
    },
    accepting_tasks: true,
    launch_profile: { command: null, arguments: [] },
    credential_key_id: 'key-1',
    agent_credential_key_id: 'agent-key-1',
    disconnected_at: null,
    max_concurrent_tasks: 1,
    wake_seq: 0,
    last_seen_at: 1_000,
    created_at: 1_000,
    updated_at: 1_000,
    ...overrides,
  };
}

function task(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: 'attk_1',
    project_id: 'project-1',
    prompt: 'Fix the failing test',
    attachments: [],
    context_refs: [],
    source_folders: [{ path: '/workspace/project', primary: true }],
    stage: 'queued',
    created_by_type: 'user',
    created_by_id: 'user-1',
    accepted_at: null,
    accepted_by_type: null,
    accepted_by_id: null,
    created_at: 1_000,
    updated_at: 1_000,
    ...overrides,
  };
}

function run(overrides: Partial<AgentTaskRun> = {}): AgentTaskRun {
  return {
    id: 'atrn_1',
    project_id: 'project-1',
    task_id: 'attk_1',
    runner_id: 'atrt_1',
    agent: 'claude',
    model: 'sonnet',
    reasoning_effort: 'high',
    prompt: 'Fix the failing test',
    resume_agent_session_id: null,
    agent_session_id: null,
    status: 'queued',
    attempts: 0,
    max_attempts: AGENT_TASK_MAX_ATTEMPTS,
    lease_expires_at: null,
    cancel_requested_at: null,
    dispatched_at: null,
    started_at: null,
    completed_at: null,
    failure_reason: null,
    result: null,
    created_at: 1_000,
    updated_at: 1_000,
    ...overrides,
  };
}

describe('task deliverables', () => {
  it('validates and totals workspace changes from a run result', () => {
    const changes = parseTaskChanges({
      cwd: '/tmp/workspace',
      files: [
        { path: 'src/a.ts', added: 3, deleted: 1, diff: '@@ -1 +1 @@\n-a\n+b' },
        { path: 'image.png', added: 0, deleted: 0, binary: true },
      ],
    });
    expect(changes).toEqual({
      cwd: '/tmp/workspace',
      files: [
        { path: 'src/a.ts', added: 3, deleted: 1, diff: '@@ -1 +1 @@\n-a\n+b' },
        { path: 'image.png', added: 0, deleted: 0, binary: true },
      ],
      total: 2,
      added: 3,
      deleted: 1,
    });
    expect(
      parseTaskChanges({ cwd: '/tmp', files: [{ path: '', added: 0, deleted: 0 }] }),
    ).toBeNull();
    expect(
      parseTaskChanges({ cwd: '/tmp', files: [{ path: 'a', added: -1, deleted: 0 }] }),
    ).toBeNull();
    expect(parseTaskChanges(null)).toBeNull();
  });

  it('keeps file-level changes recorded without line diffs', () => {
    expect(
      parseTaskChanges({
        cwd: '/tmp/workspace',
        files: [
          { path: 'brief.md', added: 0, deleted: 0, status: 'added', size: 2048 },
          { path: 'cover.png', added: 0, deleted: 0, status: 'modified', size: 4096 },
          { path: 'old.txt', added: 0, deleted: 0, status: 'deleted' },
        ],
        total: 3,
      }),
    ).toEqual({
      cwd: '/tmp/workspace',
      files: [
        { path: 'brief.md', added: 0, deleted: 0, status: 'added', size: 2048 },
        { path: 'cover.png', added: 0, deleted: 0, status: 'modified', size: 4096 },
        { path: 'old.txt', added: 0, deleted: 0, status: 'deleted' },
      ],
      total: 3,
      added: 0,
      deleted: 0,
    });
  });
});

describe('task runner liveness', () => {
  it('treats a runner as online only while its heartbeat is fresh', () => {
    const online = runner({ last_seen_at: 10_000 });
    expect(isTaskRunnerOnline(online, 10_000 + TASK_RUNNER_LIVENESS_TTL_MS)).toBe(true);
    expect(isTaskRunnerOnline(online, 10_001 + TASK_RUNNER_LIVENESS_TTL_MS)).toBe(false);
    expect(isTaskRunnerOnline(runner({ status: 'offline' }), 10_000)).toBe(false);
    expect(isTaskRunnerOnline(runner({ disconnected_at: 5_000 }), 10_000)).toBe(false);
  });
});

describe('claim eligibility', () => {
  it('requires queued work, the bound runner, liveness, and free capacity', () => {
    const now = 20_000;
    const online = runner({ last_seen_at: now });
    expect(canClaimAgentTaskRun({ run: run(), runner: online, activeRunCount: 0, now })).toBe(true);
    expect(canClaimAgentTaskRun({ run: run(), runner: online, activeRunCount: 1, now })).toBe(
      false,
    );
    expect(
      canClaimAgentTaskRun({
        run: run({ status: 'dispatched' }),
        runner: online,
        activeRunCount: 0,
        now,
      }),
    ).toBe(false);
    expect(
      canClaimAgentTaskRun({
        run: run({ runner_id: 'atrt_other' }),
        runner: online,
        activeRunCount: 0,
        now,
      }),
    ).toBe(false);
    expect(
      canClaimAgentTaskRun({
        run: run(),
        runner: runner({ last_seen_at: now - TASK_RUNNER_LIVENESS_TTL_MS - 1 }),
        activeRunCount: 0,
        now,
      }),
    ).toBe(false);
    expect(
      canClaimAgentTaskRun({
        run: run(),
        runner: runner({ accepting_tasks: false }),
        activeRunCount: 0,
        now,
      }),
    ).toBe(false);
    expect(
      canClaimAgentTaskRun({
        run: run(),
        runner: runner({ disconnected_at: now }),
        activeRunCount: 0,
        now,
      }),
    ).toBe(false);
  });
});

describe('task run state machine', () => {
  it('moves queued -> dispatched -> running -> completed', () => {
    const claimed = applyAgentTaskRunClaim(run(), 2_000, 60_000);
    expect(claimed).toMatchObject({
      status: 'dispatched',
      attempts: 1,
      dispatched_at: 2_000,
      lease_expires_at: 62_000,
    });
    const running = applyAgentTaskRunStart(claimed, 3_000);
    expect(running).toMatchObject({ status: 'running', started_at: 3_000, lease_expires_at: null });
    const completed = applyAgentTaskRunComplete(running, 4_000, { agent_session_id: 'session-1' });
    expect(completed).toMatchObject({
      status: 'completed',
      completed_at: 4_000,
      result: { agent_session_id: 'session-1' },
    });
  });

  it('requeues an expired lease while attempts remain and fails after the last attempt', () => {
    const expired = run({
      status: 'dispatched',
      attempts: 1,
      lease_expires_at: 5_000,
      dispatched_at: 1_000,
    });
    expect(reclaimExpiredAgentTaskRun(expired, 4_999)).toBeNull();
    expect(reclaimExpiredAgentTaskRun(expired, 5_000)).toMatchObject({
      status: 'queued',
      attempts: 1,
      lease_expires_at: null,
      dispatched_at: null,
    });
    const exhausted = run({
      status: 'dispatched',
      attempts: AGENT_TASK_MAX_ATTEMPTS,
      lease_expires_at: 5_000,
    });
    expect(reclaimExpiredAgentTaskRun(exhausted, 5_000)).toMatchObject({
      status: 'failed',
      failure_reason: 'lease_expired',
      completed_at: 5_000,
    });
    expect(reclaimExpiredAgentTaskRun(run({ status: 'running' }), 9_999)).toBeNull();
  });

  it('cancels queued runs immediately and defers running ones until acknowledged', () => {
    expect(applyAgentTaskRunCancelRequest(run(), 2_000)).toMatchObject({
      status: 'cancelled',
      cancel_requested_at: 2_000,
      completed_at: 2_000,
    });
    const running = run({ status: 'running', started_at: 1_500 });
    const requested = applyAgentTaskRunCancelRequest(running, 2_000);
    expect(requested).toMatchObject({ status: 'running', cancel_requested_at: 2_000 });
    expect(applyAgentTaskRunCancelAck(requested, 2_500)).toMatchObject({
      status: 'cancelled',
      completed_at: 2_500,
    });
    const terminal = run({ status: 'completed', completed_at: 1_800 });
    expect(applyAgentTaskRunCancelRequest(terminal, 2_000)).toBe(terminal);
  });

  it('records the failure reason and message', () => {
    const failed = applyAgentTaskRunFailure(
      run({ status: 'running' }),
      3_000,
      'agent_error',
      'boom',
    );
    expect(failed).toMatchObject({
      status: 'failed',
      failure_reason: 'agent_error',
      completed_at: 3_000,
      result: { error: 'boom' },
    });
  });
});

describe('task stage transitions', () => {
  it('moves a task from queued through working, review, and accepted', () => {
    const dispatched = applyAgentTaskRunDispatched(task(), 2_000);
    expect(dispatched.stage).toBe('working');
    const started = applyAgentTaskRunStarted(dispatched, 3_000);
    expect(started.stage).toBe('working');
    const review = applyAgentTaskRunCompleted(started, 4_000);
    expect(review.stage).toBe('review');
    const accepted = applyAgentTaskAccepted(review, 'user', 'user-1', 5_000);
    expect(accepted).toMatchObject({
      stage: 'accepted',
      accepted_at: 5_000,
      accepted_by_type: 'user',
      accepted_by_id: 'user-1',
    });
    expect(applyAgentTaskAccepted(started, 'user', 'user-1', 5_000)).toBeNull();
    expect(isAgentTaskClosed('accepted')).toBe(true);
    expect(isAgentTaskClosed('review')).toBe(false);
  });

  it('asks the team for a decision and resumes when enqueued again', () => {
    const working = applyAgentTaskRunDispatched(task(), 2_000);
    const failed = applyAgentTaskRunFailed(working, 3_000);
    expect(failed.stage).toBe('needs_input');
    expect(applyAgentTaskEnqueued(failed, 4_000)).toMatchObject({ stage: 'queued' });
    expect(applyAgentTaskRunQueued(working, 4_000)).toMatchObject({ stage: 'queued' });
    const asked = applyAgentTaskQuestionAsked(working, 3_500);
    expect(asked.stage).toBe('needs_input');
  });

  it('closes a task when canceled or its run is canceled, without reopening closed tasks', () => {
    expect(applyAgentTaskCanceled(task({ stage: 'review' }), 3_000)).toMatchObject({
      stage: 'canceled',
    });
    expect(applyAgentTaskRunCancelled(task({ stage: 'working' }), 3_000).stage).toBe('canceled');
    const accepted = task({ stage: 'accepted', accepted_at: 1_000 });
    expect(applyAgentTaskCanceled(accepted, 3_000)).toBe(accepted);
  });

  it('keeps the team thread in the prompt for follow-up runs', () => {
    const comments: AgentTaskComment[] = [
      {
        id: 'atcm_1',
        task_id: 'attk_1',
        kind: 'comment',
        author_type: 'user',
        author_id: 'user-2',
        body: 'The failure is timezone-specific.',
        attachments: [],
        reply_to_comment_id: null,
        created_at: 2_000,
      },
      {
        id: 'atcm_2',
        task_id: 'attk_1',
        kind: 'rejection',
        author_type: 'user',
        author_id: 'user-1',
        body: 'Add a regression test.',
        attachments: [],
        reply_to_comment_id: null,
        created_at: 5_000,
      },
    ];
    const questions: AgentTaskQuestion[] = [
      {
        id: 'atqu_1',
        task_id: 'attk_1',
        run_id: 'atrn_1',
        text: 'Which timezone should I reproduce with?',
        status: 'answered',
        asked_by_type: 'runner',
        asked_by_id: 'atrt_1',
        asked_at: 3_000,
        answer: 'UTC+8',
        answer_attachments: [],
        answered_by_type: 'user',
        answered_by_id: 'user-2',
        answered_at: 4_000,
      },
    ];
    expect(buildAgentTaskRunPrompt({ prompt: 'Fix it', comments: [], questions: [] })).toBe(
      'Fix it',
    );
    const prompt = buildAgentTaskRunPrompt({ prompt: 'Fix it', comments, questions });
    expect(prompt).toBe(
      [
        'Fix it',
        '',
        'Follow-up from the team (oldest first):',
        '- Team comment: The failure is timezone-specific.',
        '- Question: Which timezone should I reproduce with?',
        '- Team answer: UTC+8',
        '- Requested changes: Add a regression test.',
      ].join('\n'),
    );
  });

  it('states when a continuation could not reuse the previous agent session', () => {
    const prompt = buildAgentTaskRunPrompt({
      prompt: 'Write the brief',
      comments: [],
      questions: [],
      continuation: { kind: 'follow_up', progress: [], contextRestarted: true },
    });
    expect(prompt).toContain(
      'You are starting a new agent session. Use the task context provided here.',
    );
  });

  it('bounds a handoff without dropping the task goal or the current request', () => {
    const prompt = buildAgentTaskRunPrompt({
      prompt: 'Keep the original goal.',
      comments: [],
      questions: [],
      handoffReplies: [
        { at: 1, agent: 'claude', text: '旧'.repeat(16_000) },
        { at: 2, agent: 'codex', text: 'Latest finding.' },
      ],
      pendingComment: {
        id: 'pending',
        task_id: 'attk_1',
        kind: 'comment',
        author_type: 'user',
        author_id: 'user-1',
        body: 'Verify that finding.',
        attachments: [],
        reply_to_comment_id: null,
        created_at: 3,
      },
    });
    expect(prompt.startsWith('Keep the original goal.')).toBe(true);
    expect(prompt).toContain('[Some earlier context was omitted.]');
    expect(prompt).toContain('codex reply: Latest finding.');
    expect(prompt.endsWith('Current request:\n- Team comment: Verify that finding.')).toBe(true);
    expect(prompt.match(/Verify that finding\./g)).toHaveLength(1);
    expect(new TextEncoder().encode(prompt).length).toBeLessThan(25_000);
  });

  it('names attached images in the prompt, including image-only follow-ups', () => {
    const attachment = {
      id: 'atca_1',
      kind: 'image' as const,
      mime_type: 'image/png',
      size_bytes: 10,
      filename: 'screenshot.png',
    };
    const comments: AgentTaskComment[] = [
      {
        id: 'atcm_1',
        task_id: 'attk_1',
        kind: 'rejection',
        author_type: 'user',
        author_id: 'user-1',
        body: '',
        attachments: [attachment],
        reply_to_comment_id: null,
        created_at: 2_000,
      },
    ];
    const questions: AgentTaskQuestion[] = [
      {
        id: 'atqu_1',
        task_id: 'attk_1',
        run_id: 'atrn_1',
        text: 'Which layout?',
        status: 'answered',
        asked_by_type: 'runner',
        asked_by_id: 'atrt_1',
        asked_at: 1_000,
        answer: '',
        answer_attachments: [attachment],
        answered_by_type: 'user',
        answered_by_id: 'user-2',
        answered_at: 3_000,
      },
    ];
    const prompt = buildAgentTaskRunPrompt({ prompt: 'Fix it', comments, questions });
    expect(prompt).toBe(
      [
        'Fix it',
        '',
        'Follow-up from the team (oldest first):',
        '- Question: Which layout?',
        '- Requested changes: [attached image: screenshot.png]',
        '- Team answer: [attached image: screenshot.png]',
      ].join('\n'),
    );
  });
});

describe('run session ids', () => {
  it('prefers the structured session id and falls back to the run result', () => {
    expect(
      agentTaskRunAgentSessionId(
        run({ agent_session_id: 'sess-live', result: { agent_session_id: 'sess-old' } }),
      ),
    ).toBe('sess-live');
    expect(agentTaskRunAgentSessionId(run({ result: { agent_session_id: ' sess-9 ' } }))).toBe(
      'sess-9',
    );
    expect(agentTaskRunAgentSessionId(run({ result: { agent_session_id: '' } }))).toBeNull();
    expect(agentTaskRunAgentSessionId(run({ result: { text: 'done' } }))).toBeNull();
    expect(agentTaskRunAgentSessionId(null)).toBeNull();
  });

  it('keeps the session id across complete, fail, and cancel transitions', () => {
    const active = run({ status: 'running', agent_session_id: 'sess-active' });
    expect(applyAgentTaskRunComplete(active, 2_000, { text: 'ok' }).agent_session_id).toBe(
      'sess-active',
    );
    expect(
      applyAgentTaskRunComplete(active, 2_000, { agent_session_id: 'sess-end' }).agent_session_id,
    ).toBe('sess-end');
    expect(
      applyAgentTaskRunCancelAck(run({ status: 'running' }), 2_000, {
        agent_session_id: 'sess-cancel',
      }).agent_session_id,
    ).toBe('sess-cancel');
  });
});

describe('task input normalization', () => {
  it('keeps valid context refs, de-duplicates, and drops invalid entries', () => {
    expect(
      normalizeAgentTaskContextRefs([
        { kind: 'session', id: 'sess-1', label: 'Login trace' },
        { kind: 'session', id: 'sess-1' },
        { kind: 'trace', id: '  trace-1 ' },
        { kind: 'unknown', id: 'x' },
        { kind: 'session', id: '' },
        null,
      ]),
    ).toEqual([{ kind: 'session', id: 'sess-1', label: 'Login trace' }]);
    expect(normalizeAgentTaskContextRefs('nope')).toEqual([]);
  });

  it('normalizes source folders with exactly one primary folder', () => {
    expect(
      normalizeTaskSourceFolders([
        { path: ' /workspace/project ', primary: false },
        { path: '/workspace/dun-1', primary: true },
      ]),
    ).toEqual([
      { path: '/workspace/project', primary: false },
      { path: '/workspace/dun-1', primary: true },
    ]);
    expect(normalizeTaskSourceFolders([{ path: '/workspace/project' }])).toEqual([
      { path: '/workspace/project', primary: true },
    ]);
    expect(
      normalizeTaskSourceFolders([
        { path: '/a', primary: true },
        { path: '/b', primary: true },
      ]),
    ).toBeNull();
    expect(normalizeTaskSourceFolders([{ path: '/a' }, { path: '/a' }])).toBeNull();
    expect(normalizeTaskSourceFolders([])).toBeNull();
    expect(normalizeTaskSourceFolders([{ path: '   ' }])).toBeNull();
    expect(normalizeTaskSourceFolders('nope')).toBeNull();
    expect(
      primaryTaskSourceFolder([
        { path: '/a', primary: false },
        { path: '/b', primary: true },
      ]),
    ).toEqual({ path: '/b', primary: true });
    expect(primaryTaskSourceFolder([{ path: '/a', primary: false }])).toEqual({
      path: '/a',
      primary: false,
    });
    expect(taskSourceFolderLabel('/workspace/project/')).toBe('project');
    expect(taskSourceFolderLabel('/')).toBe('/');
  });

  it('validates the model and reasoning effort against runner capabilities', () => {
    const rt = runner();
    expect(validateAgentTaskSelection(rt, { model: null, reasoningEffort: null })).toBeNull();
    expect(validateAgentTaskSelection(rt, { model: 'sonnet', reasoningEffort: 'high' })).toBeNull();
    expect(
      validateAgentTaskSelection(rt, { model: 'sonnet', reasoningEffort: 'extreme' }),
    ).toContain('not supported');
    expect(validateAgentTaskSelection(rt, { model: 'other', reasoningEffort: null })).toContain(
      'not offered',
    );
    expect(validateAgentTaskSelection(rt, { model: null, reasoningEffort: 'high' })).toContain(
      'requires a model',
    );
  });
});

describe('task list ordering and cursor', () => {
  it('ranks attention stages before live work and closed tasks', () => {
    expect(agentTaskListRank('needs_input')).toBeLessThan(agentTaskListRank('review'));
    expect(agentTaskListRank('review')).toBeLessThan(agentTaskListRank('working'));
    expect(agentTaskListRank('working')).toBeLessThan(agentTaskListRank('queued'));
    expect(agentTaskListRank('queued')).toBeLessThan(agentTaskListRank('accepted'));
    expect(agentTaskListRank('accepted')).toBe(agentTaskListRank('canceled'));
  });

  it('round-trips list cursors and rejects malformed values', () => {
    const cursor = { rank: 1, updatedAt: 1_700_000_000_000, id: 'attk_abc123' };
    const encoded = encodeAgentTaskListCursor(cursor);
    expect(decodeAgentTaskListCursor(encoded)).toEqual(cursor);
    expect(decodeAgentTaskListCursor('nope')).toBeNull();
    expect(decodeAgentTaskListCursor('1.abc.id')).toBeNull();
    expect(decodeAgentTaskListCursor('1.1')).toBeNull();
  });

  it('clears a previous acceptance when a new run is queued', () => {
    const task: AgentTask = {
      id: 'attk_1',
      project_id: 'project-1',
      prompt: 'Ship it',
      attachments: [],
      context_refs: [],
      source_folders: [],
      stage: 'accepted',
      created_by_type: 'user',
      created_by_id: 'user-1',
      accepted_at: 100,
      accepted_by_type: 'user',
      accepted_by_id: 'user-1',
      created_at: 1,
      updated_at: 100,
    };
    expect(applyAgentTaskEnqueued(task, 200)).toMatchObject({
      stage: 'queued',
      accepted_at: null,
      accepted_by_type: null,
      accepted_by_id: null,
      updated_at: 200,
    });
  });
});

describe('task status groups', () => {
  it('rolls every stage into exactly one coarse status group', () => {
    const grouped = AGENT_TASK_STATUS_GROUPS.flatMap(
      (group) => AGENT_TASK_STATUS_GROUP_STAGES[group],
    );
    expect([...grouped].sort()).toEqual([...AGENT_TASK_STAGES].sort());
    for (const stage of AGENT_TASK_STAGES) {
      const group = agentTaskStatusGroup(stage);
      expect(AGENT_TASK_STATUS_GROUP_STAGES[group]).toContain(stage);
    }
    expect(agentTaskStatusGroup('queued')).toBe('queued');
    expect(agentTaskStatusGroup('working')).toBe('in_progress');
    expect(agentTaskStatusGroup('accepted')).toBe('closed');
    expect(agentTaskStatusGroup('canceled')).toBe('closed');
    expect(isAgentTaskStatusGroup('in_progress')).toBe(true);
    expect(isAgentTaskStatusGroup('working')).toBe(false);
    expect(isAgentTaskStatusGroup(null)).toBe(false);
  });
});
