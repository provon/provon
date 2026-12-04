import type { OTelSpan } from '@provon/telemetry-schema';
import type { Logger } from './dsh-types.js';
import { errorMessage } from './content.js';
import type { SpanSpool } from './spool.js';

const MAX_BATCH_SPANS = 64;

/** Batches projected spans and spools the batch when Provon cannot accept it. */
export class SpanExporter {
  private pending: OTelSpan[] = [];
  private inFlight = false;
  private draining = false;

  constructor(
    private readonly send: (spans: readonly OTelSpan[]) => Promise<void>,
    private readonly spool: SpanSpool,
    private readonly logger?: Logger,
    private readonly onFailure?: (error: unknown) => void,
  ) {}

  push(spans: readonly OTelSpan[]): void {
    if (spans.length === 0) return;
    this.pending.push(...spans);
    if (this.pending.length >= MAX_BATCH_SPANS) void this.flush();
  }

  async flush(): Promise<void> {
    if (this.inFlight || this.pending.length === 0) return;
    this.inFlight = true;
    const batch = this.pending.splice(0);
    try {
      for (let offset = 0; offset < batch.length; offset += MAX_BATCH_SPANS) {
        const chunk = batch.slice(offset, offset + MAX_BATCH_SPANS);
        try {
          await this.deliver(chunk);
        } catch (error) {
          this.logger?.warn(`Provon trace export failed; queued locally: ${errorMessage(error)}`);
          await this.spool.write(batch.slice(offset));
          break;
        }
      }
    } finally {
      this.inFlight = false;
    }
  }

  async drainSpool(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      await this.spool.drain((spans) => this.deliver(spans));
    } finally {
      this.draining = false;
    }
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  private async deliver(spans: readonly OTelSpan[]): Promise<void> {
    try {
      await this.send(spans);
    } catch (error) {
      this.onFailure?.(error);
      throw error;
    }
  }
}
