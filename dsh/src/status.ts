import type { Context } from './dsh-types.js';
import type { ProvonRuntime } from './runtime.js';
import {
  runMemoryForgetCommand,
  runMemoryListCommand,
  runRememberCommand,
} from './memory-command.js';

/** Registers `/provon` when the profile has the human-command registry. */
export function registerStatusCommand(ctx: Context, runtime: ProvonRuntime): void {
  const commands = ctx.get('commands');
  if (!commands) return;

  try {
    commands.register({
      name: 'provon',
      description: 'Show Provon state, session link, or manage workspace memories.',
      input: {
        hint: 'status | link | remember [kind] <statement> | memories | forget <n> [--global]',
      },
      handler: async (invocation) => {
        const tokens = invocation.rawInput.trim().split(/\s+/);
        const verb = tokens[0]?.toLowerCase() ?? 'status';
        const rest = invocation.rawInput.trim().slice(verb.length).trim();
        if (verb === 'remember' || verb === 'mem') {
          return runRememberCommand(runtime, invocation.agent.id, rest);
        }
        if (verb === 'memories' || verb === 'memory' || verb === 'list') {
          return runMemoryListCommand(runtime, invocation.agent.id);
        }
        if (verb === 'forget' || verb === 'rm' || verb === 'delete') {
          return runMemoryForgetCommand(runtime, invocation.agent.id, rest);
        }
        if (verb === 'link') {
          const link = runtime.sessionLinkFor(invocation.agent.id);
          return link
            ? { kind: 'success', text: link }
            : { kind: 'success', text: 'No Provon trace has been recorded for this session yet.' };
        }
        if (verb === 'status' || verb === '') {
          const base = runtime.statusText(invocation.agent.id);
          const memoryLine = await runtime.memoryStatusLine(invocation.agent.id);
          return { kind: 'success', text: memoryLine ? `${base}\n${memoryLine}` : base };
        }
        return { kind: 'error', text: 'Usage: /provon [status|link|remember|memories|forget]' };
      },
    });
  } catch {
    /* A missing or incompatible command registry must not fail plugin load. */
  }
}
