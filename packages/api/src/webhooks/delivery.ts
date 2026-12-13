import { signWebhookRequest } from './signing.js';

export const WEBHOOK_TIMEOUT_MS = 10_000;
const MAX_ERROR_BODY_CHARS = 512;

export interface WebhookDeliveryResult {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
}

export interface DeliverWebhookInput {
  url: string;
  /** Plaintext signing secret (`whsec_...`). */
  secret: string;
  eventId: string;
  /** Unix seconds for the signature timestamp. */
  timestampSeconds: number;
  body: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Perform one signed POST. Redirects are refused (`redirect: 'error'`) so a
 * compromised or careless endpoint cannot bounce the signed payload to an
 * internal destination. Network and timeout failures resolve with an error
 * result rather than throwing so the caller can persist the retry state.
 */
export async function deliverWebhook(input: DeliverWebhookInput): Promise<WebhookDeliveryResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const signature = await signWebhookRequest({
    secret: input.secret,
    id: input.eventId,
    timestamp: input.timestampSeconds,
    body: input.body,
  });
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'Provon-Webhooks/1',
    'webhook-id': input.eventId,
    'webhook-timestamp': String(input.timestampSeconds),
    'webhook-signature': signature,
  };
  try {
    const response = await fetchImpl(input.url, {
      method: 'POST',
      headers,
      body: input.body,
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs ?? WEBHOOK_TIMEOUT_MS),
    });
    if (response.status >= 200 && response.status < 300) {
      return { ok: true, statusCode: response.status, error: null };
    }
    let detail = '';
    try {
      detail = (await response.text()).slice(0, MAX_ERROR_BODY_CHARS);
    } catch {
      // Response body is optional for error reporting.
    }
    return {
      ok: false,
      statusCode: response.status,
      error: `Endpoint responded ${response.status}${detail ? `: ${detail}` : ''}`,
    };
  } catch (error) {
    return {
      ok: false,
      statusCode: null,
      error: errorMessage(error),
    };
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, MAX_ERROR_BODY_CHARS);
  return String(error).slice(0, MAX_ERROR_BODY_CHARS);
}
