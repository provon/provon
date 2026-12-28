/**
 * Pure derivations for task tool calls: tool classification, one-line row
 * summaries, and structured card models (terminal output, diffs, reads,
 * searches, to-do lists, raw input/output) from adapter-normalized payloads.
 */

export type ToolRowState = 'running' | 'ok' | 'error' | 'stopped';

export interface TodoItemView {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface TodoCardItem extends TodoItemView {
  change?: 'added' | 'removed' | 'updated' | 'moved';
  previousStatus?: string;
}

export interface TodoDetails {
  caption: string;
  items: TodoCardItem[];
  unchanged: TodoItemView[];
  empty: string;
}

export interface SearchMatchGroup {
  path: string;
  matches: { lineNumber: number; line: string }[];
}

export interface DiffHunkLine {
  kind: 'add' | 'del' | 'context';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface UnifiedDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffHunkLine[];
}

export interface ToolDiffFile {
  path: string;
  oldText: string | null;
  newText: string;
}

export type ToolCard =
  | {
      kind: 'terminal';
      command: string;
      description?: string;
      cwd?: string;
      output?: string;
      exitCode?: number | null;
      signal?: string;
      running: boolean;
      background?: boolean;
    }
  | { kind: 'diff'; files: ToolDiffFile[]; output?: string }
  | {
      kind: 'read';
      label: string;
      lines: { number: number; text: string }[];
      totalLines: number;
    }
  | {
      kind: 'search';
      mode: 'matches' | 'paths';
      files: SearchMatchGroup[];
      paths: string[];
      truncated: boolean;
      total: number;
    }
  | { kind: 'todo'; todos: TodoItemView[]; details: TodoDetails }
  | { kind: 'io'; input: string | null; output: string | null };

export interface ToolOutput {
  content: string;
  isError: boolean;
  error?: string;
  exitCode?: number | null;
  signal?: string;
}

export interface ToolPresentation {
  title: string;
  summary: string;
  summarySuffix: string | null;
  card: ToolCard;
  errorSummary: string | null;
  exitLabel: string | null;
  diffTotals: { added: number; removed: number } | null;
}

type ToolKind =
  | 'bash'
  | 'read'
  | 'write'
  | 'edit'
  | 'grep'
  | 'glob'
  | 'todo'
  | 'fileChange'
  | 'webSearch'
  | 'webFetch'
  | 'question'
  | 'other';

const TOOL_TITLES: Record<ToolKind, string> = {
  bash: 'Bash',
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  grep: 'Grep',
  glob: 'Glob',
  todo: 'Update to-do list',
  fileChange: 'File change',
  webSearch: 'Search',
  webFetch: 'Fetch',
  question: 'Ask question',
  other: 'Tool call',
};

function normalizeToolName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

export function classifyTool(name: string): ToolKind {
  const normalized = normalizeToolName(name);
  if (
    [
      'bash',
      'shell',
      'sh',
      'pwsh',
      'exec_command',
      'command',
      'command_execution',
      'write_stdin',
    ].includes(normalized)
  ) {
    return 'bash';
  }
  if (['read', 'read_file', 'cat', 'view_file', 'read_image'].includes(normalized)) return 'read';
  if (['write', 'write_file', 'create_file'].includes(normalized)) return 'write';
  if (
    ['edit', 'edit_file', 'multi_edit', 'multiedit', 'str_replace_editor', 'replace_file'].includes(
      normalized,
    )
  ) {
    return 'edit';
  }
  if (['apply_patch', 'patch'].includes(normalized)) return 'edit';
  if (['grep', 'search', 'ripgrep', 'find_in_files'].includes(normalized)) return 'grep';
  if (['glob', 'find_files', 'file_search'].includes(normalized)) return 'glob';
  if (['todo_write', 'todowrite', 'update_plan', 'write_todos'].includes(normalized)) return 'todo';
  if (normalized === 'file_change') return 'fileChange';
  if (['web_search', 'websearch', 'search_web'].includes(normalized)) return 'webSearch';
  if (['web_fetch', 'webfetch', 'fetch'].includes(normalized)) return 'webFetch';
  if (['ask_user_question', 'askuserquestion', 'request_user_input'].includes(normalized)) {
    return 'question';
  }
  return 'other';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return undefined;
}

function firstLine(text: string): string {
  const newline = text.indexOf('\n');
  return newline === -1 ? text : text.slice(0, newline);
}

function formatInput(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'string') return input === '' ? null : input;
  const record = asRecord(input);
  if (Object.keys(record).length === 0) return null;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

/** Display a workspace absolute path relative to the task workspace. */
export function relativizeWorkspacePath(path: string, cwd: string | null | undefined): string {
  if (!cwd) return path;
  const normalizedCwd = cwd.replace(/\/+$/, '');
  const normalizedPath = path.replace(/\\/g, '/');
  if (normalizedPath === normalizedCwd) return '.';
  if (normalizedPath.startsWith(`${normalizedCwd}/`)) {
    return normalizedPath.slice(normalizedCwd.length + 1);
  }
  return path;
}

function displayPath(value: string, cwd: string | null | undefined): string {
  return relativizeWorkspacePath(value, cwd);
}

// ---------------------------------------------------------------------------
// ANSI terminal output
// ---------------------------------------------------------------------------

export interface AnsiSpan {
  text: string;
  className: string | null;
}

type AnsiColor = 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white';

interface AnsiState {
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  fg: AnsiColor | null;
  bg: AnsiColor | null;
}

function emptyAnsiState(): AnsiState {
  return { bold: false, dim: false, italic: false, underline: false, fg: null, bg: null };
}

function colorName(code: number): AnsiColor | null {
  switch (code) {
    case 30:
    case 90:
      return 'black';
    case 31:
    case 91:
      return 'red';
    case 32:
    case 92:
      return 'green';
    case 33:
    case 93:
      return 'yellow';
    case 34:
    case 94:
      return 'blue';
    case 35:
    case 95:
      return 'magenta';
    case 36:
    case 96:
      return 'cyan';
    case 37:
    case 97:
      return 'white';
    default:
      return null;
  }
}

function colorFrom256(index: number): AnsiColor | null {
  if (index >= 0 && index < 16) {
    const basic = index % 8;
    return (
      (['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const)[basic] ??
      null
    );
  }
  if (index >= 232 && index <= 255) return 'white';
  if (index >= 16 && index <= 231) {
    const cube = index - 16;
    const r = Math.floor(cube / 36);
    const g = Math.floor((cube % 36) / 6);
    const b = cube % 6;
    if (r > g && r > b) return 'red';
    if (g > r && g > b) return 'green';
    if (b > r && b > g) return 'blue';
    if (r > b && g > b) return 'yellow';
    if (r > g && b > g) return 'magenta';
    if (g > r && b > r) return 'cyan';
    return 'white';
  }
  return null;
}

function applySgr(state: AnsiState, params: number[]): void {
  for (let index = 0; index < params.length; index += 1) {
    const code = params[index] ?? 0;
    if (code === 0) {
      Object.assign(state, emptyAnsiState());
    } else if (code === 1) state.bold = true;
    else if (code === 2) state.dim = true;
    else if (code === 3) state.italic = true;
    else if (code === 4) state.underline = true;
    else if (code === 22) state.bold = false;
    else if (code === 23) state.italic = false;
    else if (code === 24) state.underline = false;
    else if (code === 39) state.fg = null;
    else if (code === 49) state.bg = null;
    else if (colorName(code)) state.fg = colorName(code);
    else if (code === 38 || code === 48) {
      const mode = params[index + 1];
      let color: AnsiColor | null = null;
      let consumed = 0;
      if (mode === 5 && typeof params[index + 2] === 'number') {
        color = colorFrom256(params[index + 2]!);
        consumed = 2;
      } else if (mode === 2) {
        const r = params[index + 2] ?? 0;
        const g = params[index + 3] ?? 0;
        const b = params[index + 4] ?? 0;
        color =
          r > 200 && g > 200 && b > 200
            ? 'white'
            : r > 180
              ? 'red'
              : g > 180
                ? 'green'
                : b > 180
                  ? 'blue'
                  : null;
        consumed = 4;
      }
      if (color) {
        if (code === 38) state.fg = color;
        else state.bg = color;
      }
      index += consumed;
    }
  }
}

function spanClassName(state: AnsiState): string | null {
  const classes: string[] = [];
  if (state.fg) classes.push(`ansi-fg-${state.fg}`);
  if (state.bg) classes.push(`ansi-bg-${state.bg}`);
  if (state.bold) classes.push('ansi-bold');
  if (state.dim) classes.push('ansi-dim');
  if (state.italic) classes.push('ansi-italic');
  if (state.underline) classes.push('ansi-underline');
  return classes.length > 0 ? classes.join(' ') : null;
}

/** Parse SGR/OSC escape sequences into styled spans per output line. */
export function parseAnsiLines(text: string): AnsiSpan[][] {
  const lines: AnsiSpan[][] = [[]];
  const state = emptyAnsiState();
  let buffer = '';
  const pushText = (value: string) => {
    if (!value) return;
    const current = lines[lines.length - 1]!;
    const last = current[current.length - 1];
    const className = spanClassName(state);
    if (last && last.className === className) last.text += value;
    else current.push({ text: value, className });
  };
  const flushBuffer = () => {
    pushText(buffer);
    buffer = '';
  };
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === '\u001b') {
      flushBuffer();
      if (text[index + 1] === '[') {
        let end = index + 2;
        while (end < text.length && /[0-9;?]/.test(text[end]!)) end += 1;
        const final = text[end];
        if (final && /[A-Za-z]/.test(final)) {
          if (final === 'm') {
            const params = text
              .slice(index + 2, end)
              .split(';')
              .filter((part) => part !== '')
              .map((part) => Number.parseInt(part, 10))
              .filter((value) => Number.isFinite(value));
            applySgr(state, params.length > 0 ? params : [0]);
          }
          index = end + 1;
          continue;
        }
      } else if (text[index + 1] === ']') {
        const end = text.indexOf('\u0007', index + 2);
        const st = text.indexOf('\u001b\\', index + 2);
        const stop = end === -1 ? st : st === -1 ? end : Math.min(end, st);
        index = stop === -1 ? text.length : stop + (stop === end ? 1 : 2);
        continue;
      }
      index += 1;
      continue;
    }
    if (char === '\n') {
      flushBuffer();
      lines.push([]);
      index += 1;
      continue;
    }
    if (char === '\r') {
      index += 1;
      continue;
    }
    buffer += char;
    index += 1;
  }
  flushBuffer();
  if (lines.length > 1) {
    const last = lines[lines.length - 1]!;
    if (last.every((span) => span.text === '')) lines.pop();
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Line diffs
// ---------------------------------------------------------------------------

function contentLines(text: string): string[] {
  if (text === '') return [];
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  return body.split('\n');
}

interface DiffOp {
  kind: 'equal' | 'del' | 'add';
  text: string;
}

const MAX_LCS_CELLS = 260_000;

function diffOperations(oldLines: string[], newLines: string[]): DiffOp[] {
  const n = oldLines.length;
  const m = newLines.length;
  if (n * m > MAX_LCS_CELLS) {
    return [
      ...oldLines.map((text): DiffOp => ({ kind: 'del', text })),
      ...newLines.map((text): DiffOp => ({ kind: 'add', text })),
    ];
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        oldLines[i] === newLines[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: 'equal', text: oldLines[i]! });
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      ops.push({ kind: 'del', text: oldLines[i]! });
      i += 1;
    } else {
      ops.push({ kind: 'add', text: newLines[j]! });
      j += 1;
    }
  }
  while (i < n) ops.push({ kind: 'del', text: oldLines[i++]! });
  while (j < m) ops.push({ kind: 'add', text: newLines[j++]! });
  return ops;
}

/** Build unified hunks from old and new text (context lines included). */
export function buildUnifiedHunks(
  oldText: string | null,
  newText: string,
  context = 3,
): UnifiedDiffHunk[] {
  const ops = diffOperations(contentLines(oldText ?? ''), contentLines(newText));
  const changed = ops
    .map((op, index) => (op.kind === 'equal' ? -1 : index))
    .filter((index) => index >= 0);
  if (changed.length === 0) return [];
  const hunks: UnifiedDiffHunk[] = [];
  let oldLine = 1;
  let newLine = 1;
  const linePositions: { oldLine: number; newLine: number }[] = [];
  for (const op of ops) {
    linePositions.push({ oldLine, newLine });
    if (op.kind !== 'add') oldLine += 1;
    if (op.kind !== 'del') newLine += 1;
  }
  let cursor = 0;
  while (cursor < changed.length) {
    const startOp = Math.max(0, changed[cursor]! - context);
    let endOp = Math.min(ops.length - 1, changed[cursor]! + context);
    let next = cursor + 1;
    while (next < changed.length && changed[next]! - context <= endOp + 1) {
      endOp = Math.min(ops.length - 1, changed[next]! + context);
      next += 1;
    }
    const startPosition = linePositions[startOp]!;
    const lines: DiffHunkLine[] = [];
    let oldStart = startPosition.oldLine;
    let newStart = startPosition.newLine;
    let oldCount = 0;
    let newCount = 0;
    let currentOld = oldStart;
    let currentNew = newStart;
    for (let index = startOp; index <= endOp; index += 1) {
      const op = ops[index]!;
      if (op.kind === 'equal') {
        lines.push({ kind: 'context', oldLine: currentOld, newLine: currentNew, text: op.text });
        currentOld += 1;
        currentNew += 1;
        oldCount += 1;
        newCount += 1;
      } else if (op.kind === 'del') {
        lines.push({ kind: 'del', oldLine: currentOld, newLine: null, text: op.text });
        currentOld += 1;
        oldCount += 1;
      } else {
        lines.push({ kind: 'add', oldLine: null, newLine: currentNew, text: op.text });
        currentNew += 1;
        newCount += 1;
      }
    }
    if (lines.length === 0) {
      oldStart = 0;
      newStart = 0;
    }
    hunks.push({
      oldStart: oldCount === 0 ? 0 : oldStart,
      oldLines: oldCount,
      newStart: newCount === 0 ? 0 : newStart,
      newLines: newCount,
      lines,
    });
    cursor = next;
  }
  return hunks;
}

/** Parse a git unified diff for one file into hunks with line numbers. */
export function parseUnifiedDiff(diff: string): UnifiedDiffHunk[] {
  const hunks: UnifiedDiffHunk[] = [];
  const lines = diff.split('\n');
  let index = 0;
  while (index < lines.length) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[index]!);
    if (!header) {
      index += 1;
      continue;
    }
    const oldStart = Number.parseInt(header[1]!, 10);
    const oldLines = header[2] === undefined ? 1 : Number.parseInt(header[2], 10);
    const newStart = Number.parseInt(header[3]!, 10);
    const newLines = header[4] === undefined ? 1 : Number.parseInt(header[4], 10);
    const hunkLines: DiffHunkLine[] = [];
    let oldLine = oldStart;
    let newLine = newStart;
    index += 1;
    while (index < lines.length) {
      const line = lines[index]!;
      if (line.startsWith('@@ ') || line.startsWith('diff --git ')) break;
      if (line.startsWith('--- ') || line.startsWith('+++ ')) break;
      if (line.startsWith('\\')) {
        index += 1;
        continue;
      }
      const marker = line[0];
      if (marker === '+') {
        hunkLines.push({ kind: 'add', oldLine: null, newLine, text: line.slice(1) });
        newLine += 1;
      } else if (marker === '-') {
        hunkLines.push({ kind: 'del', oldLine, newLine: null, text: line.slice(1) });
        oldLine += 1;
      } else if (marker === ' ') {
        hunkLines.push({ kind: 'context', oldLine, newLine, text: line.slice(1) });
        oldLine += 1;
        newLine += 1;
      } else if (line === '') {
        // Trailing newline of the diff; stop when the hunk counts are satisfied.
        if (oldLine - oldStart >= oldLines && newLine - newStart >= newLines) break;
      } else {
        break;
      }
      index += 1;
    }
    hunks.push({ oldStart, oldLines, newStart, newLines, lines: hunkLines });
  }
  return hunks;
}

