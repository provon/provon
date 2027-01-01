import { spawn, type ChildProcess } from 'node:child_process';

const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export class ProbeProcessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProbeProcessError';
  }
}

export interface ProbeProcessInput {
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** Written to stdin, which is then closed. */
  stdin?: string;
  /** Stop as soon as the captured output already answers the probe. */
  done?: (stdout: string) => boolean;
  timeoutMs: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

/** Kill a probe process and, on POSIX, the process group it leads. */
export function killProbeProcess(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      child.kill('SIGKILL');
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // The process already exited.
    }
  }
}

/**
 * Run a short-lived agent CLI probe, capture its stdout, and bound the run by time
 * and output size. The child is killed once `done` accepts the output or the probe fails.
 */
export function runProbeProcess(input: ProbeProcessInput): Promise<string> {
  if (input.signal?.aborted) {
    return Promise.reject(new ProbeProcessError('Probe was aborted.'));
  }
  const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(input.command, [...input.args], {
        env: input.env,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (cause) {
      reject(new ProbeProcessError(`Could not start ${input.command}: ${String(cause)}`));
      return;
    }

    let stdout = '';
    let stdoutBytes = 0;
    let stderrTail = '';
    let settled = false;

    function settle(error: ProbeProcessError | null, finalStdout?: string): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', abortProbe);
      child.stdout?.removeAllListeners();
      child.stderr?.removeAllListeners();
      child.removeAllListeners();
      if (error) {
        killProbeProcess(child);
        reject(error);
        return;
      }
      resolve(finalStdout ?? stdout);
    }

    function abortProbe(): void {
      settle(new ProbeProcessError('Probe was aborted.'));
    }

    input.signal?.addEventListener('abort', abortProbe, { once: true });

    const timer = setTimeout(() => {
      settle(new ProbeProcessError(`${input.command} did not answer within ${input.timeoutMs}ms.`));
    }, input.timeoutMs);

    child.once('error', (cause) => {
      settle(new ProbeProcessError(`Could not start ${input.command}: ${cause.message}`));
    });
    child.once('close', (code) => {
      if (code !== 0) {
        const stderr = stderrTail.trim();
        settle(
          new ProbeProcessError(
            `${input.command} exited with code ${code ?? 'unknown'}${stderr ? `: ${stderr}` : '.'}`,
          ),
        );
        return;
      }
      settle(null);
    });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (settled) return;
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes > maxOutputBytes) {
        settle(new ProbeProcessError(`${input.command} wrote too much output.`));
        return;
      }
      stdout += chunk;
      if (input.done?.(stdout)) {
        settle(null);
        killProbeProcess(child);
      }
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-4_000);
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input.stdin ?? '');
  });
}
