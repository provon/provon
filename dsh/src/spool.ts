import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { Logger } from './dsh-types.js';
import { errorMessage } from './content.js';

const MAX_SPOOL_FILES = 100;

/**
 * Bounded-effort disk queue for trace batches that could not reach Provon.
 * Files hold plain span arrays so a later build can still replay them; a
 * corrupt file is discarded rather than blocking the queue.
 */
export class SpanSpool {
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly directory: string,
    private readonly logger?: Logger,
  ) {}

  async write(spans: readonly OTelSpan[]): Promise<void> {
    if (spans.length === 0) return;
    const payload = JSON.stringify(spans);
    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(this.directory, { recursive: true });
        const name = `${Date.now()}-${randomBytes(6).toString('hex')}.json`;
        await writeFile(path.join(this.directory, name), payload, {
          encoding: 'utf8',
          mode: 0o600,
        });
        await this.trim();
      })
      .catch((error: unknown) => {
        this.logger?.warn(`Provon trace spool write failed: ${errorMessage(error)}`);
      });
    await this.writeChain;
  }

  async drain(send: (spans: readonly OTelSpan[]) => Promise<void>): Promise<void> {
    let names: string[];
    try {
      await mkdir(this.directory, { recursive: true });
      names = (await readdir(this.directory)).filter((name) => name.endsWith('.json')).sort();
    } catch {
      return;
    }

    for (const name of names) {
      const file = path.join(this.directory, name);
      let spans: unknown;
      try {
        spans = JSON.parse(await readFile(file, 'utf8'));
      } catch (error) {
        // A crash can leave a partial file behind; discard it or the whole
        // queue would block on the same unreadable batch forever.
        this.logger?.debug?.(`Provon dropped a corrupt spool file: ${errorMessage(error)}`);
        await safeUnlink(file);
        continue;
      }
      if (!Array.isArray(spans)) {
        await safeUnlink(file);
        continue;
      }
      try {
        await send(spans as OTelSpan[]);
      } catch (error) {
        this.logger?.debug?.(`Provon trace spool drain stopped: ${errorMessage(error)}`);
        return;
      }
      await safeUnlink(file);
    }
  }

  /** Keep the offline queue bounded; the oldest batch is dropped first. */
  private async trim(): Promise<void> {
    const names = (await readdir(this.directory)).filter((name) => name.endsWith('.json')).sort();
    if (names.length <= MAX_SPOOL_FILES) return;
    for (const name of names.slice(0, names.length - MAX_SPOOL_FILES)) {
      await safeUnlink(path.join(this.directory, name));
    }
  }
}

async function safeUnlink(file: string): Promise<void> {
  try {
    await unlink(file);
  } catch {
    /* already gone */
  }
}