export function diffHunkTotals(hunks: readonly UnifiedDiffHunk[]): {
  added: number;
  removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'add') added += 1;
      if (line.kind === 'del') removed += 1;
    }
  }
  return { added, removed };
}

// ---------------------------------------------------------------------------
// Tool card derivations
// ---------------------------------------------------------------------------

function parseTodosInput(input: unknown): TodoItemView[] | null {
  const args = asRecord(input);
  const raw = args['todos'] ?? args['items'] ?? args['plan'];
  if (!Array.isArray(raw)) return null;
  const todos: TodoItemView[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const content = typeof item['content'] === 'string' ? item['content'].trim() : '';
    if (!content) continue;
    const rawStatus = typeof item['status'] === 'string' ? item['status'] : 'pending';
    const status =
      rawStatus === 'completed' || rawStatus === 'in_progress' || rawStatus === 'pending'
        ? rawStatus
        : rawStatus === 'in-progress' || rawStatus === 'active'
          ? 'in_progress'
          : 'pending';
    todos.push({ content, status });
  }
  return todos;
}

const TODO_STATUS_LABELS: Record<TodoItemView['status'], string> = {
  pending: 'Pending',
  in_progress: 'In progress',
  completed: 'Completed',
};

function buildTodoDetails(
  todos: readonly TodoItemView[],
  previous: readonly TodoItemView[] | null,
): TodoDetails {
  if (previous === null) {
    return {
      caption: 'Initial list',
      items: todos.map((todo) => ({ ...todo })),
      unchanged: [],
      empty: 'The to-do list is empty',
    };
  }
  const previousByContent = new Map(previous.map((item) => [item.content, item]));
  const currentContents = new Set(todos.map((item) => item.content));
  const retainedPositions = new Map(
    previous
      .filter((item) => currentContents.has(item.content))
      .map((item, index) => [item.content, index]),
  );
  const items: TodoCardItem[] = [];
  const unchanged: TodoItemView[] = [];
  let retainedIndex = 0;
  for (const todo of todos) {
    const before = previousByContent.get(todo.content);
    previousByContent.delete(todo.content);
    if (!before) {
      items.push({ ...todo, change: 'added' });
      continue;
    }
    const moved = (retainedPositions.get(todo.content) ?? 0) !== retainedIndex;
    retainedIndex += 1;
    if (before.status !== todo.status || moved) {
      items.push({
        ...todo,
        ...(before.status !== todo.status
          ? { previousStatus: TODO_STATUS_LABELS[before.status], change: 'updated' as const }
          : { change: 'moved' as const }),
      });
    } else {
      unchanged.push(todo);
    }
  }
  for (const removed of previousByContent.values()) {
    items.push({ ...removed, change: 'removed' });
  }
  return {
    caption: 'Changes since the previous list',
    items,
    unchanged,
    empty: items.length === 0 ? 'No changes to the list' : 'The to-do list is empty',
  };
}

