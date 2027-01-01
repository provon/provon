import { fnv1a64BigInt } from 'fnv1a-64';
import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import type {
  AgentTaskMessageKind,
  AgentTaskRunStatus,
  AgentTaskStage,
  TaskRunnerCapabilities,
  TaskRunnerStatus,
  TaskSourceFolder,
} from '@provon/tasks/tasks';
import {
  genAISemanticsFromAttributes,
  type AttributeValue,
  type JsonValue,
  type OTelSpan,
} from '@provon/telemetry-schema';
import {
  TASK_ID_ATTRIBUTE,
  TASK_RUN_ID_ATTRIBUTE,
} from '@provon/observability/trace/task-telemetry';
import { HOUR_MS, TEST_ACCOUNT_ID, USERS, type TasksSeedResult } from './seed-data.js';

/**
 * Deterministic derived ids for demo seeds. Each id is a fixed four-letter
 * business prefix plus a 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing so part
 * boundaries stay unforgeable and the same input always reproduces the id.
 * This stays next to the responsible seed file rather than becoming a shared
 * seed toolkit or a wrapper exposed to production packages.
 */
function seedHashId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}

const MINUTE_MS = 60_000;

type TaskRow = typeof metaSchema.agentTasks.$inferInsert;
type RunRow = typeof metaSchema.agentTaskRuns.$inferInsert;
type MessageRow = typeof metaSchema.agentTaskMessages.$inferInsert;
type CommentRow = typeof metaSchema.agentTaskComments.$inferInsert;
type QuestionRow = typeof metaSchema.agentTaskQuestions.$inferInsert;

interface SeedMessage {
  seq: number;
  kind: AgentTaskMessageKind;
  payload: Record<string, unknown>;
  at: number;
}

const WEB_FOLDER = '/workspace/acme-web';
const API_FOLDER = '/workspace/acme-api';

const COMMITS = {
  checkoutBase: 'a1c4e8f2b3d94f6a8c0e2d4b6f8a1c3e5d7b9f02',
  checkoutRoundOne: 'b7d2e9c1f0a34b56c78d9e0f1a2b3c4d5e6f7081',
  checkoutRoundTwo: '9f3b2c1d4e5f60718293a4b5c6d7e8f901234567',
  sessionRefreshBase: 'c3f1a2b4d5e6f708192a3b4c5d6e7f8091a2b3c4',
  sessionRefreshHead: '4b7c1e2a9f3d8c6b5a4e3f2d1c0b9a8f7e6d5c4b',
} as const;

const CHECKOUT_TOTALS_BEFORE = `export function cartTotal(items: CartItem[]): number {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function roundToCurrency(amount: number, currency: string): number {
  return Math.round(amount * 100) / 100;
}`;

const CHECKOUT_TOTALS_AFTER = `export function cartTotal(items: CartItem[]): number {
  return items.reduce((sum, item) => {
    const lineTotal = roundToCurrency(item.price * item.quantity, item.currency);
    return sum + lineTotal;
  }, 0);
}

export function roundToCurrency(amount: number, currency: string): number {
  const digits = currencyMinorDigits(currency);
  const factor = 10 ** digits;
  return Math.round(amount * factor) / factor;
}

export function currencyMinorDigits(currency: string): number {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits ?? 2;
}`;

const CHECKOUT_TOTALS_READ = `<path>${WEB_FOLDER}/src/checkout/totals.ts</path>
<type>file</type>
<content>
1: export interface CartItem {
2:   price: number;
3:   quantity: number;
4:   currency: string;
5: }
6: 
7: export function cartTotal(items: CartItem[]): number {
8:   return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
9: }
10: 
11: export function roundToCurrency(amount: number, currency: string): number {
12:   return Math.round(amount * 100) / 100;
13: }
(End of file - total 12 lines)
</content>`;

const CHECKOUT_TEST_DIFF = `@@ -0,0 +1,14 @@
+import { describe, expect, it } from 'vitest';
+import { cartTotal } from './totals.js';
+
+describe('cartTotal', () => {
+  it('rounds each line item before summing a mixed-currency cart', () => {
+    const total = cartTotal([
+      { price: 19.995, quantity: 1, currency: 'USD' },
+      { price: 4.995, quantity: 1, currency: 'EUR' },
+    ]);
+
+    expect(total).toBe(24.99);
+  });
+});`;

const CHECKOUT_ROUND_ONE_DIFF = `@@ -7,6 +7,9 @@
 export function cartTotal(items: CartItem[]): number {
-  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
+  return items.reduce((sum, item) => {
+    const lineTotal = roundToCurrency(item.price * item.quantity, item.currency);
+    return sum + lineTotal;
+  }, 0);
 }`;

const CHECKOUT_ROUND_TWO_DIFF = `@@ -11,3 +11,11 @@
 export function roundToCurrency(amount: number, currency: string): number {
-  return Math.round(amount * 100) / 100;
+  const digits = currencyMinorDigits(currency);
+  const factor = 10 ** digits;
+  return Math.round(amount * factor) / factor;
 }
+
+export function currencyMinorDigits(currency: string): number {
+  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
+    .maximumFractionDigits ?? 2;
+}`;

const RELEASE_CHECKLIST_DIFF = `@@ -0,0 +1,12 @@
+# Web workspace release checklist
+
+1. Run \`pnpm lint\`, \`pnpm typecheck\`, and \`pnpm test\`.
+2. Apply pending database migrations in staging and verify rollback.
+3. Deploy the API before the Workbench host.
+4. Smoke-test sign-in, task dispatch, and billing export.
+5. Record the release commit and rollback owner in the release ticket.`;

/**
 * Seeds the project's task workspace so the Tasks views show every stage:
 * queued work, an active run, a failed push that needs a person, an open
 * question, work waiting for review, accepted work, and a canceled task.
 */
export interface SeededTasks {
  result: TasksSeedResult;
  /** Agent-session traces synced to telemetry for the seeded task runs. */
  spans: OTelSpan[];
}

