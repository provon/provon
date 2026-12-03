import type { OTelSpan } from '@provon/telemetry-schema';
import type { Logger } from './dsh-types.js';
import { errorMessage } from './content.js';
import type { SpanSpool } from './spool.js';

const MAX_BATCH_SPANS = 64;

/** Batches projected spans and spools the batch when Provon cannot accept it. */
export class SpanExporter {
  private pending: OTelSpan[] = [];
  private inFlight = false;

  constructor(
    private readonly send: (spans: readonly OTelSpan[]) => Promise<void>,
    private readonly spool: SpanSpool,
    private readonly logger?: Logger,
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
      await this.send(batch);
    } catch (error) {
      this.logger?.warn(`Provon trace export failed; queued locally: ${errorMessage(error)}`);
      await this.spool.write(batch);
    } finally {
      this.inFlight = false;
    }
  }

  async drainSpool(): Promise<void> {
    await this.spool.drain(this.send);
  }

  get pendingCount(): number {
    return this.pending.length;
  }
}
