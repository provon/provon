// `provon setup` is the single entry point for connecting an agent to Provon.
// It branches into the AI Gateway, guard hooks, or trace hooks. A bare
// `provon setup` opens a multi-select prompt and runs the chosen paths in
// dependency order (Gateway first, then guard, then ingest). Every subcommand
// selects agents with the same `--agent <id>` option.

import { emitKeypressEvents, type Key } from 'node:readline';
import { Command } from 'commander';
import { CliCommandInputError } from '../cli-errors.js';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';
import {
  createHookSetupCommand,
  runHookSetup,
  type HookSetupOptions,
} from '../agent-hooks/setup-commands.js';
import { hookInstallationStatuses } from '../agent-hooks/installation-status.js';
import { resolveReportingConfig } from '../agent-hooks/reporting-config.js';
import {
  createGatewaySetupCommand,
  runGatewaySetup,
  type GatewaySetupOptions,
} from '../gateway-setup/register.js';

type SetupChoice = 'gateway' | 'guard' | 'ingest';

const CHOICE_ORDER: SetupChoice[] = ['gateway', 'guard', 'ingest'];

const CHOICE_LABELS: Record<SetupChoice, string> = {
  gateway: 'AI Gateway — route model calls',
  guard: 'Guard hooks — block tool calls before they run',
  ingest: 'Trace hooks — capture agent sessions',
};

const PROMPT_HEADER = '? What do you want to set up?';
const PROMPT_HINT = '↑/↓ move · space toggle · a all · type 1,3 or names · enter confirm';
const INVALID_SELECTION_HINT =
  'Unknown selection. Use 1-3, gateway/guard/ingest, commas, or spaces.';

function defaultGatewayOptions(): GatewaySetupOptions {
  return { agent: [], all: false, dryRun: false, backup: true };
}

function defaultHookOptions(): HookSetupOptions {
  return { agent: [], all: false };
}

/** Move the cursor with wrap-around, the behavior of mainstream CLI checklists. */
export function moveSetupCursor(cursor: number, delta: number): number {
  return (cursor + delta + CHOICE_ORDER.length) % CHOICE_ORDER.length;
}

export function toggleSetupChoice(
  selected: ReadonlySet<SetupChoice>,
  choice: SetupChoice,
): Set<SetupChoice> {
  const next = new Set(selected);
  if (next.has(choice)) {
    next.delete(choice);
  } else {
    next.add(choice);
  }
  return next;
}

export function orderedSetupChoices(selected: ReadonlySet<SetupChoice>): SetupChoice[] {
  return CHOICE_ORDER.filter((choice) => selected.has(choice));
}

/**
 * Parses the non-interactive and typed forms: `1,3`, `gateway,ingest`,
 * `guard ingest`, or any mix of numbers and names. Returns null when a token is
 * not a known path.
 */
export function parseSetupSelection(value: string): SetupChoice[] | null {
  const tokens = value
    .split(/[\s,]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const selected = new Set<SetupChoice>();
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      const choice = CHOICE_ORDER[Number(token) - 1];
      if (!choice) return null;
      selected.add(choice);
      continue;
    }
    if (!(CHOICE_ORDER as readonly string[]).includes(token)) return null;
    selected.add(token as SetupChoice);
  }
  return orderedSetupChoices(selected);
}

function setupPromptLines(
  cursor: number,
  selected: ReadonlySet<SetupChoice>,
  note: string | undefined,
  typed: string,
): string[] {
  return [
    PROMPT_HEADER,
    ...CHOICE_ORDER.map((choice, index) => {
      const pointer = index === cursor ? '❯' : ' ';
      const mark = selected.has(choice) ? '◉' : '◯';
      return `${pointer} ${mark} ${CHOICE_LABELS[choice]}`;
    }),
    typed ? `> ${typed}` : (note ?? PROMPT_HINT),
  ];
}