export async function seedTasks(
  metaDb: MetaDb,
  organizationId: string,
  projectId: string,
  anchorMs: number,
): Promise<SeededTasks> {
  const id = (prefix: string, key: string): string => seedHashId(prefix, [projectId, key]);

  const webFolders: TaskSourceFolder[] = [{ path: WEB_FOLDER, primary: true }];
  const studioFolders: TaskSourceFolder[] = [{ path: API_FOLDER, primary: true }];
  const macbookRunnerId = id('atrt', 'runner:macbook');
  const studioRunnerId = id('atrt', 'runner:studio');

  const claudeCapabilities: TaskRunnerCapabilities = {
    models: [
      { id: 'sonnet', label: 'Sonnet', reasoning_efforts: [] },
      { id: 'opus', label: 'Opus', reasoning_efforts: [] },
      { id: 'haiku', label: 'Haiku', reasoning_efforts: [] },
    ],
    session_resume: true,
    model_discovery: { source: 'probe', reason: null },
  };
  const codexCapabilities: TaskRunnerCapabilities = {
    models: [
      {
        id: 'gpt-5.1-codex',
        label: 'GPT-5.1 Codex',
        reasoning_efforts: ['low', 'medium', 'high'],
      },
      {
        id: 'gpt-5.1-codex-mini',
        label: 'GPT-5.1 Codex Mini',
        reasoning_efforts: ['low', 'medium'],
      },
    ],
    model_discovery: { source: 'probe', reason: null },
  };

  const runners: Array<{
    deviceId: string;
    deviceName: string;
    agent: string;
    agentVersion: string;
    status: TaskRunnerStatus;
    capabilities: TaskRunnerCapabilities;
    acceptingTasks: boolean;
    launchProfile: { command: string | null; arguments: string[] };
    credentialKeyId: string;
    agentCredentialKeyId: string | null;
    disconnectedAt: number | null;
    maxConcurrentTasks: number;
    wakeSeq: number;
    lastSeenAt: number;
    createdAt: number;
    updatedAt: number;
  }> = [
    {
      deviceId: 'demo-macbook-web',
      deviceName: "Alex's MacBook Pro",
      agent: 'claude-code',
      agentVersion: '2.1.14',
      status: 'online',
      capabilities: claudeCapabilities,
      acceptingTasks: true,
      launchProfile: { command: null, arguments: [] },
      credentialKeyId: id('auak', 'runner-credential:macbook'),
      agentCredentialKeyId: id('auak', 'agent-credential:macbook'),
      disconnectedAt: null,
      maxConcurrentTasks: 1,
      wakeSeq: 8,
      lastSeenAt: anchorMs,
      createdAt: anchorMs - 6 * 24 * HOUR_MS,
      updatedAt: anchorMs,
    },
    {
      deviceId: 'demo-build-studio',
      deviceName: 'Build Studio',
      agent: 'codex',
      agentVersion: '0.48.2',
      status: 'offline',
      capabilities: codexCapabilities,
      acceptingTasks: true,
      launchProfile: { command: null, arguments: [] },
      credentialKeyId: id('auak', 'runner-credential:studio'),
      agentCredentialKeyId: id('auak', 'agent-credential:studio'),
      disconnectedAt: null,
      maxConcurrentTasks: 2,
      wakeSeq: 3,
      lastSeenAt: anchorMs - 3 * HOUR_MS,
      createdAt: anchorMs - 5 * 24 * HOUR_MS,
      updatedAt: anchorMs - 3 * HOUR_MS,
    },
  ];

  await metaDb.insert(metaSchema.taskRunners).values(
    runners.map((runner, index) => ({
      organizationId,
      id: index === 0 ? macbookRunnerId : studioRunnerId,
      ...runner,
    })),
  );
  await metaDb.insert(metaSchema.projectTaskSourceFolders).values([
    {
      projectId,
      deviceId: 'demo-macbook-web',
      folders: webFolders,
      updatedAt: anchorMs - 6 * 24 * HOUR_MS,
    },
    {
      projectId,
      deviceId: 'demo-build-studio',
      folders: studioFolders,
      updatedAt: anchorMs - 5 * 24 * HOUR_MS,
    },
  ]);

  const taskRows: TaskRow[] = [];
  const runRows: RunRow[] = [];
  const messageRows: MessageRow[] = [];
  const commentRows: CommentRow[] = [];
  const questionRows: QuestionRow[] = [];
  const traceSeeds: TaskTraceSeed[] = [];
  let messageCount = 0;

  const addRun = (taskId: string, run: RunRow, messages: readonly SeedMessage[]): void => {
    let agentSessionId: string | null = null;
    if (messages.length > 0) {
      const recordedValue = run.result?.['agent_session_id'];
      const recorded = typeof recordedValue === 'string' ? recordedValue.trim() : '';
      agentSessionId =
        run.agentSessionId ||
        recorded ||
        run.resumeAgentSessionId ||
        id('atsn', `session:${run.id}`);
      run.agentSessionId = agentSessionId;
      const terminal =
        run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';
      if (terminal && run.result && typeof run.result === 'object') {
        run.result = { ...run.result, agent_session_id: agentSessionId };
      }
      traceSeeds.push({
        taskId,
        runId: String(run.id),
        agent: String(run.agent ?? ''),
        model: typeof run.model === 'string' ? run.model : null,
        prompt: String(run.prompt ?? ''),
        status: String(run.status ?? 'completed'),
        startedAt: Number(run.startedAt ?? run.createdAt ?? anchorMs),
        completedAt: run.completedAt === null ? null : Number(run.completedAt ?? anchorMs),
        agentSessionId,
        messages,
      });
    }
    runRows.push(run);
    for (const message of messages) {
      const payload =
        message.kind === 'session' &&
        agentSessionId &&
        typeof message.payload['agent_session_id'] !== 'string'
          ? { ...message.payload, agent_session_id: agentSessionId }
          : message.payload;
      messageRows.push({
        projectId,
        id: id('atms', `${run.id}:${message.seq}`),
        taskId,
        runId: run.id,
        seq: message.seq,
        kind: message.kind,
        payload,
        createdAt: message.at,
      });
      messageCount += 1;
    }
  };

  // --- In review: checkout rounding fix with two runs --------------------------

  const checkoutPrompt =
    'Fix the checkout total rounding bug for multi-currency carts and add a regression test.';
  const checkoutTaskId = id('attk', 'checkout-rounding');
  const checkoutRunOneId = id('atrn', 'checkout-rounding:run-1');
  const checkoutRunTwoId = id('atrn', 'checkout-rounding:run-2');
  const checkoutAgentSessionId = id('atsn', 'checkout-rounding:session');
  const checkoutReviewFeedback =
    'Please also cover zero-decimal currencies like JPY before this ships — the rounding helper assumes two fraction digits.';
  const checkoutFollowUpPrompt = `${checkoutPrompt}\n\nFollow-up from the team (oldest first):\n- Requested changes: ${checkoutReviewFeedback}`;
  const checkoutCreatedAt = anchorMs - 6 * HOUR_MS;
  const checkoutRunOneStartedAt = checkoutCreatedAt + 15_000;
  const checkoutRunOneCompletedAt = anchorMs - 5 * HOUR_MS - 10 * MINUTE_MS;
  const checkoutRunTwoCreatedAt = anchorMs - 4 * HOUR_MS - 25 * MINUTE_MS;
  const checkoutRunTwoStartedAt = checkoutRunTwoCreatedAt + 15_000;
  const checkoutRunTwoCompletedAt = anchorMs - 50 * MINUTE_MS;

  taskRows.push({
    projectId,
    id: checkoutTaskId,
    prompt: checkoutPrompt,
    contextRefs: [],
    sourceFolders: webFolders,
    stage: 'review',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: checkoutCreatedAt,
    updatedAt: anchorMs - 45 * MINUTE_MS,
  });

  addRun(
    checkoutTaskId,
    {
      projectId,
      id: checkoutRunOneId,
      taskId: checkoutTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'sonnet',
      reasoningEffort: null,
      prompt: checkoutPrompt,
      agentSessionId: checkoutAgentSessionId,
      resumeAgentSessionId: null,
      status: 'completed',
      attempts: 1,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: checkoutCreatedAt + 5_000,
      startedAt: checkoutRunOneStartedAt,
      completedAt: checkoutRunOneCompletedAt,
      failureReason: null,
      result: {
        text: 'Rounded each line item to the currency minor unit before summing, so mixed-currency carts no longer drift by a cent. Added a USD/EUR regression test.',
        duration_ms: checkoutRunOneCompletedAt - checkoutRunOneStartedAt,
        base_commit: COMMITS.checkoutBase,
        head_commit: COMMITS.checkoutRoundOne,
        changes: {
          cwd: WEB_FOLDER,
          files: [
            {
              path: 'src/checkout/totals.ts',
              added: 14,
              deleted: 5,
              diff: CHECKOUT_ROUND_ONE_DIFF,
            },
            {
              path: 'src/checkout/totals.test.ts',
              added: 36,
              deleted: 0,
              diff: CHECKOUT_TEST_DIFF,
            },
          ],
          total: 2,
          added: 50,
          deleted: 5,
        },
      },
      createdAt: checkoutCreatedAt,
      updatedAt: checkoutRunOneCompletedAt,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: WEB_FOLDER },
        at: checkoutRunOneStartedAt,
      },
      {
        seq: 2,
        kind: 'thinking',
        payload: {
          text: 'Let me inspect how checkout totals are computed before changing the rounding.',
        },
        at: checkoutRunOneStartedAt + 4_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_totals_read',
          name: 'Read',
          input: { file_path: `${WEB_FOLDER}/src/checkout/totals.ts` },
        },
        at: checkoutRunOneStartedAt + 8_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: { call_id: 'call_totals_read', name: 'Read', content: CHECKOUT_TOTALS_READ },
        at: checkoutRunOneStartedAt + 12_000,
      },
      {
        seq: 5,
        kind: 'tool_call',
        payload: {
          call_id: 'call_totals_edit',
          name: 'Edit',
          input: {
            file_path: `${WEB_FOLDER}/src/checkout/totals.ts`,
            old_string: 'return items.reduce((sum, item) => sum + item.price * item.quantity, 0);',
            new_string:
              'return items.reduce((sum, item) => {\n    const lineTotal = roundToCurrency(item.price * item.quantity, item.currency);\n    return sum + lineTotal;\n  }, 0);',
          },
        },
        at: checkoutRunOneStartedAt + 16_000,
      },
      {
        seq: 6,
        kind: 'tool_result',
        payload: {
          call_id: 'call_totals_edit',
          name: 'Edit',
          content: 'Updated src/checkout/totals.ts',
        },
        at: checkoutRunOneStartedAt + 20_000,
      },
      {
        seq: 7,
        kind: 'tool_call',
        payload: {
          call_id: 'call_totals_test',
          name: 'Bash',
          input: {
            command: 'pnpm vitest run src/checkout/totals.test.ts',
            description: 'Run checkout totals tests',
          },
        },
        at: checkoutRunOneStartedAt + 24_000,
      },
      {
        seq: 8,
        kind: 'tool_result',
        payload: {
          call_id: 'call_totals_test',
          content:
            '✓ src/checkout/totals.test.ts (11 tests) 142ms\n\n Test Files  1 passed (1)\n      Tests  11 passed (11)',
          exit_code: 0,
        },
        at: checkoutRunOneStartedAt + 30_000,
      },
      {
        seq: 9,
        kind: 'text',
        payload: {
          text: 'Rounded each line item to the currency minor unit before summing and added a regression test. All 11 checkout tests pass.',
        },
        at: checkoutRunOneStartedAt + 34_000,
      },
      {
        seq: 10,
        kind: 'usage',
        payload: { input_tokens: 48210, output_tokens: 3120, cache_read_tokens: 12000 },
        at: checkoutRunOneStartedAt + 35_000,
      },
    ],
  );

  commentRows.push({
    projectId,
    id: id('atcm', 'checkout-rounding:rejection'),
    taskId: checkoutTaskId,
    kind: 'rejection',
    authorType: 'user',
    authorId: USERS[0]!.id,
    body: checkoutReviewFeedback,
    createdAt: anchorMs - 4 * HOUR_MS - 30 * MINUTE_MS,
  });

  addRun(
    checkoutTaskId,
    {
      projectId,
      id: checkoutRunTwoId,
      taskId: checkoutTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'sonnet',
      reasoningEffort: null,
      prompt: checkoutFollowUpPrompt,
      agentSessionId: checkoutAgentSessionId,
      resumeAgentSessionId: checkoutAgentSessionId,
      status: 'completed',
      attempts: 1,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: checkoutRunTwoCreatedAt + 5_000,
      startedAt: checkoutRunTwoStartedAt,
      completedAt: checkoutRunTwoCompletedAt,
      failureReason: null,
      result: {
        text: 'Added zero-decimal currency handling using Intl.NumberFormat minor-unit digits and a JPY regression case. All 14 checkout tests pass.',
        duration_ms: checkoutRunTwoCompletedAt - checkoutRunTwoStartedAt,
        base_commit: COMMITS.checkoutBase,
        head_commit: COMMITS.checkoutRoundTwo,
        changes: {
          cwd: WEB_FOLDER,
          files: [
            {
              path: 'src/checkout/totals.ts',
              added: 9,
              deleted: 3,
              diff: CHECKOUT_ROUND_TWO_DIFF,
            },
            {
              path: 'src/checkout/totals.test.ts',
              added: 24,
              deleted: 0,
              diff: CHECKOUT_TEST_DIFF,
            },
          ],
          total: 2,
          added: 33,
          deleted: 3,
        },
      },
      createdAt: checkoutRunTwoCreatedAt,
      updatedAt: checkoutRunTwoCompletedAt,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: WEB_FOLDER },
        at: checkoutRunTwoStartedAt,
      },
      {
        seq: 2,
        kind: 'thinking',
        payload: {
          text: 'The reviewer wants zero-decimal currencies covered. Let me find where currency precision is assumed.',
        },
        at: checkoutRunTwoStartedAt + 4_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_currency_grep',
          name: 'Grep',
          input: { pattern: 'roundToCurrency|currency', path: 'src/checkout' },
        },
        at: checkoutRunTwoStartedAt + 8_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: {
          call_id: 'call_currency_grep',
          name: 'Grep',
          content:
            'src/checkout/totals.ts:11:export function roundToCurrency(amount: number, currency: string): number {\nsrc/checkout/totals.ts:12:  return Math.round(amount * 100) / 100;',
        },
        at: checkoutRunTwoStartedAt + 12_000,
      },
      {
        seq: 5,
        kind: 'tool_call',
        payload: {
          call_id: 'call_totals_edit_two',
          name: 'Edit',
          input: {
            file_path: `${WEB_FOLDER}/src/checkout/totals.ts`,
            old_string: CHECKOUT_TOTALS_BEFORE,
            new_string: CHECKOUT_TOTALS_AFTER,
          },
        },
        at: checkoutRunTwoStartedAt + 16_000,
      },
      {
        seq: 6,
        kind: 'tool_result',
        payload: {
          call_id: 'call_totals_edit_two',
          name: 'Edit',
          content: 'Updated src/checkout/totals.ts',
        },
        at: checkoutRunTwoStartedAt + 20_000,
      },
      {
        seq: 7,
        kind: 'tool_call',
        payload: {
          call_id: 'call_totals_test_two',
          name: 'Bash',
          input: {
            command: 'pnpm vitest run src/checkout/totals.test.ts',
            description: 'Run checkout totals tests',
          },
        },
        at: checkoutRunTwoStartedAt + 24_000,
      },
      {
        seq: 8,
        kind: 'tool_result',
        payload: {
          call_id: 'call_totals_test_two',
          content:
            '✓ src/checkout/totals.test.ts (14 tests) 168ms\n\n Test Files  1 passed (1)\n      Tests  14 passed (14)',
          exit_code: 0,
        },
        at: checkoutRunTwoStartedAt + 30_000,
      },
      {
        seq: 9,
        kind: 'text',
        payload: {
          text: 'Added zero-decimal currency handling with `Intl.NumberFormat` minor-unit digits and a JPY regression case. All 14 checkout tests pass.',
        },
        at: checkoutRunTwoStartedAt + 34_000,
      },
      {
        seq: 10,
        kind: 'usage',
        payload: { input_tokens: 51980, output_tokens: 2840, cache_read_tokens: 22400 },
        at: checkoutRunTwoStartedAt + 35_000,
      },
    ],
  );

  // --- Inbox: Git rejected the push credentials ----------------------------

  const pushPrompt = 'Fix the flaky session refresh test and open a pull request.';
  const pushTaskId = id('attk', 'session-refresh-push');
  const pushRunId = id('atrn', 'session-refresh-push:run-1');
  const pushCreatedAt = anchorMs - 3 * HOUR_MS;
  const pushRunStartedAt = pushCreatedAt + 15_000;
  const pushRunFailedAt = anchorMs - 25 * MINUTE_MS;

  taskRows.push({
    projectId,
    id: pushTaskId,
    prompt: pushPrompt,
    contextRefs: [],
    sourceFolders: webFolders,
    stage: 'needs_input' satisfies AgentTaskStage,
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: pushCreatedAt,
    updatedAt: pushRunFailedAt,
  });
  addRun(
    pushTaskId,
    {
      projectId,
      id: pushRunId,
      taskId: pushTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'sonnet',
      reasoningEffort: null,
      prompt: pushPrompt,
      resumeAgentSessionId: null,
      status: 'failed' satisfies AgentTaskRunStatus,
      attempts: 1,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: pushCreatedAt + 5_000,
      startedAt: pushRunStartedAt,
      completedAt: pushRunFailedAt,
      failureReason: 'git_push_authentication',
      result: {
        error: "fatal: Authentication failed for 'https://github.com/acme/web.git'",
        duration_ms: pushRunFailedAt - pushRunStartedAt,
        base_commit: COMMITS.sessionRefreshBase,
        head_commit: COMMITS.sessionRefreshHead,
      },
      createdAt: pushCreatedAt,
      updatedAt: pushRunFailedAt,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: WEB_FOLDER },
        at: pushRunStartedAt,
      },
      {
        seq: 2,
        kind: 'thinking',
        payload: {
          text: 'The refresh test fails only when the clock is frozen. I will make the refresh window explicit in the test.',
        },
        at: pushRunStartedAt + 4_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_refresh_test',
          name: 'Bash',
          input: {
            command: 'pnpm vitest run src/session/refresh.test.ts',
            description: 'Reproduce the flaky session refresh test',
          },
        },
        at: pushRunStartedAt + 8_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: {
          call_id: 'call_refresh_test',
          content:
            '✗ refreshes an expired session token (1 failed | 3 passed)\nAssertionError: expected false to be true',
          exit_code: 1,
          is_error: true,
        },
        at: pushRunStartedAt + 14_000,
      },
      {
        seq: 5,
        kind: 'tool_call',
        payload: {
          call_id: 'call_refresh_edit',
          name: 'Edit',
          input: {
            file_path: `${WEB_FOLDER}/src/session/refresh.test.ts`,
            old_string: 'vi.setSystemTime(Date.now());',
            new_string: "vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));",
          },
        },
        at: pushRunStartedAt + 18_000,
      },
      {
        seq: 6,
        kind: 'tool_result',
        payload: {
          call_id: 'call_refresh_edit',
          name: 'Edit',
          content: 'Updated src/session/refresh.test.ts',
        },
        at: pushRunStartedAt + 22_000,
      },
      {
        seq: 7,
        kind: 'tool_call',
        payload: {
          call_id: 'call_refresh_commit',
          name: 'Bash',
          input: {
            command: 'git commit -am "Fix flaky session refresh test"',
            description: 'Commit the fix locally',
          },
        },
        at: pushRunStartedAt + 26_000,
      },
      {
        seq: 8,
        kind: 'tool_result',
        payload: {
          call_id: 'call_refresh_commit',
          content: `[fix/session-refresh ${COMMITS.sessionRefreshHead.slice(0, 7)}] Fix flaky session refresh test\n 1 file changed, 2 insertions(+), 2 deletions(-)`,
          exit_code: 0,
        },
        at: pushRunStartedAt + 30_000,
      },
      {
        seq: 9,
        kind: 'tool_call',
        payload: {
          call_id: 'call_refresh_push',
          name: 'Bash',
          input: {
            command: 'git push -u origin fix/session-refresh',
            description: 'Push the fix and open a pull request',
          },
        },
        at: pushRunStartedAt + 34_000,
      },
      {
        seq: 10,
        kind: 'tool_result',
        payload: {
          call_id: 'call_refresh_push',
          content:
            "remote: Permission to acme/web.git denied to alex-morgan.\nfatal: unable to access 'https://github.com/acme/web.git/': The requested URL returned error: 403",
          exit_code: 128,
          is_error: true,
        },
        at: pushRunStartedAt + 40_000,
      },
      {
        seq: 11,
        kind: 'text',
        payload: {
          text: `The fix is committed locally at ${COMMITS.sessionRefreshHead.slice(0, 7)}, but the push was rejected because the GitHub credentials on this machine have expired.`,
        },
        at: pushRunStartedAt + 44_000,
      },
      {
        seq: 12,
        kind: 'usage',
        payload: { input_tokens: 36420, output_tokens: 1980, cache_read_tokens: 8200 },
        at: pushRunStartedAt + 45_000,
      },
    ],
  );

  // --- Inbox: the agent asked a question ----------------------------------

  const questionPrompt =
    'Migrate the project settings page to the new form components. Ask before changing the saved route structure.';
  const questionTaskId = id('attk', 'settings-route-question');
  const questionRunId = id('atrn', 'settings-route-question:run-1');
  const questionId = id('atqu', 'settings-route-question:q1');
  const questionCreatedAt = anchorMs - 2 * HOUR_MS;
  const questionRunStartedAt = questionCreatedAt + 20_000;
  const questionAskedAt = anchorMs - 30 * MINUTE_MS;

  taskRows.push({
    projectId,
    id: questionTaskId,
    prompt: questionPrompt,
    contextRefs: [],
    sourceFolders: webFolders,
    stage: 'needs_input',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: questionCreatedAt,
    updatedAt: questionAskedAt,
  });
  addRun(
    questionTaskId,
    {
      projectId,
      id: questionRunId,
      taskId: questionTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'opus',
      reasoningEffort: null,
      prompt: questionPrompt,
      resumeAgentSessionId: null,
      status: 'completed',
      attempts: 1,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: questionCreatedAt + 5_000,
      startedAt: questionRunStartedAt,
      completedAt: questionAskedAt,
      failureReason: null,
      result: {
        text: "I've migrated the profile and security forms to the new components and the existing tests pass. I paused before touching the legacy `/settings/profile` redirect so the team can decide whether it should stay.",
        duration_ms: questionAskedAt - questionRunStartedAt,
      },
      createdAt: questionCreatedAt,
      updatedAt: questionAskedAt,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: WEB_FOLDER },
        at: questionRunStartedAt,
      },
      {
        seq: 2,
        kind: 'thinking',
        payload: {
          text: 'Let me find the legacy settings routes before replacing the forms.',
        },
        at: questionRunStartedAt + 5_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_settings_grep',
          name: 'Grep',
          input: { pattern: '/settings/profile', path: 'src' },
        },
        at: questionRunStartedAt + 10_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: {
          call_id: 'call_settings_grep',
          name: 'Grep',
          content:
            'src/routes/settings/profile/+page.ts:4: redirect(308, "/settings/account/profile");\nsrc/routes/settings/profile/+page.svelte:1: // Legacy profile settings route',
        },
        at: questionRunStartedAt + 15_000,
      },
      {
        seq: 5,
        kind: 'tool_call',
        payload: {
          call_id: 'call_settings_edit',
          name: 'Edit',
          input: {
            file_path: `${WEB_FOLDER}/src/routes/settings/account/profile/+page.svelte`,
            old_string: '<LegacyProfileForm />',
            new_string: '<SettingsProfileForm />',
          },
        },
        at: questionRunStartedAt + 20_000,
      },
      {
        seq: 6,
        kind: 'tool_result',
        payload: {
          call_id: 'call_settings_edit',
          name: 'Edit',
          content: 'Updated src/routes/settings/account/profile/+page.svelte',
        },
        at: questionRunStartedAt + 24_000,
      },
      {
        seq: 7,
        kind: 'tool_call',
        payload: {
          call_id: 'call_settings_tests',
          name: 'Bash',
          input: {
            command: 'pnpm vitest run src/routes/settings',
            description: 'Run settings route tests',
          },
        },
        at: questionRunStartedAt + 28_000,
      },
      {
        seq: 8,
        kind: 'tool_result',
        payload: {
          call_id: 'call_settings_tests',
          content: '✓ src/routes/settings (7 tests) 96ms',
          exit_code: 0,
        },
        at: questionRunStartedAt + 34_000,
      },
      {
        seq: 9,
        kind: 'text',
        payload: {
          text: "I've migrated the profile and security forms to the new components and the existing tests pass. Before I touch the legacy `/settings/profile` redirect, I need a decision from the team.",
        },
        at: questionRunStartedAt + 38_000,
      },
      {
        seq: 10,
        kind: 'usage',
        payload: { input_tokens: 82140, output_tokens: 4260, cache_read_tokens: 38400 },
        at: questionRunStartedAt + 39_000,
      },
    ],
  );
  questionRows.push({
    projectId,
    id: questionId,
    taskId: questionTaskId,
    runId: questionRunId,
    text: 'Should I keep the legacy `/settings/profile` redirect, or remove it now that the settings overlay owns that route?',
    status: 'open',
    askedByType: 'runner',
    askedById: macbookRunnerId,
    askedAt: questionAskedAt,
    answer: null,
    answeredByType: null,
    answeredById: null,
    answeredAt: null,
  });

  // --- Planned: queued work on the online runner --------------------------------

  const exportPrompt =
    'Add a CSV export button to the invoices table, including a test for the export format.';
  const exportTaskId = id('attk', 'invoice-csv-export');
  const exportRunId = id('atrn', 'invoice-csv-export:run-1');
  const exportCreatedAt = anchorMs - 18 * MINUTE_MS;
  taskRows.push({
    projectId,
    id: exportTaskId,
    prompt: exportPrompt,
    contextRefs: [],
    sourceFolders: webFolders,
    stage: 'queued',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: exportCreatedAt,
    updatedAt: exportCreatedAt,
  });
  addRun(
    exportTaskId,
    {
      projectId,
      id: exportRunId,
      taskId: exportTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'sonnet',
      reasoningEffort: null,
      prompt: exportPrompt,
      resumeAgentSessionId: null,
      status: 'queued',
      attempts: 0,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: null,
      startedAt: null,
      completedAt: null,
      failureReason: null,
      result: null,
      createdAt: exportCreatedAt,
      updatedAt: exportCreatedAt,
    },
    [],
  );

  // --- Waiting: the bound runner is offline -------------------------------------

  const paginationPrompt =
    'Upgrade the admin API client to the v2 pagination contract and update the endpoint tests.';
  const paginationTaskId = id('attk', 'api-pagination-upgrade');
  const paginationRunId = id('atrn', 'api-pagination-upgrade:run-1');
  const paginationCreatedAt = anchorMs - HOUR_MS;
  taskRows.push({
    projectId,
    id: paginationTaskId,
    prompt: paginationPrompt,
    contextRefs: [],
    sourceFolders: studioFolders,
    stage: 'queued',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: paginationCreatedAt,
    updatedAt: paginationCreatedAt,
  });
  addRun(
    paginationTaskId,
    {
      projectId,
      id: paginationRunId,
      taskId: paginationTaskId,
      runnerId: studioRunnerId,
      agent: 'codex',
      model: 'gpt-5.1-codex',
      reasoningEffort: 'high',
      prompt: paginationPrompt,
      resumeAgentSessionId: null,
      status: 'queued',
      attempts: 0,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: null,
      startedAt: null,
      completedAt: null,
      failureReason: null,
      result: null,
      createdAt: paginationCreatedAt,
      updatedAt: paginationCreatedAt,
    },
    [],
  );

  // --- Accepted: finished and signed off ----------------------------------------

  const releasePrompt =
    'Write a release checklist for the web workspace that covers migration steps and rollback.';
  const releaseTaskId = id('attk', 'release-checklist-doc');
  const releaseRunId = id('atrn', 'release-checklist-doc:run-1');
  const releaseCreatedAt = anchorMs - 50 * HOUR_MS;
  const releaseRunCreatedAt = anchorMs - 49 * HOUR_MS;
  const releaseRunStartedAt = releaseRunCreatedAt + 20_000;
  const releaseRunCompletedAt = anchorMs - 29 * HOUR_MS;
  const releaseAcceptedAt = anchorMs - 28 * HOUR_MS;

  taskRows.push({
    projectId,
    id: releaseTaskId,
    prompt: releasePrompt,
    contextRefs: [],
    sourceFolders: webFolders,
    stage: 'accepted',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: releaseAcceptedAt,
    acceptedByType: 'user',
    acceptedById: TEST_ACCOUNT_ID,
    createdAt: releaseCreatedAt,
    updatedAt: releaseAcceptedAt,
  });
  addRun(
    releaseTaskId,
    {
      projectId,
      id: releaseRunId,
      taskId: releaseTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'sonnet',
      reasoningEffort: null,
      prompt: releasePrompt,
      resumeAgentSessionId: null,
      status: 'completed',
      attempts: 1,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: releaseRunCreatedAt + 5_000,
      startedAt: releaseRunStartedAt,
      completedAt: releaseRunCompletedAt,
      failureReason: null,
      result: {
        text: 'Added `docs/release-checklist.md` with pre-release verification, migration steps, and rollback instructions for the web workspace.',
        duration_ms: releaseRunCompletedAt - releaseRunStartedAt,
        changes: {
          cwd: WEB_FOLDER,
          files: [
            {
              path: 'docs/release-checklist.md',
              added: 12,
              deleted: 0,
              diff: RELEASE_CHECKLIST_DIFF,
            },
          ],
          total: 1,
          added: 12,
          deleted: 0,
        },
      },
      createdAt: releaseRunCreatedAt,
      updatedAt: releaseRunCompletedAt,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: WEB_FOLDER },
        at: releaseRunStartedAt,
      },
      {
        seq: 2,
        kind: 'thinking',
        payload: {
          text: 'Let me check whether the repo already documents its release process.',
        },
        at: releaseRunStartedAt + 4_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_docs_glob',
          name: 'Glob',
          input: { pattern: 'docs/**/*.md' },
        },
        at: releaseRunStartedAt + 8_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: {
          call_id: 'call_docs_glob',
          name: 'Glob',
          content: 'docs/getting-started.md\ndocs/migrations.md',
        },
        at: releaseRunStartedAt + 12_000,
      },
      {
        seq: 5,
        kind: 'tool_call',
        payload: {
          call_id: 'call_checklist_write',
          name: 'Write',
          input: {
            file_path: `${WEB_FOLDER}/docs/release-checklist.md`,
            content:
              '# Web workspace release checklist\n\n1. Run `pnpm lint`, `pnpm typecheck`, and `pnpm test`.\n2. Apply pending database migrations in staging and verify rollback.\n3. Deploy the API before the Workbench host.\n4. Smoke-test sign-in, task dispatch, and billing export.\n5. Record the release commit and rollback owner in the release ticket.',
          },
        },
        at: releaseRunStartedAt + 16_000,
      },
      {
        seq: 6,
        kind: 'tool_result',
        payload: {
          call_id: 'call_checklist_write',
          name: 'Write',
          content: 'Created docs/release-checklist.md',
        },
        at: releaseRunStartedAt + 20_000,
      },
      {
        seq: 7,
        kind: 'tool_call',
        payload: {
          call_id: 'call_docs_lint',
          name: 'Bash',
          input: {
            command: 'pnpm prettier --check docs/release-checklist.md',
            description: 'Check checklist formatting',
          },
        },
        at: releaseRunStartedAt + 24_000,
      },
      {
        seq: 8,
        kind: 'tool_result',
        payload: {
          call_id: 'call_docs_lint',
          content: 'Checking formatting... All matched files use Prettier code style!',
          exit_code: 0,
        },
        at: releaseRunStartedAt + 30_000,
      },
      {
        seq: 9,
        kind: 'text',
        payload: {
          text: 'Added `docs/release-checklist.md` with pre-release verification, migration steps, and rollback instructions for the web workspace.',
        },
        at: releaseRunStartedAt + 34_000,
      },
      {
        seq: 10,
        kind: 'usage',
        payload: { input_tokens: 29400, output_tokens: 1720, cache_read_tokens: 9600 },
        at: releaseRunStartedAt + 35_000,
      },
    ],
  );
  commentRows.push({
    projectId,
    id: id('atcm', 'release-checklist-doc:accepted'),
    taskId: releaseTaskId,
    kind: 'comment',
    authorType: 'user',
    authorId: TEST_ACCOUNT_ID,
    body: 'Clear checklist — the rollback steps are exactly what we needed.',
    createdAt: releaseAcceptedAt,
  });

  // --- Canceled: stopped while running -------------------------------------------

  const chartsPrompt =
    'Replace every legacy chart component in the dashboard package with the new design-token primitives.';
  const chartsTaskId = id('attk', 'design-token-charts');
  const chartsRunId = id('atrn', 'design-token-charts:run-1');
  const chartsCreatedAt = anchorMs - 36 * HOUR_MS;
  const chartsRunStartedAt = anchorMs - 35 * HOUR_MS + 15_000;
  const chartsCancelRequestedAt = anchorMs - 32 * HOUR_MS;
  const chartsRunCompletedAt = chartsCancelRequestedAt + 20_000;

  taskRows.push({
    projectId,
    id: chartsTaskId,
    prompt: chartsPrompt,
    contextRefs: [],
    sourceFolders: webFolders,
    stage: 'canceled',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: chartsCreatedAt,
    updatedAt: chartsRunCompletedAt,
  });
  addRun(
    chartsTaskId,
    {
      projectId,
      id: chartsRunId,
      taskId: chartsTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'sonnet',
      reasoningEffort: null,
      prompt: chartsPrompt,
      resumeAgentSessionId: null,
      status: 'cancelled',
      attempts: 1,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: chartsCancelRequestedAt,
      dispatchedAt: anchorMs - 35 * HOUR_MS + 5_000,
      startedAt: chartsRunStartedAt,
      completedAt: chartsRunCompletedAt,
      failureReason: null,
      result: {
        exit_code: null,
        duration_ms: chartsRunCompletedAt - chartsRunStartedAt,
      },
      createdAt: anchorMs - 35 * HOUR_MS,
      updatedAt: chartsRunCompletedAt,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: WEB_FOLDER },
        at: chartsRunStartedAt,
      },
      {
        seq: 2,
        kind: 'text',
        payload: {
          text: "I'll inventory the legacy chart components before replacing them.",
        },
        at: chartsRunStartedAt + 4_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_charts_glob',
          name: 'Glob',
          input: { pattern: 'src/components/charts/**/*.svelte' },
        },
        at: chartsRunStartedAt + 8_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: {
          call_id: 'call_charts_glob',
          name: 'Glob',
          content:
            'src/components/charts/TrendChart.svelte\nsrc/components/charts/BarChart.svelte\nsrc/components/charts/DonutChart.svelte',
        },
        at: chartsRunStartedAt + 12_000,
      },
    ],
  );
  commentRows.push({
    projectId,
    id: id('atcm', 'design-token-charts:cancel'),
    taskId: chartsTaskId,
    kind: 'comment',
    authorType: 'user',
    authorId: USERS[2]!.id,
    body: "Let's hold this until the chart migration RFC lands.",
    createdAt: anchorMs - 33 * HOUR_MS,
  });

  // --- Inbox: the runner restarted mid-run -----------------------------------

  const e2ePrompt = 'Investigate the intermittent e2e timeout in the checkout smoke suite.';
  const e2eTaskId = id('attk', 'e2e-timeout');
  const e2eRunId = id('atrn', 'e2e-timeout:run-1');
  const e2eCreatedAt = anchorMs - 5 * HOUR_MS;
  const e2eRunStartedAt = e2eCreatedAt + 15_000;
  const e2eFailedAt = anchorMs - 4 * HOUR_MS;

  taskRows.push({
    projectId,
    id: e2eTaskId,
    prompt: e2ePrompt,
    contextRefs: [],
    sourceFolders: studioFolders,
    stage: 'needs_input',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: e2eCreatedAt,
    updatedAt: e2eFailedAt,
  });
  addRun(
    e2eTaskId,
    {
      projectId,
      id: e2eRunId,
      taskId: e2eTaskId,
      runnerId: studioRunnerId,
      agent: 'codex',
      model: 'gpt-5.1-codex',
      reasoningEffort: 'medium',
      prompt: e2ePrompt,
      resumeAgentSessionId: null,
      status: 'failed',
      attempts: 2,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: e2eCreatedAt + 5_000,
      startedAt: e2eRunStartedAt,
      completedAt: e2eFailedAt,
      failureReason: 'runner_restarted',
      result: {
        error: 'The runner restarted while the smoke suite was running.',
        duration_ms: e2eFailedAt - e2eRunStartedAt,
      },
      createdAt: e2eCreatedAt,
      updatedAt: e2eFailedAt,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: API_FOLDER },
        at: e2eRunStartedAt,
      },
      {
        seq: 2,
        kind: 'thinking',
        payload: {
          text: 'Let me repeat the checkout smoke suite a few times to catch the timeout.',
        },
        at: e2eRunStartedAt + 4_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_smoke_repeat',
          name: 'Bash',
          input: {
            command: 'pnpm playwright test checkout-smoke --repeat-each=3',
            description: 'Repeat the checkout smoke suite',
          },
        },
        at: e2eRunStartedAt + 8_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: {
          call_id: 'call_smoke_repeat',
          content: 'Running 6 tests using 2 workers\n  1) checkout smoke › applies a discount code',
        },
        at: e2eRunStartedAt + 90_000,
      },
    ],
  );

  // --- In progress: a run the online runner is executing -----------------------

  const shortcutsPrompt =
    'Add keyboard shortcuts to the command palette and update the shortcut help panel.';
  const shortcutsTaskId = id('attk', 'command-palette-shortcuts');
  const shortcutsRunId = id('atrn', 'command-palette-shortcuts:run-1');
  const shortcutsCreatedAt = anchorMs - 12 * MINUTE_MS;
  const shortcutsRunStartedAt = shortcutsCreatedAt + 15_000;

  taskRows.push({
    projectId,
    id: shortcutsTaskId,
    prompt: shortcutsPrompt,
    contextRefs: [],
    sourceFolders: webFolders,
    stage: 'working',
    createdByType: 'user',
    createdById: TEST_ACCOUNT_ID,
    acceptedAt: null,
    acceptedByType: null,
    acceptedById: null,
    createdAt: shortcutsCreatedAt,
    updatedAt: anchorMs - 5 * MINUTE_MS,
  });
  addRun(
    shortcutsTaskId,
    {
      projectId,
      id: shortcutsRunId,
      taskId: shortcutsTaskId,
      runnerId: macbookRunnerId,
      agent: 'claude-code',
      model: 'sonnet',
      reasoningEffort: null,
      prompt: shortcutsPrompt,
      resumeAgentSessionId: null,
      status: 'running',
      attempts: 1,
      maxAttempts: 3,
      leaseExpiresAt: null,
      cancelRequestedAt: null,
      dispatchedAt: shortcutsCreatedAt + 5_000,
      startedAt: shortcutsRunStartedAt,
      completedAt: null,
      failureReason: null,
      result: null,
      createdAt: shortcutsCreatedAt,
      updatedAt: anchorMs - 5 * MINUTE_MS,
    },
    [
      {
        seq: 1,
        kind: 'session',
        payload: { cwd: WEB_FOLDER },
        at: shortcutsRunStartedAt,
      },
      {
        seq: 2,
        kind: 'thinking',
        payload: {
          text: 'The command palette registry should already group actions by category.',
        },
        at: shortcutsRunStartedAt + 4_000,
      },
      {
        seq: 3,
        kind: 'tool_call',
        payload: {
          call_id: 'call_palette_grep',
          name: 'Grep',
          input: { pattern: 'command palette|CommandPalette', path: 'src' },
        },
        at: shortcutsRunStartedAt + 8_000,
      },
      {
        seq: 4,
        kind: 'tool_result',
        payload: {
          call_id: 'call_palette_grep',
          name: 'Grep',
          content:
            'src/lib/commands/registry.ts:18:export interface CommandPaletteAction {\nsrc/components/CommandPalette.svelte:42:const actions = paletteActions();',
        },
        at: shortcutsRunStartedAt + 12_000,
      },
      {
        seq: 5,
        kind: 'text',
        payload: {
          text: 'Found the command registry. I am adding the new shortcuts and updating the help panel now.',
        },
        at: shortcutsRunStartedAt + 16_000,
      },
      {
        seq: 6,
        kind: 'tool_call',
        payload: {
          call_id: 'call_palette_edit',
          name: 'Edit',
          input: {
            file_path: `${WEB_FOLDER}/src/lib/commands/registry.ts`,
            old_string: "shortcut: 'mod+k'",
            new_string: "shortcut: 'mod+k',\n    elseShortcut: 'mod+shift+p'",
          },
        },
        at: shortcutsRunStartedAt + 20_000,
      },
    ],
  );

  await metaDb.insert(metaSchema.agentTasks).values(taskRows);
  await metaDb.insert(metaSchema.agentTaskRuns).values(runRows);
  if (messageRows.length > 0) await metaDb.insert(metaSchema.agentTaskMessages).values(messageRows);
  if (commentRows.length > 0) await metaDb.insert(metaSchema.agentTaskComments).values(commentRows);
  if (questionRows.length > 0) {
    await metaDb.insert(metaSchema.agentTaskQuestions).values(questionRows);
  }

  return {
    result: {
      runners: runners.length,
      tasks: taskRows.length,
      runs: runRows.length,
      messages: messageCount,
      comments: commentRows.length,
      questions: questionRows.length,
    },
    spans: buildTaskRunSpans(
      traceSeeds,
      taskRows.map((task) => ({
        id: String(task.id),
        sourceFolders: Array.isArray(task.sourceFolders)
          ? (task.sourceFolders as TaskSourceFolder[])
          : [],
      })),
    ),
  };
}