function todoChangeSummary(details: TodoDetails): string | null {
  const added = details.items.filter((item) => item.change === 'added').length;
  const updated = details.items.filter((item) => item.change === 'updated').length;
  const removed = details.items.filter((item) => item.change === 'removed').length;
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} added`);
  if (updated > 0) parts.push(`${updated} updated`);
  if (removed > 0) parts.push(`${removed} removed`);
  return parts.length > 0
    ? parts.join(' · ')
    : details.caption === 'Initial list'
      ? null
      : 'No changes to the list';
}

function todoSummary(todos: readonly TodoItemView[]): { text: string; activeExtra: number } {
  const done = todos.filter((item) => item.status === 'completed').length;
  const active = todos.filter((item) => item.status === 'in_progress');
  const head = `${done}/${todos.length} completed`;
  if (active.length === 0) return { text: head, activeExtra: 0 };
  return {
    text: `${head} · ${active[0]!.content}`,
    activeExtra: Math.max(0, active.length - 1),
  };
}

function parseTerminalResult(output: ToolOutput | null): {
  text: string | undefined;
  exitCode: number | null | undefined;
  signal: string | undefined;
} {
  if (!output) return { text: undefined, exitCode: undefined, signal: undefined };
  let text = output.content;
  let exitCode: number | null | undefined;
  let signal: string | undefined;
  const signalMatch = /\n\[killed by signal: ([^\]\n]+)\]$/.exec(text);
  const exitMatch = /\n\[exit code: (-?\d+|null)\]$/.exec(text);
  if (signalMatch?.[1]) {
    signal = signalMatch[1];
    text = text.slice(0, signalMatch.index);
  } else if (exitMatch?.[1]) {
    exitCode = exitMatch[1] === 'null' ? null : Number.parseInt(exitMatch[1], 10);
    text = text.slice(0, exitMatch.index);
  }
  if (output.exitCode !== undefined) exitCode = output.exitCode;
  if (output.signal) signal = output.signal;
  if (exitCode === undefined && signal === undefined && output.isError) exitCode = null;
  return { text, exitCode, signal };
}

function terminalCard(
  title: string,
  input: Record<string, unknown>,
  output: ToolOutput | null,
  state: ToolRowState,
  cwd: string | null,
): ToolPresentation | null {
  const command = firstString(input, ['command', 'cmd', 'command_line', 'script']);
  if (!command) return null;
  const description = firstString(input, ['description']);
  const workdir = firstString(input, ['workdir', 'cwd']);
  const resolvedCwd = workdir
    ? cwd && !workdir.startsWith('/')
      ? `${cwd.replace(/\/+$/, '')}/${workdir}`
      : workdir
    : undefined;
  const background = input['run_in_background'] === true;
  const parsed = parseTerminalResult(output);
  const running = state === 'running';
  const exitCode = running ? undefined : parsed.exitCode;
  const failedExit =
    !running && ((exitCode !== undefined && exitCode !== 0) || parsed.signal !== undefined);
  const exitLabel = parsed.signal
    ? `signal ${parsed.signal}`
    : !running && exitCode !== undefined && exitCode !== null && exitCode !== 0
      ? `exit code ${exitCode}`
      : !running && exitCode === null && output?.isError
        ? 'no exit code'
        : null;
  const summary = description ?? firstLine(command);
  return {
    title,
    summary,
    summarySuffix: null,
    card: {
      kind: 'terminal',
      command,
      ...(description ? { description } : {}),
      ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
      ...(parsed.text !== undefined ? { output: parsed.text } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(parsed.signal ? { signal: parsed.signal } : {}),
      running,
      ...(background ? { background: true } : {}),
    },
    errorSummary: state === 'error' && !failedExit ? firstLine(output?.content ?? '') : null,
    exitLabel,
    diffTotals: null,
  };
}

function intendedDiffFiles(input: Record<string, unknown>): ToolDiffFile[] | null {
  const path = firstString(input, ['file_path', 'path', 'target_file']);
  if (!path) return null;
  const content = input['content'] ?? input['file_text'];
  if (typeof content === 'string') {
    return [{ path, oldText: null, newText: content }];
  }
  const edits = input['edits'];
  if (Array.isArray(edits)) {
    const files: ToolDiffFile[] = [];
    for (const entry of edits) {
      const edit = asRecord(entry);
      const oldText = edit['old_string'] ?? edit['old_str'];
      const newText = edit['new_string'] ?? edit['new_str'];
      if (typeof oldText === 'string' && typeof newText === 'string') {
        files.push({ path, oldText: oldText || null, newText });
      }
    }
    return files.length > 0 ? files : null;
  }
  const oldText = input['old_string'] ?? input['old_str'];
  const newText = input['new_string'] ?? input['new_str'];
  if (typeof oldText === 'string' && typeof newText === 'string') {
    return [{ path, oldText: oldText || null, newText }];
  }
  return null;
}

function diffCard(
  title: string,
  input: Record<string, unknown>,
  output: ToolOutput | null,
  state: ToolRowState,
  cwd: string | null,
): ToolPresentation | null {
  if (state === 'error') return null;
  const files = intendedDiffFiles(input);
  if (!files) {
    const patch = firstString(input, ['input', 'patch']);
    if (patch) {
      const pathMatch = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(patch);
      return {
        title,
        summary: pathMatch?.[1] ? displayPath(pathMatch[1].trim(), cwd) : 'Patch',
        summarySuffix: null,
        card: { kind: 'io', input: patch, output: output?.content ?? null },
        errorSummary: null,
        exitLabel: null,
        diffTotals: null,
      };
    }
    return null;
  }
  const displayFiles = files.map((file) => ({ ...file, path: displayPath(file.path, cwd) }));
  let added = 0;
  let removed = 0;
  for (const file of displayFiles) {
    const totals = diffHunkTotals(buildUnifiedHunks(file.oldText, file.newText));
    added += totals.added;
    removed += totals.removed;
  }
  const uniquePaths = [...new Set(displayFiles.map((file) => file.path))];
  return {
    title,
    summary: uniquePaths.join(', '),
    summarySuffix: null,
    card: {
      kind: 'diff',
      files: displayFiles,
      ...(output?.content ? { output: output.content } : {}),
    },
    errorSummary: null,
    exitLabel: null,
    diffTotals: { added, removed },
  };
}

interface ParsedRead {
  lines: { number: number; text: string }[];
  totalLines: number;
  path?: string;
}

function parseReadOutput(text: string): ParsedRead | null {
  const envelope =
    /<path>([^\n]*)<\/path>\s*<type>file<\/type>\s*<content>\n?([\s\S]*?)\n?<\/content>/u.exec(
      text,
    );
  if (envelope) {
    const body = envelope[2] ?? '';
    const footerMatch =
      /\(End of file - total (\d+) lines\)|\(Showing lines \d+-\d+ of (\d+)[^)]*\)|\(Output capped\. Showing lines \d+-\d+[^)]*\)/u.exec(
        body,
      );
    const footerIndex = footerMatch?.index ?? -1;
    const content = footerIndex >= 0 ? body.slice(0, footerIndex).replace(/\n+$/, '') : body;
    const lines: { number: number; text: string }[] = [];
    for (const rawLine of content.split('\n')) {
      const match = /^(\d+): ?(.*)$/.exec(rawLine);
      if (match?.[1]) lines.push({ number: Number.parseInt(match[1], 10), text: match[2] ?? '' });
    }
    if (lines.length > 0) {
      const footerTotal = footerMatch?.[1] ?? footerMatch?.[2];
      const totalLines = footerTotal
        ? Number.parseInt(footerTotal, 10)
        : lines[lines.length - 1]!.number;
      return { lines, totalLines, path: envelope[1] };
    }
  }
  const withoutReminders = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, '')
    .trim();
  if (!withoutReminders || withoutReminders.startsWith('<')) return null;
  const rawLines = withoutReminders.split('\n');
  const lines: { number: number; text: string }[] = [];
  for (const rawLine of rawLines) {
    const match = /^\s*(\d+)(?:→|\t|: |\s\|)\s?(.*)$/u.exec(rawLine);
    if (!match?.[1]) continue;
    lines.push({ number: Number.parseInt(match[1], 10), text: match[2] ?? '' });
  }
  if (lines.length === 0 || lines.length < rawLines.length / 2) return null;
  return { lines, totalLines: lines[lines.length - 1]!.number };
}

function readCard(
  title: string,
  input: Record<string, unknown>,
  output: ToolOutput | null,
  state: ToolRowState,
  cwd: string | null,
): ToolPresentation | null {
  const path = firstString(input, ['file_path', 'path', 'target_file']);
  const parsed = output && state === 'ok' ? parseReadOutput(output.content) : null;
  if (!path || !parsed) return null;
  const label = displayPath(path, cwd);
  return {
    title,
    summary: label,
    summarySuffix: null,
    card: {
      kind: 'read',
      label,
      lines: parsed.lines,
      totalLines: Math.max(parsed.totalLines, parsed.lines[parsed.lines.length - 1]?.number ?? 0),
    },
    errorSummary: null,
    exitLabel: null,
    diffTotals: null,
  };
}

interface ParsedSearch {
  mode: 'matches' | 'paths';
  files: SearchMatchGroup[];
  paths: string[];
  truncated: boolean;
  total: number;
}

function parseDshGrep(text: string): ParsedSearch | null {
  const trimmed = text.trim();
  if (trimmed === 'No matches found') {
    return { mode: 'matches', files: [], paths: [], truncated: false, total: 0 };
  }
  const header = /^Found (\d+)(?: of (\d+))? match(?:es)?\n*/u.exec(trimmed);
  if (!header) return null;
  const kept = Number.parseInt(header[1]!, 10);
  const total = header[2] ? Number.parseInt(header[2], 10) : kept;
  const truncated = header[2] !== undefined;
  const body = trimmed.slice(header[0].length).replace(/\n\n\(Full grep[\s\S]*$/u, '');
  const files: SearchMatchGroup[] = [];
  for (const section of body.split(/\n\s*\n/u)) {
    const lines = section.split('\n').filter((line) => line !== '');
    if (lines.length === 0) continue;
    const path = lines[0]!;
    const matches: SearchMatchGroup['matches'] = [];
    for (const line of lines.slice(1)) {
      const match = /^Line (\d+): ?(.*)$/u.exec(line);
      if (match?.[1]) {
        matches.push({ lineNumber: Number.parseInt(match[1], 10), line: match[2] ?? '' });
      }
    }
    if (matches.length > 0) files.push({ path, matches });
  }
  if (files.length === 0 && kept > 0) return null;
  return { mode: 'matches', files, paths: [], truncated, total };
}

function parseColonGrep(text: string): ParsedSearch | null {
  const byPath = new Map<string, SearchMatchGroup>();
  let total = 0;
  for (const rawLine of text.split('\n')) {
    const match = /^([^:\n]+):(\d+):(.*)$/u.exec(rawLine);
    if (!match?.[1] || !match[2]) continue;
    const lineNumber = Number.parseInt(match[2], 10);
    if (!Number.isInteger(lineNumber) || lineNumber < 1) continue;
    const path = match[1];
    const group = byPath.get(path) ?? { path, matches: [] };
    group.matches.push({ lineNumber, line: (match[3] ?? '').trimStart() });
    byPath.set(path, group);
    total += 1;
  }
  if (total === 0) return null;
  return { mode: 'matches', files: [...byPath.values()], paths: [], truncated: false, total };
}

function parsePathList(text: string): ParsedSearch | null {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        line !== '' &&
        !line.startsWith('(') &&
        !line.startsWith('Found ') &&
        !line.startsWith('No files'),
    );
  if (lines.length === 0) return null;
  const footer = /\(Showing (\d+) of (\d+)[^)]*\)/u.exec(text);
  const total = footer?.[2] ? Number.parseInt(footer[2], 10) : lines.length;
  const truncated = footer !== null;
  return { mode: 'paths', files: [], paths: lines, truncated, total };
}

function searchCard(
  kind: ToolKind,
  title: string,
  input: Record<string, unknown>,
  output: ToolOutput | null,
  state: ToolRowState,
): ToolPresentation | null {
  const query = firstString(input, ['pattern', 'query', 'path']);
  if (!query) return null;
  if (state !== 'ok' || !output || output.content.trim() === '') {
    return {
      title,
      summary: firstLine(query),
      summarySuffix: null,
      card: { kind: 'io', input: formatInput(input), output: output?.content ?? null },
      errorSummary: state === 'error' ? firstLine(output?.content ?? '') : null,
      exitLabel: null,
      diffTotals: null,
    };
  }
  const parsed =
    kind === 'grep'
      ? (parseDshGrep(output.content) ?? parseColonGrep(output.content))
      : parsePathList(output.content);
  if (!parsed) return null;
  return {
    title,
    summary: firstLine(query),
    summarySuffix: null,
    card: {
      kind: 'search',
      ...parsed,
    },
    errorSummary: null,
    exitLabel: null,
    diffTotals: null,
  };
}

function todoCard(
  title: string,
  input: Record<string, unknown>,
  output: ToolOutput | null,
  state: ToolRowState,
  previous: readonly TodoItemView[] | null,
): { presentation: ToolPresentation; todos: TodoItemView[] } | null {
  const todos = parseTodosInput(input);
  if (!todos || state === 'error') return null;
  const details = buildTodoDetails(todos, previous);
  const summary = todoSummary(todos);
  const changeSummary = todoChangeSummary(details);
  const suffixParts = [
    changeSummary,
    summary.activeExtra > 0 ? `+${summary.activeExtra}` : null,
  ].filter((part): part is string => part !== null);
  return {
    todos,
    presentation: {
      title,
      summary: summary.text,
      summarySuffix: suffixParts.length > 0 ? suffixParts.join(' · ') : null,
      card: { kind: 'todo', todos, details },
      errorSummary: null,
      exitLabel: null,
      diffTotals: null,
    },
  };
}

function firstArgumentSummary(input: Record<string, unknown>): string {
  for (const value of Object.values(input)) {
    if (typeof value === 'string' && value.trim() !== '') return firstLine(value);
  }
  return '';
}

function plainRow(
  title: string,
  name: string,
  summary: string,
  input: unknown,
  output: ToolOutput | null,
  state: ToolRowState,
): ToolPresentation {
  return {
    title,
    summary,
    summarySuffix: null,
    card: { kind: 'io', input: formatInput(input), output: output?.content ?? null },
    errorSummary: state === 'error' ? firstLine(output?.content ?? '') : null,
    exitLabel: null,
    diffTotals: null,
  };
}

export interface DeriveToolInput {
  name: string;
  input: unknown;
  output: ToolOutput | null;
  state: ToolRowState;
  cwd: string | null;
  previousTodos: readonly TodoItemView[] | null;
}

export function deriveToolPresentation(derive: DeriveToolInput): {
  presentation: ToolPresentation;
  todos: TodoItemView[] | null;
} {
  const kind = classifyTool(derive.name);
  const title = TOOL_TITLES[kind];
  const args = asRecord(derive.input);
  const cwd = derive.cwd;

  if (kind === 'bash') {
    const terminal = terminalCard(title, args, derive.output, derive.state, cwd);
    if (terminal) return { presentation: terminal, todos: null };
  }
  if (kind === 'write' || kind === 'edit') {
    const diff = diffCard(title, args, derive.output, derive.state, cwd);
    if (diff) return { presentation: diff, todos: null };
  }
  if (kind === 'read') {
    const card = readCard(title, args, derive.output, derive.state, cwd);
    if (card) return { presentation: card, todos: null };
    const path = firstString(args, ['file_path', 'path', 'target_file']);
    if (path) {
      return {
        presentation: plainRow(
          title,
          derive.name,
          displayPath(path, cwd),
          derive.input,
          derive.output,
          derive.state,
        ),
        todos: null,
      };
    }
  }
  if (kind === 'grep' || kind === 'glob') {
    const card = searchCard(kind, title, args, derive.output, derive.state);
    if (card) return { presentation: card, todos: null };
  }
  if (kind === 'todo') {
    const card = todoCard(title, args, derive.output, derive.state, derive.previousTodos);
    if (card) return { presentation: card.presentation, todos: card.todos };
    const summary = firstArgumentSummary(args) || derive.name;
    return {
      presentation: plainRow(
        title,
        derive.name,
        summary,
        derive.input,
        derive.output,
        derive.state,
      ),
      todos: null,
    };
  }
  if (kind === 'fileChange') {
    const changes = Array.isArray(args['changes']) ? args['changes'] : [];
    const paths = changes
      .map((change) => {
        const record = asRecord(change);
        return typeof record['path'] === 'string' ? displayPath(record['path'], cwd) : null;
      })
      .filter((path): path is string => path !== null);
    const summary = paths.length > 0 ? paths.join(', ') : firstArgumentSummary(args) || derive.name;
    return {
      presentation: plainRow(
        title,
        derive.name,
        summary,
        derive.input,
        derive.output,
        derive.state,
      ),
      todos: null,
    };
  }
  if (kind === 'webFetch') {
    const url = firstString(args, ['url']);
    if (url) {
      return {
        presentation: plainRow(title, derive.name, url, derive.input, derive.output, derive.state),
        todos: null,
      };
    }
  }
  if (kind === 'webSearch' || kind === 'question' || kind === 'other') {
    const summary = firstArgumentSummary(args);
    const combined = [derive.name, summary].filter(Boolean).join(' · ');
    return {
      presentation: plainRow(
        title,
        derive.name,
        combined,
        derive.input,
        derive.output,
        derive.state,
      ),
      todos: null,
    };
  }
  return {
    presentation: plainRow(
      title,
      derive.name,
      firstArgumentSummary(args) || derive.name,
      derive.input,
      derive.output,
      derive.state,
    ),
    todos: null,
  };
}