async function promptSetupChoices(): Promise<SetupChoice[]> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new CliCommandInputError(
      'setup.choice_required',
      'Choose a setup path: provon setup gateway | provon setup guard | provon setup ingest, or pass a selection such as "provon setup 1,3".',
      { details: { choices: CHOICE_ORDER } },
    );
  }

  return new Promise<SetupChoice[]>((resolve, reject) => {
    let cursor = 0;
    let selected = new Set<SetupChoice>();
    let note: string | undefined;
    let typed = '';
    let drawn = 0;

    const draw = () => {
      const rows = setupPromptLines(cursor, selected, note, typed);
      if (drawn > 0) {
        stdout.write(`\x1b[${drawn}A`);
      }
      for (const row of rows) {
        stdout.write(`\x1b[2K${row}\n`);
      }
      drawn = rows.length;
    };

    const stop = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('keypress', onKeypress);
    };

    const finish = (choices: SetupChoice[]) => {
      if (drawn > 0) {
        stdout.write(`\x1b[${drawn}A\x1b[0J`);
      }
      stdout.write(`${PROMPT_HEADER} ${choices.join(', ')}\n`);
      stop();
      resolve(choices);
    };

    const submitTyped = () => {
      const choices = parseSetupSelection(typed);
      if (!choices) {
        note = INVALID_SELECTION_HINT;
        draw();
        return;
      }
      finish(choices);
    };

    const isPrintable = (input: string, key: Key): boolean =>
      input.length === 1 && input >= ' ' && !key.ctrl && !key.meta;

    const onKeypress = (input: string, key: Key) => {
      if (key.ctrl && key.name === 'c') {
        stop();
        stdout.write('\n');
        reject(new CliCommandInputError('setup.cancelled', 'Setup cancelled.', { exitCode: 130 }));
        return;
      }

      if (typed.length > 0) {
        if (key.name === 'return' || key.name === 'enter') {
          submitTyped();
          return;
        }
        if (key.name === 'backspace') {
          typed = typed.slice(0, -1);
          note = undefined;
          draw();
          return;
        }
        if (isPrintable(input, key)) {
          typed += input;
          note = undefined;
          draw();
          return;
        }
      }

      switch (key.name) {
        case 'up':
          cursor = moveSetupCursor(cursor, -1);
          note = undefined;
          draw();
          return;
        case 'down':
          cursor = moveSetupCursor(cursor, 1);
          note = undefined;
          draw();
          return;
        case 'space':
          selected = toggleSetupChoice(selected, CHOICE_ORDER[cursor]!);
          note = undefined;
          draw();
          return;
        case 'a':
          selected = selected.size === CHOICE_ORDER.length ? new Set() : new Set(CHOICE_ORDER);
          note = undefined;
          draw();
          return;
        case 'return':
        case 'enter': {
          if (selected.size === 0) {
            note = 'Select at least one path with space, or type 1,3 / names.';
            draw();
            return;
          }
          finish(orderedSetupChoices(selected));
          return;
        }
        default:
          if (isPrintable(input, key) && input !== ' ') {
            typed = input;
            note = undefined;
            draw();
          }
      }
    };

    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('keypress', onKeypress);
    draw();
  });
}

export function registerSetupCommands(program: Command, runtime: CliRuntime): void {
  const setup = new Command('setup')
    .description(
      'Set up Provon for a coding agent: route model calls through the AI Gateway or install guard/trace hooks.',
    )
    .argument(
      '[selection]',
      'paths to set up: 1,3, gateway,ingest, or "guard ingest" (omit for the interactive prompt)',
    );

  const gateway = createGatewaySetupCommand(runtime);
  const guard = createHookSetupCommand('guard', runtime);
  const ingest = createHookSetupCommand('ingest', runtime);
  const status = new Command('status')
    .description('Show the local guard/trace hook installation status for each agent.')
    .option('--project-dir <path>', 'inspect project-level installs instead of global ones');

  setup.addCommand(gateway);
  setup.addCommand(guard);
  setup.addCommand(ingest);
  setup.addCommand(status);

  setup.action(async (selection?: string) => {
    await runCommandAction(runtime, async () => {
      const choices =
        selection === undefined ? await promptSetupChoices() : parseSetupSelection(selection);
      if (!choices) {
        throw new CliCommandInputError(
          'setup.invalid_selection',
          `Unknown setup selection "${selection ?? ''}". Use 1-3, gateway/guard/ingest, commas, or spaces.`,
          { details: { choices: CHOICE_ORDER } },
        );
      }
      const gatewayResult = choices.includes('gateway')
        ? await runGatewaySetup(runtime, gateway, defaultGatewayOptions())
        : undefined;
      if (choices.includes('guard')) {
        await runHookSetup(runtime, guard, defaultHookOptions(), ['guard'], gatewayResult);
      }
      if (choices.includes('ingest')) {
        await runHookSetup(runtime, ingest, defaultHookOptions(), ['trace'], gatewayResult);
      }
    });
  });

  status.action((options: { projectDir?: string }) =>
    runCommandAction(runtime, async () => {
      const global = status.optsWithGlobals<GlobalOptions>();
      const credential = await resolveReportingConfig(runtime, global);
      writeSuccess(runtime, {
        scope: options.projectDir ? 'project' : 'global',
        credential: {
          projectId: credential.projectId || null,
          apiUrl: credential.apiUrl ?? null,
          projectApiKeyConfigured: Boolean(credential.apiKey),
        },
        agents: hookInstallationStatuses(options.projectDir),
      });
    }),
  );
  configureCommandIo(status, runtime);

  configureCommandIo(setup, runtime);
  program.addCommand(setup);
}