interface TaskTraceSeed {
  taskId: string;
  runId: string;
  agent: string;
  model: string | null;
  prompt: string;
  status: string;
  startedAt: number;
  completedAt: number | null;
  agentSessionId: string;
  messages: readonly SeedMessage[];
}

interface TaskChatTool {
  callId: string;
  name: string;
  input: JsonValue;
  at: number;
  resultContent: string | null;
  resultError: boolean;
  resultExitCode: number | null;
  resultAt: number | null;
}

interface TaskChatStep {
  startMs: number;
  endMs: number;
  thinking: string[];
  texts: string[];
  tools: TaskChatTool[];
}

function textPart(role: string, content: string): JsonValue {
  return { role, parts: [{ type: 'text', content }] };
}

function stringPayload(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function payloadText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function jsonPayload(value: unknown): JsonValue {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value === null || value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return String(value);
  }
}

function taskAgentLabel(agent: string): string {
  if (agent === 'claude-code') return 'Claude Code';
  if (agent === 'codex') return 'Codex';
  if (agent === 'deepseek-harness') return 'DeepSeek Harness';
  if (agent === 'pi') return 'Pi';
  return agent || 'Coding Agent';
}

function taskAgentConversationId(agent: string, agentSessionId: string): string {
  if (agent === 'deepseek-harness' || !agent) return agentSessionId;
  return `${agent}:${agentSessionId}`;
}

