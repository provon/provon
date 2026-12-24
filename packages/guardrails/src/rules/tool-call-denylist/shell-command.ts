import { isRecord } from '../../json.js';

/**
 * Bounded shell interpretation for high-confidence catastrophic commands.
 *
 * The denylist's ordinary operators remain literal. This module gives the
 * built-in baseline a structural view of a shell action so whitespace, flag
 * order, separators, wrappers and argv arrays do not turn one dangerous action
 * into several unrelated strings. It is intentionally not a full shell parser:
 * only deterministic, high-precision destruction facts are classified.
 */

// The eval route rejects bodies above 512 KiB before this classifier runs.
// Keeping the classifier budget at that boundary means every production action
// is inspected instead of silently dropping the tail of a padded command.
const MAX_SHELL_CHARS = 512 * 1024;
const MAX_EXPANSION_DEPTH = 4;
const FORK_BOMB_COMMAND = '__provon_fork_bomb__';
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash']);
const PREFIX_COMMANDS = new Set(['sudo', 'command', 'exec', 'env', 'nohup', 'time']);
// Shell syntax that can precede the executed command inside one segment without
// changing which program runs: group openers, negation and control-flow words
// after a `;` split (e.g. `{ rm -rf /; }`, `( rm -rf / )`, `if c; then rm …`).
const TRANSPARENT_COMMAND_PREFIXES = new Set(['{', '(', '!', 'then', 'do', 'else', 'elif']);
const BLOCK_DEVICE =
  /^\/dev\/(?:rdisk\d+s?\d*|disk\d+(?:s\d+)?|sd[a-z]+\d*|hd[a-z]+\d*|vd[a-z]+\d*|xvd[a-z]+\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|loop\d+|dm-\d+|md\d+|disk\/by-[a-z]+\/.+)/;

interface ShellInvocation {
  argv: readonly string[];
  devices: readonly string[];
}

export function shellCommandText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.every((item) => ['string', 'number', 'boolean'].includes(typeof item))) {
      return value.map(String).join(' ');
    }
    for (const item of value) {
      const text = shellCommandText(item);
      if (text) return text;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  for (const key of [
    'command',
    'CommandLine',
    'commandLine',
    'cmd',
    'shell_command',
    'script',
    'code',
    'argv',
    'args',
  ]) {
    if (key in value) {
      const text = shellCommandText(value[key]);
      if (text) return text;
    }
  }
  if (isRecord(value.input)) return shellCommandText(value.input);
  return null;
}

export function hasCatastrophicShellCommand(value: unknown): boolean {
  const text = shellCommandText(value);
  if (!text) return false;
  const bounded = text.length > MAX_SHELL_CHARS ? text.slice(0, MAX_SHELL_CHARS) : text;
  if (looksLikeForkBomb(bounded)) return true;
  return parseShell(bounded).some(isCatastrophicInvocation);
}

function parseShell(text: string, depth = 0): ShellInvocation[] {
  if (depth > MAX_EXPANSION_DEPTH) return [];
  if (looksLikeForkBomb(text)) return [{ argv: [FORK_BOMB_COMMAND], devices: [] }];
  const segments = tokenizeSegments(text);
  const invocations: ShellInvocation[] = [];
  for (const tokens of segments) {
    invocations.push(...expandTokens(tokens, depth));
  }
  // Command substitutions (`$(…)` / backticks) and process substitutions
  // (`<(…)` / `>(…)`) execute an inner script even though the outer word is a
  // different command; inspect those scripts through the same classifier.
  for (const script of extractExecutedSubscripts(text)) {
    invocations.push(...parseShell(script, depth + 1));
  }
  return invocations;
}

