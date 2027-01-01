/**
 * Canonical catalog of the coding agents Provon integrates with.
 *
 * One entry represents one external agent product — one hook injection surface
 * or in-process plugin. Brand variants that inject the same files (for example
 * TRAE / TRAE CN, or Qoder's international and CN builds) share one entry
 * instead of presenting two agents. Ids, targets, source tokens, labels, icon
 * slugs and display order are consumed by the CLI (install/status/guard/OTel),
 * guardrails, Workbench and the desktop client so every surface derives from
 * this table.
 *
 * An entry also declares what the agent integration can do: its hook
 * capabilities (ask confirmation, guard reply shape, hook config scope and
 * storage, memory context output) and, for agents a task runner can drive, the
 * headless launch profile (models, permission posture, session resume, event
 * stream dialect). Surfaces read these facts instead of keeping per-agent
 * lists of their own.
 */
export interface AgentExecutableLocation {
  readonly platform: 'darwin' | 'linux' | 'win32';
  readonly base: 'home' | 'localAppData' | 'absolute';
  /** Executable path with forward slashes, relative to `base` unless absolute. */
  readonly path: string;
}

export interface AgentCommandDiscovery {
  /** An unambiguous executable basename to look for on PATH. */
  readonly name: string;
  /** Set when this command identifies a particular configuration edition. */
  readonly edition?: string;
  /** Vendor-documented locations, not shell-dependent package-manager paths. */
  readonly defaultLocations?: readonly AgentExecutableLocation[];
}

export interface AgentMacApplicationDiscovery {
  readonly edition: string;
  readonly bundleId: string;
  /** Whether the app can use the integration described by this catalog entry. */
  readonly compatibility: 'supported' | 'unverified';
  /** Known bundled CLI executables, relative to the `.app` root. */
  readonly executablePaths?: readonly string[];
}

export interface AgentDiscovery {
  readonly commands: readonly AgentCommandDiscovery[];
  readonly macApplications: readonly AgentMacApplicationDiscovery[];
}

/** Shape a host reads on stdout for a synchronous PreToolUse guard decision. */
export type AgentGuardReply =
  | 'hook-specific-output'
  | 'cursor-permission'
  | 'antigravity-decision'
  | 'copilot-permission'
  | 'hermes-action'
  | 'opencode-decision'
  | 'dsh-kind'
  | 'pi-block';

/**
 * What one agent integration can do. The guard, hook installer, hook runtime
 * and desktop connection logic derive their per-agent behavior from these
 * facts instead of keeping parallel hard-coded lists.
 */
export interface AgentCapabilities {
  /** Host exposes its own confirmation prompt for `ask`; without it `ask` is downgraded to deny. */
  readonly askConfirmation: boolean;
  /** Stdout shape the host reads for a synchronous guard decision. */
  readonly guardReply: AgentGuardReply;
  /** An allowed call needs an explicit answer; staying silent is not an allow. */
  readonly explicitAllowReply: boolean;
  /** Where the host reads hook configuration: project files, global files only, or its plugin system. */
  readonly hookConfig: 'project' | 'global' | 'plugin';
  /** How installed hook entries are stored: a shared JSON config file or a generated extension file. */
  readonly hookStorage: 'config-file' | 'extension-file' | 'plugin';
  /** The host carries `hookSpecificOutput.additionalContext` from a session-start hook into the model context. */
  readonly sessionContextOutput: boolean;
}

/** One model choice a runner advertises for a headless agent CLI. */
export interface AgentLaunchModel {
  readonly id: string;
  readonly label: string;
  readonly reasoningEfforts: readonly string[];
}

/** Permission posture a dispatched headless run launches with. */
export type AgentLaunchPermission = 'accept-edits' | 'workspace-write' | 'none';

/** Stdout event-stream dialect a headless agent CLI writes. */
export type AgentLaunchStream =
  | 'claude-stream-json'
  | 'codex-exec-json'
  | 'dsh-headless-json'
  | 'pi-json';

/** How `provon runner` asks an installed agent CLI which models it can run. */
export type AgentModelDiscovery = 'claude-control-request' | 'codex-app-server' | 'none';

