import type { Context } from './dsh-types.js';
import type { ProvonRuntime } from './runtime.js';

/** Registers `/provon` when the profile has the human-command registry. */
export function registerStatusCommand(ctx: Context, runtime: ProvonRuntime): void {
  const commands = ctx.get('commands');
  if (!commands) return;

  try {
    commands.register({
      name: 'provon',
      description: 'Show Provon connection state, protection mode, and the latest session link.',
      input: { hint: 'status | link' },
      handler: (invocation) => {
        const verb = invocation.rawInput.trim().split(/\s+/)[0]?.toLowerCase() ?? 'status';
        if (verb === 'link') {
          const link = runtime.traceLinkFor(invocation.agent.id);
          return link
            ? { kind: 'success', text: link }
            : { kind: 'success', text: 'No Provon trace has been recorded for this session yet.' };
        }
        if (verb === 'status' || verb === '') {
          return { kind: 'success', text: runtime.statusText(invocation.agent.id) };
        }
        return { kind: 'error', text: 'Usage: /provon [status|link]' };
      },
    });
  } catch {
    /* A missing or incompatible command registry must not fail plugin load. */
  }
}