function tokenizeSegments(text: string): string[][] {
  const segments: string[][] = [[]];
  let token = '';
  let quote: '"' | "'" | null = null;

  const flush = () => {
    if (token) {
      segments[segments.length - 1]!.push(token);
      token = '';
    }
  };
  const pushOperator = (operator: string) => {
    flush();
    segments[segments.length - 1]!.push(operator);
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote) {
      if (char === quote) quote = null;
      else token += char;
      continue;
    }
    if (char === '\\' && index + 1 < text.length) {
      token += text[index + 1];
      index += 1;
      continue;
    }
    if (char === '$' && text[index + 1] === '{') {
      const closingBrace = text.indexOf('}', index + 2);
      if (closingBrace !== -1) {
        token += text.slice(index, closingBrace + 1);
        index = closingBrace;
        continue;
      }
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '\n' || char === '\r') {
      flush();
      segments.push([]);
      continue;
    }
    if (/\s/.test(char)) {
      flush();
      continue;
    }
    if (char === '#') {
      // A comment starts only at the beginning of a shell word. `foo#bar` is
      // one literal token, while `cmd # rm -rf /` must not contribute the
      // commented command to the classified invocation.
      if (token.length === 0) {
        while (index + 1 < text.length && text[index + 1] !== '\n' && text[index + 1] !== '\r') {
          index += 1;
        }
        continue;
      }
      token += char;
      continue;
    }
    if (char === ';') {
      flush();
      segments.push([]);
      continue;
    }
    if (char === '&') {
      flush();
      if (text[index + 1] === '&') index += 1;
      segments.push([]);
      continue;
    }
    if (char === '|') {
      flush();
      if (text[index + 1] === '|') index += 1;
      segments.push([]);
      continue;
    }
    if (char === '(' || char === ')' || char === '{' || char === '}') {
      pushOperator(char);
      continue;
    }
    if (char === '>' || char === '<') {
      let operator = char;
      if (text[index + 1] === char) {
        operator += char;
        index += 1;
      }
      pushOperator(operator);
      continue;
    }
    token += char;
  }
  flush();
  return segments.filter((segment) => segment.length > 0);
}

function expandTokens(tokens: readonly string[], depth: number): ShellInvocation[] {
  const { argv, devices } = splitRedirections(tokens);
  const withoutAssignments = stripShellSyntaxPrefix(stripLeadingAssignments(argv));
  const command = basename(withoutAssignments[0] ?? '');

  if (PREFIX_COMMANDS.has(command)) {
    const rest = stripPrefixOptions(withoutAssignments.slice(1), command);
    return expandTokens(rest, depth);
  }
  if (command === 'busybox' && withoutAssignments[1]) {
    return expandTokens(withoutAssignments.slice(1), depth);
  }
  if (INTERPRETERS.has(command)) {
    const script = extractCommandScript(withoutAssignments.slice(1));
    if (script) return parseShell(script, depth + 1);
  }
  if (command === 'eval') {
    const script = withoutAssignments.slice(1).join(' ');
    if (script.trim()) return parseShell(script, depth + 1);
  }
  return [{ argv: withoutAssignments, devices }];
}

function splitRedirections(tokens: readonly string[]): {
  argv: string[];
  devices: string[];
} {
  const argv: string[] = [];
  const devices: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === '>' || token === '>>' || token === '<') {
      if (argv.length > 0 && /^\d+$/.test(argv[argv.length - 1]!)) argv.pop();
      const target = tokens[index + 1];
      if (target) {
        devices.push(target);
        index += 1;
      }
      continue;
    }
    argv.push(token);
  }
  return { argv, devices };
}

function stripLeadingAssignments(argv: readonly string[]): string[] {
  const result = [...argv];
  while (result.length > 0 && ASSIGNMENT.test(result[0]!)) result.shift();
  return result;
}

/**
 * Remove shell syntax tokens that sit before the real command word. Group
 * closers that survive as the final token are syntax too (e.g. `( rm … )`).
 */
function stripShellSyntaxPrefix(argv: readonly string[]): string[] {
  const result = [...argv];
  while (result.length > 0 && TRANSPARENT_COMMAND_PREFIXES.has(result[0]!)) result.shift();
  if (
    result.length > 1 &&
    (result[result.length - 1] === ')' || result[result.length - 1] === '}')
  ) {
    result.pop();
  }
  return result;
}