/** Headless launch profile `provon runner` uses to drive one agent CLI. */
export interface AgentLaunchProfile {
  /** Models the runner advertises when live discovery fails or is unsupported. */
  readonly fallbackModels: readonly AgentLaunchModel[];
  readonly modelDiscovery: AgentModelDiscovery;
  /** A follow-up run can continue the previous session id. */
  readonly resume: boolean;
  readonly permission: AgentLaunchPermission;
  readonly stream: AgentLaunchStream;
  /** Launch tokens owned by the runner; Settings extra arguments may not replace them. */
  readonly reservedArguments: readonly string[];
}

export interface AgentCatalogEntry {
  /** Stable agent id used by `provon hook --agent`, Workbench and the desktop window. */
  readonly id: string;
  /** Hook/plugin target key used inside the CLI installer dispatch. */
  readonly target: string;
  /** Canonical `provon hook invoke <source>` / guard source token. */
  readonly source: string;
  /** External display name shown on every surface. */
  readonly label: string;
  /** Short qualifier for products that share an engine (for example CLI vs Desktop app). */
  readonly detail?: string;
  /** Icon slug resolved to `packages/app/static/icons/<icon>.svg`. */
  readonly icon: string;
  readonly discovery: AgentDiscovery;
  /** Integration surface: a CLI-installed hook target or an in-process host plugin. */
  readonly integration: 'hook' | 'plugin';
  /** Hook / transcript source aliases attributed to this agent. */
  readonly sources: readonly string[];
  readonly capabilities: AgentCapabilities;
  /** Headless launch profile for `provon runner`; null when the agent CLI cannot be dispatched. */
  readonly launch: AgentLaunchProfile | null;
}

function unixHomeExecutables(path: string): readonly AgentExecutableLocation[] {
  return [
    { platform: 'darwin', base: 'home', path },
    { platform: 'linux', base: 'home', path },
  ];
}

