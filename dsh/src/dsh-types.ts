/**
 * Structural subset of the DeepSeek Harness / Cordis host contract this plugin
 * touches. Keeping the surface local means the bundle can load across DSH
 * preview releases without importing host internals; every field used here is
 * documented in the DSH extension cookbook.
 */

export interface Disposer {
  (): void;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  debug?(message: string): void;
  error?(message: string): void;
}

export interface LoggerService extends Logger {
  (name: string): Logger;
}

export interface ToolExecution {
  readonly callId: string;
  readonly name: string;
  readonly arguments: unknown;
  readonly signal?: AbortSignal;
  readonly agent?: {
    readonly id: string;
    readonly session?: { readonly header?: { readonly cwd?: string } };
  };
}

export interface ToolErrorInfo {
  readonly name: string;
  readonly code: string;
  readonly reason?: string;
}

export type PreToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string; info?: ToolErrorInfo }
  | { kind: 'cancel' }
  | { kind: 'ask'; reason?: string };

export interface Session {
  readonly id: string;
  readonly header?: {
    readonly cwd?: string;
    /** Set only on subagent sessions; names the session that created this one. */
    readonly parentSession?: string;
    readonly origin?: 'subagent';
    readonly delegationDepth?: number;
  };
}

/** One committed session event; `data` is the event-type-specific payload. */
export interface SessionEvent {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
  readonly data: unknown;
}

export interface CommandInvocation {
  readonly agent: { readonly id: string };
  readonly rawInput: string;
}

export type CommandResult = { kind: 'success'; text?: string } | { kind: 'error'; text: string };

export interface CommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly input?: { readonly hint: string };
  handler(invocation: CommandInvocation): CommandResult | Promise<CommandResult>;
}

export interface CommandRuntime {
  register(definition: CommandDefinition): Disposer;
}

export interface SettingsRuntime {
  configure(presentation: { auto?: boolean }): Disposer;
}

/** Routing metadata the pi-ai adapter exposes to header contributors. */
export interface PiAiRequestHeaderContext {
  readonly provider: string;
  readonly model: string;
  readonly baseURL: string;
  readonly sessionId?: string;
  readonly purpose?: string;
}

export interface HostEvents {
  'tools/pre-execute': (
    exec: ToolExecution,
    next: () => Promise<PreToolDecision>,
  ) => Promise<PreToolDecision>;
  'session/event': (session: Session, event: SessionEvent) => void;
  'session/disposed': (session: Session) => void;
  'llm-pi-ai/request-headers': (
    request: PiAiRequestHeaderContext,
    headers: Headers,
    next: () => Headers,
  ) => Headers;
}

export interface Context {
  on<E extends keyof HostEvents>(event: E, listener: HostEvents[E]): Disposer;
  effect(callback: () => void | Disposer): Disposer;
  get(name: 'commands'): CommandRuntime | undefined;
  get(name: 'settings'): SettingsRuntime | undefined;
  logger?: LoggerService;
}