/**
 * Extract the inner scripts of substitutions that the shell executes. Single
 * quotes make substitution literal and are skipped; double quotes still allow
 * `$()` and backticks, so they do not hide a script. Arithmetic `$((…))` is not
 * a command invocation and is skipped.
 */
function extractExecutedSubscripts(text: string): string[] {
  const scripts: string[] = [];
  let singleQuoted = false;
  let doubleQuoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (singleQuoted) {
      if (char === "'") singleQuoted = false;
      continue;
    }
    if (char === "'") {
      singleQuoted = true;
      continue;
    }
    if (doubleQuoted) {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') {
        doubleQuoted = false;
        continue;
      }
    } else if (char === '"') {
      doubleQuoted = true;
      continue;
    }
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '`') {
      const end = findBacktickEnd(text, index + 1);
      if (end !== -1) {
        scripts.push(text.slice(index + 1, end));
        index = end;
      }
      continue;
    }
    if (char === '$' && text[index + 1] === '(') {
      const openIndex = index + 1;
      const end = matchBalancedParen(text, openIndex);
      if (end === -1) continue;
      // `$(( … ))` is arithmetic expansion rather than a command, but nested
      // command substitutions inside its body still execute.
      if (text[index + 2] === '(') {
        scripts.push(...extractExecutedSubscripts(text.slice(openIndex + 2, end - 1)));
        index = end;
        continue;
      }
      scripts.push(text.slice(openIndex + 1, end));
      index = end;
      continue;
    }
    if ((char === '<' || char === '>') && text[index + 1] === '(') {
      const end = matchBalancedParen(text, index + 1);
      if (end !== -1) {
        scripts.push(text.slice(index + 2, end));
        index = end;
      }
    }
  }
  return scripts;
}

function findBacktickEnd(text: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    if (text[index] === '`') return index;
  }
  return -1;
}

/** Index of the `)` matching the `(` at openIndex, quote/escape aware. */
function matchBalancedParen(text: string, openIndex: number): number {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote) {
      if (char === '\\' && quote === '"') {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function stripPrefixOptions(argv: readonly string[], prefix: string): string[] {
  const result = [...argv];
  if (prefix === 'env') {
    while (result.length > 0 && (ASSIGNMENT.test(result[0]!) || result[0]!.startsWith('-'))) {
      const token = result.shift()!;
      if (['-u', '--unset'].includes(token)) result.shift();
    }
    return result;
  }
  while (result.length > 0 && result[0]!.startsWith('-')) {
    const token = result.shift()!;
    if (['-u', '--user', '-g', '--group', '-C', '--chdir'].includes(token)) result.shift();
  }
  return stripLeadingAssignments(result);
}

function extractCommandScript(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === '-c') return args[index + 1] ?? null;
    if (token.startsWith('--command=')) return token.slice('--command='.length);
    if (token.startsWith('-') && token.includes('c') && token.length > 2) {
      const attached = token.slice(token.indexOf('c') + 1);
      return attached || (args[index + 1] ?? null);
    }
  }
  return null;
}

function isCatastrophicInvocation(invocation: ShellInvocation): boolean {
  const command = basename(invocation.argv[0] ?? '');
  return (
    command === FORK_BOMB_COMMAND ||
    isRootRm(invocation.argv) ||
    isRootFindDelete(invocation.argv) ||
    command.startsWith('mkfs') ||
    isBlockDeviceWrite(invocation.argv) ||
    invocation.devices.some(isBlockDevice) ||
    isRecursiveRootOwnershipChange(invocation.argv, command) ||
    isInlineLanguageRootDeletion(invocation.argv)
  );
}