export const AGENT_CATALOG = [
  {
    id: 'claude-code',
    target: 'claude',
    source: 'claude',
    label: 'Claude Code',
    icon: 'claudecode',
    discovery: {
      commands: [
        {
          name: 'claude',
          // https://code.claude.com/docs/en/troubleshoot-install
          defaultLocations: [
            ...unixHomeExecutables('.local/bin/claude'),
            {
              platform: 'darwin',
              base: 'home',
              // Claude Desktop's managed Claude Code runtime (versioned cache).
              path: 'Library/Application Support/Claude/claude-code/*/*/claude.app/Contents/MacOS/claude',
            },
            { platform: 'win32', base: 'home', path: '.local/bin/claude.exe' },
          ],
        },
      ],
      macApplications: [],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: {
      fallbackModels: [
        { id: 'sonnet', label: 'Sonnet', reasoningEfforts: [] },
        { id: 'opus', label: 'Opus', reasoningEfforts: [] },
        { id: 'haiku', label: 'Haiku', reasoningEfforts: [] },
      ],
      modelDiscovery: 'claude-control-request',
      resume: true,
      permission: 'accept-edits',
      stream: 'claude-stream-json',
      reservedArguments: [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-mode',
        '--model',
        '--effort',
        '--resume',
      ],
    },
    sources: ['claude', 'claude-code'],
  },
  {
    id: 'codex',
    target: 'codex',
    source: 'codex',
    label: 'Codex',
    icon: 'codex',
    discovery: {
      commands: [{ name: 'codex' }],
      macApplications: [
        // Installed bundle metadata: https://support.addigy.com/hc/en-us/articles/53439709931155
        {
          edition: 'desktop',
          bundleId: 'com.openai.codex',
          compatibility: 'supported',
          executablePaths: ['Contents/Resources/codex-cli/bin/codex'],
        },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: false,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: {
      fallbackModels: [
        {
          id: 'gpt-5.1-codex',
          label: 'GPT-5.1 Codex',
          reasoningEfforts: ['low', 'medium', 'high'],
        },
        {
          id: 'gpt-5.1-codex-mini',
          label: 'GPT-5.1 Codex Mini',
          reasoningEfforts: ['low', 'medium'],
        },
      ],
      modelDiscovery: 'codex-app-server',
      resume: false,
      permission: 'workspace-write',
      stream: 'codex-exec-json',
      reservedArguments: [
        'exec',
        '--json',
        '--skip-git-repo-check',
        '--sandbox',
        '-m',
        '--model',
        '-c',
      ],
    },
    sources: ['codex'],
  },
  {
    id: 'cursor',
    target: 'cursor',
    source: 'cursor',
    label: 'Cursor',
    icon: 'cursor',
    discovery: {
      // The bare alias `agent` is too ambiguous to use as discovery evidence.
      commands: [
        { name: 'cursor-agent', defaultLocations: unixHomeExecutables('.local/bin/cursor-agent') },
      ],
      macApplications: [
        // https://forum.cursor.com/t/cursor-bundle-identifier/779/12
        {
          edition: 'desktop',
          bundleId: 'com.todesktop.230313mzl4w4u92',
          compatibility: 'supported',
        },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: false,
      guardReply: 'cursor-permission',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['cursor', 'cursor-agent'],
  },
  {
    id: 'opencode',
    target: 'opencode',
    source: 'opencode',
    label: 'OpenCode',
    icon: 'opencode',
    discovery: {
      commands: [
        {
          name: 'opencode',
          // https://github.com/anomalyco/opencode/blob/dev/install
          defaultLocations: [
            ...unixHomeExecutables('.opencode/bin/opencode'),
            { platform: 'win32', base: 'home', path: '.opencode/bin/opencode.exe' },
          ],
        },
      ],
      macApplications: [
        // https://github.com/anomalyco/opencode/commit/a908c95888718827afa7e49aa0913d15313e1c70
        { edition: 'desktop', bundleId: 'ai.opencode.desktop', compatibility: 'supported' },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: false,
      guardReply: 'opencode-decision',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'extension-file',
      sessionContextOutput: false,
    },
    launch: null,
    sources: ['opencode'],
  },
  {
    id: 'pi',
    target: 'pi',
    source: 'pi',
    label: 'Pi',
    icon: 'pi',
    discovery: { commands: [{ name: 'pi' }], macApplications: [] },
    integration: 'hook',
    capabilities: {
      askConfirmation: false,
      guardReply: 'pi-block',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'extension-file',
      sessionContextOutput: false,
    },
    launch: {
      fallbackModels: [{ id: 'default', label: 'Default', reasoningEfforts: [] }],
      modelDiscovery: 'none',
      resume: false,
      permission: 'none',
      stream: 'pi-json',
      reservedArguments: ['-p', '--mode', 'json'],
    },
    sources: ['pi'],
  },
  {
    id: 'codebuddy',
    target: 'codebuddy',
    source: 'codebuddy',
    label: 'CodeBuddy',
    detail: 'CLI',
    icon: 'codebuddy',
    discovery: { commands: [{ name: 'codebuddy' }], macApplications: [] },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['codebuddy'],
  },
  {
    id: 'droid',
    target: 'droid',
    source: 'droid',
    label: 'Factory Droid',
    icon: 'droid',
    discovery: {
      // https://app.factory.ai/cli
      commands: [{ name: 'droid', defaultLocations: unixHomeExecutables('.local/bin/droid') }],
      macApplications: [],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['droid'],
  },
  {
    id: 'qwen',
    target: 'qwen',
    source: 'qwen',
    label: 'Qwen Code',
    icon: 'qwen',
    discovery: { commands: [{ name: 'qwen' }], macApplications: [] },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['qwen'],
  },
  {
    id: 'qoder',
    target: 'qoder',
    source: 'qoder',
    label: 'Qoder',
    icon: 'qoder',
    discovery: {
      commands: [
        { name: 'qodercli', edition: 'international' },
        { name: 'qoderclicn', edition: 'cn' },
      ],
      macApplications: [
        // https://github.com/wxtsky/CodeIsland/pull/403; https://docs.qoder.com/extensions/hooks
        { edition: 'international', bundleId: 'com.qoder.app', compatibility: 'supported' },
        { edition: 'cn', bundleId: 'com.qodercn.app', compatibility: 'supported' },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['qoder'],
  },
  {
    id: 'antigravity',
    target: 'antigravity',
    source: 'antigravity',
    label: 'Antigravity',
    icon: 'antigravity',
    discovery: {
      commands: [
        {
          name: 'agy',
          // https://antigravity.google/docs/getting-started
          defaultLocations: [
            ...unixHomeExecutables('.local/bin/agy'),
            { platform: 'win32', base: 'localAppData', path: 'agy/bin/agy.exe' },
          ],
        },
      ],
      macApplications: [
        // Installed bundle CFBundleIdentifier; https://antigravity.google/docs/hooks
        { edition: 'desktop', bundleId: 'com.google.antigravity', compatibility: 'supported' },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'antigravity-decision',
      explicitAllowReply: true,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: false,
    },
    launch: null,
    sources: ['antigravity'],
  },
  {
    id: 'copilot',
    target: 'copilot',
    source: 'copilot',
    label: 'GitHub Copilot CLI',
    icon: 'github-copilot',
    discovery: {
      commands: [
        {
          name: 'copilot',
          // https://github.com/github/copilot-cli/blob/main/install.sh
          defaultLocations: [
            ...unixHomeExecutables('.local/bin/copilot'),
            { platform: 'darwin', base: 'absolute', path: '/usr/local/bin/copilot' },
            { platform: 'linux', base: 'absolute', path: '/usr/local/bin/copilot' },
          ],
        },
      ],
      macApplications: [],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'copilot-permission',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: false,
    },
    launch: null,
    sources: ['copilot'],
  },
  {
    id: 'omp',
    target: 'omp',
    source: 'omp',
    label: 'Oh-My-Pi',
    icon: 'omp',
    discovery: { commands: [{ name: 'omp' }], macApplications: [] },
    integration: 'hook',
    capabilities: {
      askConfirmation: false,
      guardReply: 'pi-block',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'extension-file',
      sessionContextOutput: false,
    },
    launch: null,
    sources: ['omp'],
  },
  {
    id: 'hermes',
    target: 'hermes',
    source: 'hermes',
    label: 'Hermes Agent',
    icon: 'hermes',
    discovery: { commands: [{ name: 'hermes' }], macApplications: [] },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hermes-action',
      explicitAllowReply: false,
      hookConfig: 'global',
      hookStorage: 'config-file',
      sessionContextOutput: false,
    },
    launch: null,
    sources: ['hermes'],
  },
  {
    id: 'kimi',
    target: 'kimi',
    source: 'kimi',
    label: 'Kimi Code CLI',
    icon: 'kimi',
    discovery: {
      commands: [
        {
          name: 'kimi',
          // https://code.kimi.com/kimi-code/install.sh and install.ps1
          defaultLocations: [
            ...unixHomeExecutables('.kimi-code/bin/kimi'),
            { platform: 'win32', base: 'home', path: '.kimi-code/bin/kimi.exe' },
          ],
        },
      ],
      macApplications: [],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: false,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'global',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['kimi'],
  },
  {
    id: 'zcode',
    target: 'zcode',
    source: 'zcode',
    label: 'ZCode',
    icon: 'zcode',
    discovery: {
      commands: [{ name: 'zcode' }],
      macApplications: [
        // https://github.com/zai-org/ZCode/blob/aac4755666d09fdcd70272fcf063c077a639015f/packages/desktop/scripts/desktop-product-identity.mjs
        { edition: 'desktop', bundleId: 'dev.zcode.app', compatibility: 'supported' },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['zcode'],
  },
  {
    id: 'minimax',
    target: 'minimax',
    source: 'minimax',
    label: 'MiniMax Code',
    icon: 'minimax',
    discovery: {
      // https://filecdn.minimax.chat/public/install.sh
      commands: [
        { name: 'mcode', defaultLocations: unixHomeExecutables('.minimax-code/bin/mcode') },
      ],
      macApplications: [],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['minimax'],
  },
  {
    id: 'trae',
    target: 'trae',
    source: 'trae',
    label: 'TRAE / TRAE CN',
    icon: 'trae',
    discovery: {
      // Some CN releases also expose `trae`, so only `trae-cn` identifies an edition.
      commands: [{ name: 'trae' }, { name: 'trae-cn', edition: 'cn' }],
      macApplications: [
        // International: https://github.com/usedhonda/cc-status-bar/issues/16; CN: installed Info.plist.
        { edition: 'international', bundleId: 'com.trae.app', compatibility: 'supported' },
        { edition: 'cn', bundleId: 'cn.trae.app', compatibility: 'supported' },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['trae'],
  },
  {
    id: 'workbuddy',
    target: 'workbuddy',
    source: 'workbuddy',
    label: 'WorkBuddy',
    detail: 'Desktop app',
    icon: 'workbuddy',
    discovery: {
      commands: [],
      macApplications: [
        // https://github.com/jizhi0v0/duo-updater/pull/84; international also verified locally.
        { edition: 'cn', bundleId: 'com.workbuddy.workbuddy', compatibility: 'supported' },
        {
          edition: 'international',
          bundleId: 'com.workbuddy.workbuddy-ai',
          compatibility: 'supported',
        },
      ],
    },
    integration: 'hook',
    capabilities: {
      askConfirmation: true,
      guardReply: 'hook-specific-output',
      explicitAllowReply: false,
      hookConfig: 'project',
      hookStorage: 'config-file',
      sessionContextOutput: true,
    },
    launch: null,
    sources: ['workbuddy'],
  },
  {
    id: 'deepseek-harness',
    target: 'dsh',
    source: 'dsh',
    label: 'DeepSeek Harness',
    icon: 'deepseek',
    discovery: {
      commands: [{ name: 'dsh' }],
      macApplications: [
        // Installed bundle CFBundleIdentifier and executable.
        {
          edition: 'desktop',
          bundleId: 'com.deepseek.dsh',
          compatibility: 'supported',
          executablePaths: ['Contents/Resources/runtime/cli/bin/dsh'],
        },
      ],
    },
    integration: 'plugin',
    capabilities: {
      askConfirmation: false,
      guardReply: 'dsh-kind',
      explicitAllowReply: false,
      hookConfig: 'plugin',
      hookStorage: 'plugin',
      sessionContextOutput: false,
    },
    launch: {
      fallbackModels: [{ id: 'default', label: 'Default', reasoningEfforts: [] }],
      modelDiscovery: 'none',
      resume: true,
      permission: 'workspace-write',
      stream: 'dsh-headless-json',
      reservedArguments: [
        '--profile',
        'headless',
        '--patch',
        '--session-id',
        '--permission-mode',
        '--json',
      ],
    },
    sources: ['dsh', 'deepseek-harness'],
  },
] as const satisfies readonly AgentCatalogEntry[];

export type AgentCatalogId = (typeof AGENT_CATALOG)[number]['id'];
export type AgentCatalogTarget = (typeof AGENT_CATALOG)[number]['target'];
export type AgentCatalogSource = (typeof AGENT_CATALOG)[number]['source'];
/** Catalog ids whose CLI a task runner can drive through their headless launch profile. */
export type DispatchableAgentId = Extract<
  (typeof AGENT_CATALOG)[number],
  { launch: AgentLaunchProfile }
>['id'];

const entriesById = new Map<string, AgentCatalogEntry>(
  AGENT_CATALOG.map((entry) => [entry.id, entry]),
);
const entriesByTarget = new Map<string, AgentCatalogEntry>(
  AGENT_CATALOG.map((entry) => [entry.target, entry]),
);
const entriesBySource = new Map<string, AgentCatalogEntry>(
  AGENT_CATALOG.flatMap((entry) => entry.sources.map((source) => [source, entry] as const)),
);

/** Resolves an agent id or hook/transcript source token to its catalog entry. */
export function agentCatalogEntry(idOrSource: string): AgentCatalogEntry | undefined {
  return entriesById.get(idOrSource) ?? entriesBySource.get(idOrSource);
}

/** Resolves an agent target key to its catalog entry. */
export function agentCatalogEntryByTarget(target: string): AgentCatalogEntry | undefined {
  return entriesByTarget.get(target);
}

/** External display name for an agent id or source token. */
export function agentDisplayLabel(idOrSource: string): string | undefined {
  return agentCatalogEntry(idOrSource)?.label;
}

/** Reject Settings arguments that would replace runner-owned launch behavior. */
export function validateTaskRunnerLaunchArguments(
  agentId: string,
  arguments_: readonly string[],
): string | null {
  const entry = AGENT_CATALOG.find((candidate) => candidate.id === agentId);
  if (!entry?.launch) return `Agent ${agentId} does not support task runner launch profiles.`;
  const reserved: ReadonlySet<string> = new Set(entry.launch.reservedArguments);
  for (const argument of arguments_) {
    if (reserved.has(argument)) return `Launch argument ${argument} is managed by the runner.`;
    for (const token of reserved) {
      if (!token.startsWith('-')) continue;
      const separateValueFlag = token === '-p' || token === '-m' || token === '-c';
      if (
        argument.startsWith(`${token}=`) ||
        (separateValueFlag && argument.length > token.length && argument.startsWith(token))
      ) {
        return `Launch argument ${token} is managed by the runner.`;
      }
    }
  }
  return null;
}