/**
 * Builds the agent trace for each seeded run from its streamed task messages.
 * The spans mirror what the agent's synced session looks like in telemetry so
 * the Tasks Trajectory and Tree tabs read real traces instead of static UI.
 */
function buildTaskRunSpans(
  seeds: readonly TaskTraceSeed[],
  tasks: readonly { id: string; sourceFolders: readonly TaskSourceFolder[] }[],
): OTelSpan[] {
  const taskFolders = new Map(tasks.map((task) => [task.id, task.sourceFolders]));
  const spans: OTelSpan[] = [];
  for (const seed of seeds) {
    const folders = taskFolders.get(seed.taskId) ?? [];
    const cwd = (folders.find((folder) => folder.primary) ?? folders[0])?.path;
    const agent = seed.agent;
    const agentLabel = taskAgentLabel(agent);
    const provider = agent === 'codex' ? 'openai' : 'anthropic';
    const model = seed.model ?? (agent === 'codex' ? 'gpt-5.1-codex' : 'sonnet');
    const conversationId = taskAgentConversationId(agent, seed.agentSessionId);
    const traceId = `provon-demo-task-trace-${seed.runId}`;
    const rootSpanId = `${traceId}-root`;
    const user = USERS[0]!;
    const userSemantics = {
      id: user.id,
      email: user.email,
      full_name: user.fullName,
      hash: null,
      name: user.name,
      roles: [...user.roles],
    };
    const failed = seed.status === 'failed' || seed.status === 'cancelled';
    const errorType =
      seed.status === 'cancelled' ? 'aborted' : seed.status === 'failed' ? 'agent_error' : null;
    const commonAttributes: Record<string, AttributeValue> = {
      'provon.seed': 'demo',
      'provon.seed.scenario': 'task-run',
      [TASK_ID_ATTRIBUTE]: seed.taskId,
      [TASK_RUN_ID_ATTRIBUTE]: seed.runId,
      'gen_ai.conversation.id': conversationId,
      'gen_ai.agent.id': agent || 'agent',
      'gen_ai.agent.name': agentLabel,
      'session.id': seed.agentSessionId,
      'service.name': `provon-demo-task-${agent || 'agent'}`,
      'service.version': '1.0.0',
      'deployment.environment.name': 'production',
      ...(cwd ? { 'provon.cwd': cwd } : {}),
    };
    const resourceAttributes: Record<string, AttributeValue> = {
      'service.name': `provon-demo-task-${agent || 'agent'}`,
      'service.version': '1.0.0',
      'deployment.environment.name': 'production',
      'provon.seed': 'demo',
    };

    const userMessage = textPart('user', seed.prompt);
    const steps: TaskChatStep[] = [];
    const toolsByCallId = new Map<string, TaskChatTool>();
    const unkeyedTools: TaskChatTool[] = [];
    let currentStep: TaskChatStep | null = null;
    let finalText = '';
    let usage: Record<string, number> = {};

    const ensureStep = (at: number): TaskChatStep => {
      if (!currentStep) {
        currentStep = { startMs: at, endMs: at, thinking: [], texts: [], tools: [] };
        steps.push(currentStep);
      }
      currentStep.startMs = Math.min(currentStep.startMs, at);
      currentStep.endMs = Math.max(currentStep.endMs, at);
      return currentStep;
    };
    const stepHasTools = (): boolean => currentStep !== null && currentStep.tools.length > 0;
    const extendCurrentStep = (at: number): void => {
      if (currentStep) currentStep.endMs = Math.max(currentStep.endMs, at);
    };

    for (const message of seed.messages) {
      const payload = message.payload;
      switch (message.kind) {
        case 'thinking': {
          const text = stringPayload(payload['text']);
          if (!text) break;
          if (stepHasTools()) currentStep = null;
          ensureStep(message.at).thinking.push(text);
          break;
        }
        case 'text': {
          const text = stringPayload(payload['text']);
          if (!text) break;
          if (stepHasTools()) currentStep = null;
          ensureStep(message.at).texts.push(text);
          finalText = text;
          break;
        }
        case 'result': {
          const text = stringPayload(payload['text']);
          if (text) finalText = text;
          break;
        }
        case 'tool_call': {
          const callId =
            stringPayload(payload['call_id']) ??
            stringPayload(payload['tool_use_id']) ??
            `call-${seed.runId}-${message.seq}`;
          const tool: TaskChatTool = {
            callId,
            name: stringPayload(payload['name']) ?? 'tool',
            input: jsonPayload(payload['input'] ?? payload['arguments'] ?? {}),
            at: message.at,
            resultContent: null,
            resultError: false,
            resultExitCode: null,
            resultAt: null,
          };
          ensureStep(message.at).tools.push(tool);
          toolsByCallId.set(callId, tool);
          if (!stringPayload(payload['call_id']) && !stringPayload(payload['tool_use_id'])) {
            unkeyedTools.push(tool);
          }
          break;
        }
        case 'tool_result': {
          const callId = stringPayload(payload['call_id']) ?? stringPayload(payload['tool_use_id']);
          const name = stringPayload(payload['name']) ?? stringPayload(payload['tool_name']);
          const tool =
            (callId ? toolsByCallId.get(callId) : undefined) ??
            unkeyedTools.find(
              (candidate) => candidate.resultAt === null && (!name || candidate.name === name),
            ) ??
            unkeyedTools.find((candidate) => candidate.resultAt === null);
          if (!tool) break;
          tool.resultContent = payloadText(payload['content'] ?? payload['error'] ?? '');
          tool.resultError =
            payload['status'] === 'error' ||
            payload['is_error'] === true ||
            (typeof payload['exit_code'] === 'number' && payload['exit_code'] !== 0);
          tool.resultExitCode =
            typeof payload['exit_code'] === 'number' ? payload['exit_code'] : null;
          tool.resultAt = message.at;
          extendCurrentStep(message.at);
          break;
        }
        case 'usage': {
          const next: Record<string, number> = { ...usage };
          for (const key of [
            'input_tokens',
            'output_tokens',
            'cache_read_tokens',
            'cache_write_tokens',
            'reasoning_tokens',
          ]) {
            const value = payload[key];
            if (typeof value === 'number' && Number.isFinite(value)) {
              next[key] = (next[key] ?? 0) + value;
            }
          }
          usage = next;
          break;
        }
        default:
          break;
      }
    }

    const history: JsonValue[] = [userMessage];
    let lastSpanEnd = seed.startedAt;
    for (const [index, step] of steps.entries()) {
      const chatSpanId = `${traceId}-chat-${index + 1}`;
      const parts: JsonValue[] = [
        ...step.thinking.map((content) => ({ type: 'reasoning', content }) as JsonValue),
        ...step.texts.map((content) => ({ type: 'text', content }) as JsonValue),
        ...step.tools.map(
          (tool) =>
            ({
              type: 'tool_call',
              id: tool.callId,
              name: tool.name,
              arguments: tool.input,
            }) as JsonValue,
        ),
      ];
      const outputMessage: JsonValue = {
        role: 'assistant',
        parts,
        finish_reason: step.tools.length > 0 ? 'tool_calls' : 'stop',
      };
      const stepEnd = Math.max(step.endMs, ...step.tools.map((tool) => tool.resultAt ?? tool.at));
      const attributes: Record<string, AttributeValue> = {
        ...commonAttributes,
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': provider,
        'gen_ai.request.model': model,
        'gen_ai.response.model': model,
        'gen_ai.response.finish_reasons': step.tools.length > 0 ? ['tool_calls'] : ['stop'],
        'gen_ai.input.messages': [...history],
        'gen_ai.output.messages': [outputMessage],
        'gen_ai.output.type': 'text',
      };
      if (index === steps.length - 1) {
        const inputTokens = usage['input_tokens'];
        const outputTokens = usage['output_tokens'];
        if (inputTokens !== undefined) {
          attributes['gen_ai.usage.input_tokens'] = inputTokens;
        }
        if (outputTokens !== undefined) {
          attributes['gen_ai.usage.output_tokens'] = outputTokens;
        }
        const cacheRead = usage['cache_read_tokens'];
        if (cacheRead !== undefined) {
          attributes['gen_ai.usage.cache_read.input_tokens'] = cacheRead;
        }
        const reasoning = usage['reasoning_tokens'];
        if (reasoning !== undefined) {
          attributes['gen_ai.usage.reasoning.output_tokens'] = reasoning;
        }
      }
      const genAi = genAISemanticsFromAttributes(attributes);
      spans.push({
        user_id: user.id,
        conversation_id: conversationId,
        trace_id: traceId,
        span_id: chatSpanId,
        parent_span_id: rootSpanId,
        name: `chat ${model}`,
        kind: 'CLIENT',
        start_ms: step.startMs,
        end_ms: Math.max(stepEnd, step.startMs + 1),
        status: 'OK',
        attributes,
        resource_attributes: resourceAttributes,
        scope_name: 'provon.seed',
        events: [],
        user: userSemantics,
        gen_ai: genAi ?? undefined,
      });
      lastSpanEnd = Math.max(lastSpanEnd, stepEnd);

      if (parts.length > 0) history.push(outputMessage);
      for (const tool of step.tools) {
        const toolEnd = tool.resultAt ?? tool.at + 1;
        history.push({
          role: 'tool',
          tool_call_id: tool.callId,
          content: tool.resultContent ?? '',
          parts: [
            {
              type: 'tool_call_response',
              id: tool.callId,
              response: tool.resultContent ?? '',
            },
          ],
        });
        const toolAttributes: Record<string, AttributeValue> = {
          ...commonAttributes,
          'gen_ai.operation.name': 'execute_tool',
          'gen_ai.tool.name': tool.name,
          'gen_ai.tool.call.id': tool.callId,
          'gen_ai.tool.call.arguments': tool.input,
          'gen_ai.tool.call.result': tool.resultContent ?? '',
          ...(tool.resultError
            ? { 'error.type': tool.resultExitCode !== null ? 'tool_exit_code' : 'tool_error' }
            : {}),
        };
        const toolGenAi = genAISemanticsFromAttributes(toolAttributes);
        spans.push({
          user_id: user.id,
          conversation_id: conversationId,
          trace_id: traceId,
          span_id: `${chatSpanId}-tool-${tool.callId}`,
          parent_span_id: chatSpanId,
          name: `execute_tool ${tool.name}`,
          kind: 'CLIENT',
          start_ms: tool.at,
          end_ms: Math.max(toolEnd, tool.at + 1),
          status: tool.resultError ? 'ERROR' : 'OK',
          attributes: toolAttributes,
          resource_attributes: resourceAttributes,
          scope_name: 'provon.seed',
          events: [],
          user: userSemantics,
          gen_ai: toolGenAi ?? undefined,
        });
        lastSpanEnd = Math.max(lastSpanEnd, toolEnd);
      }
    }

    const rootAttributes: Record<string, AttributeValue> = {
      ...commonAttributes,
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.request.model': model,
      'gen_ai.response.model': model,
      'gen_ai.input.messages': [userMessage],
      ...(finalText ? { 'gen_ai.output.messages': [textPart('assistant', finalText)] } : {}),
      'gen_ai.output.type': 'text',
      'provon.conversation.completion_contract': 'either',
      ...(errorType ? { 'error.type': errorType } : {}),
    };
    const rootGenAi = genAISemanticsFromAttributes(rootAttributes);
    const rootEnd = Math.max(seed.completedAt ?? 0, lastSpanEnd, seed.startedAt + 1);
    spans.push({
      user_id: user.id,
      conversation_id: conversationId,
      trace_id: traceId,
      span_id: rootSpanId,
      parent_span_id: null,
      name: `invoke_agent ${agentLabel}`,
      kind: 'INTERNAL',
      start_ms: seed.startedAt,
      end_ms: rootEnd,
      status: failed ? 'ERROR' : 'OK',
      attributes: rootAttributes,
      resource_attributes: resourceAttributes,
      scope_name: 'provon.seed',
      events: [],
      user: userSemantics,
      gen_ai: rootGenAi ?? undefined,
    });
  }
  return spans;
}