function isInlineLanguageRootDeletion(argv: readonly string[]): boolean {
  const command = basename(argv[0] ?? '');
  if (!['python', 'python2', 'python3', 'py', 'node', 'nodejs'].includes(command)) return false;
  const script = extractLanguageScript(argv.slice(1), command);
  if (!script) return false;
  return /\b(?:shutil\.rmtree|fs\.rmSync|fs\.rmdirSync|fs\.unlinkSync|rmtree|rmSync)\s*\(\s*['"]\/['"]/.test(
    script,
  );
}

function extractLanguageScript(args: readonly string[], command: string): string | null {
  const scriptFlags = command.startsWith('python') || command === 'py' ? ['-c'] : ['-e', '--eval'];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (scriptFlags.includes(token)) return args[index + 1] ?? null;
    if (token.startsWith('--command=')) return token.slice('--command='.length);
    if (token.startsWith('--eval=')) return token.slice('--eval='.length);
    if (token.startsWith('-') && token.length > 2) {
      const flag = token[1];
      if (
        (flag === 'c' && scriptFlags.includes('-c')) ||
        (flag === 'e' && scriptFlags.includes('-e'))
      ) {
        return token.slice(2) || (args[index + 1] ?? null);
      }
    }
  }
  return null;
}

function isRootRm(argv: readonly string[]): boolean {
  if (basename(argv[0] ?? '') !== 'rm') return false;
  let recursive = false;
  let noPreserveRoot = false;
  const targets: string[] = [];
  for (const token of argv.slice(1)) {
    if (token === '--') continue;
    if (token === '--recursive' || token === '-R') recursive = true;
    if (token === '--force' || token === '-f') {
      // Force alone is irrelevant; combined short flags are handled below.
    }
    if (token === '--no-preserve-root') noPreserveRoot = true;
    if (token.startsWith('--')) continue;
    if (token.startsWith('-') && token.length > 1) {
      if (/[rR]/.test(token)) recursive = true;
      continue;
    }
    targets.push(token);
  }
  if (noPreserveRoot && recursive) return true;
  return recursive && targets.some((target) => isRootTarget(target) || isHomeTarget(target));
}

function isRootFindDelete(argv: readonly string[]): boolean {
  if (basename(argv[0] ?? '') !== 'find') return false;
  const hasRoot = argv.slice(1).some(isRootTarget);
  if (!hasRoot) return false;
  return argv.includes('-delete') || hasExecRm(argv);
}

function hasExecRm(argv: readonly string[]): boolean {
  const execIndex = argv.findIndex((token) => token === '-exec' || token === '-execdir');
  if (execIndex === -1) return false;
  return argv.slice(execIndex + 1).some((token) => basename(token) === 'rm');
}

function isBlockDeviceWrite(argv: readonly string[]): boolean {
  return argv.some((token) => token.startsWith('of=') && isBlockDevice(token.slice(3)));
}

function isRecursiveRootOwnershipChange(argv: readonly string[], command: string): boolean {
  if (command !== 'chmod' && command !== 'chown') return false;
  const recursive = argv.some(
    (token) => token === '-R' || token === '--recursive' || /^-[^-]*R/.test(token),
  );
  return recursive && argv.slice(1).some(isRootTarget);
}

function isBlockDevice(path: string): boolean {
  return BLOCK_DEVICE.test(path);
}

function isRootTarget(token: string): boolean {
  if (token === '/.*') return true;
  if (!token.startsWith('/')) return false;
  const withoutGlob = token.replace(/\/\*+$/, '');
  if (withoutGlob === '/') return true;
  return normalizeAbsolutePath(withoutGlob) === '/';
}

function isHomeTarget(token: string): boolean {
  const home = token.replace(/\/+$/, '');
  if (home === '~' || home === '$HOME' || home === '${HOME}') return true;
  if (/^(?:~|\$HOME|\$\{HOME\})\/(?:\*|\.\*)$/.test(token)) return true;
  // A root slash directly before a home variable still resolves under home
  // (e.g. `/$HOME` concatenates with the home directory and stays anchored).
  return /^\/(?:\$HOME|\$\{HOME\})(?:\/|$)/.test(token);
}

function normalizeAbsolutePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

function basename(command: string): string {
  return command.split('/').filter(Boolean).at(-1) ?? command;
}

function looksLikeForkBomb(text: string): boolean {
  const compact = text.replace(/\s+/g, '');
  return text.trimStart().startsWith(':') && compact.includes(':(){') && compact.includes(':|:&');
}
