/**
 * Embedded, offline-displayable media and multilingual content for the demo
 * telemetry seed.
 *
 * The diagrams here are original PNGs generated for this seed: a client ->
 * gateway -> model attribution sketch, a token-latency bar chart, and a
 * timeout -> retry -> recovered timeline. They are embedded as `data:` URIs so
 * the Workbench trace transcript renders real pictures without depending on any
 * remote image host. Each payload is a small (few KB) hand-authored PNG, well
 * under the per-span string budget, and the observability attachment
 * externalizer recognizes `data:image/png;base64,...` URIs natively.
 */
import type { JsonValue } from '@provon/telemetry-schema';

export const SEED_IMAGE_ARCHITECTURE =
  'data:image/png;base64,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';

export const SEED_IMAGE_LATENCY =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMAAAAB4CAIAAAArJ2pIAAAFmklEQVR42u3cfUzUdRzA8c/d6bEc4ErT5gx60hVaSQ1nqJGg8RBw8iApLgXKaepQAscMFLS0BDWfy2HaBENTwiWiiAiF0tAa1sqJwnzAiBBJBeE4j7v+OLou7g6ZDy3l/Rp/3I7vfX/7Hm+/v9/9dlOh1ekFuF1K3gIQEAgIBAQCAggIBIQHIaB1Gz+3+fwQN887OaS9l9s73L041t1dEQHZtv4e/EX/P4fDvQ0obdWmGy0tEZEz6y83RE6brQmLipw2u/5yg3lAQ0PjaxPCKs9UX712fXbswvApMzRhURUnfzH/m16etm5iePS418PzDxZZz195pjoodPqrPiGbMzItD9fN2Robr0bPiAuZFBMRObOhodHHL+Lc+Ysi0tTcPGpsoNFoNB9oyYerg0Ona8KiLtb81sUw0/xe40NN81uv2nKXMj8e4uY5771FGVt39NyCtDq9vZ/Hnxmp1emjZyZkZudqdfrM7NyYWQtMzzfdaA0IiTpcXKbV6d+dl1xWXqHV6avP1XiOCzG9dqCr+9qN27Q6fWXV+efcva2njU1ILTl6vK7+ytDnvSyf7+ZsM+YkZu/ep9Xpt2XtiU1IXbk2Y/X6LVqdfldOXlJquvlYA1zcd+XkaXX6rJ17J0+b28Uw0/y/nq42zW9z1Z2WYHrhgcLvungPH/ifW19El31/QhPkKyKaIN9jZcdNTyYmLQsPCRgzeqSIlHx77IPln4RMipk7P6mlpbW93SAiBoNx8psTRcTVZXDT9WbraRe/H1dVdW79pq1Nzf/6bTdnKz1aHhgwXkQiwoKTF84P1fgXHCoRkQMFxSEaf/NsCoUE+PmISHDg6z/8+JO9YUZjx/xPP+Vqmt/mqs0Mf29dKpXSa+yonnwK63XLERbbfIc23c3TlVUiEjk5VET0+vadWZ86ODgYDIbyExUqlVJE1OrefZ2dzH9Fa+/Mig8MmPB2dOQXmV9ZPt/N2drbDaYTkEqldHZydHZyVCqVv9fV11yqHT7s2X/O0EqlUqkyPVY7qAcNeszmMOv5rVdtjuba9Sad7mbH26dSKZVKroFsMxiNBoNhtKfHvv2FIrJvf6HnKx4i4qDunZe7veZSbdaXOSIy0mNE/sEjIlJUfHTdhi0d89qsxsLJn08FB/m2tbW1teksD9fN2dxHDD9QUCwiO7K/XvbxWhHRBPulLE33GTemU45FR0pF5Ju8Q2M8PewNs57fetXOTo6VZ6pFJCd3v+JWq+s5FF18nWPq9DkKhWLlipS4hMUtLa19+jy0ZtXSgQMeHeLmefZU2ZUrf/oHT928MW3ggP7xiUtaW7WqXqrVaamuLoNNV5dnT5WZrzTNj0XE940pAf4+Wm1bXv7hYW5DS4+VV5QfUqvVpsOlLU/uzmznL9TEJaQYjUYnZ8cNa5b3dXZqbLz6wsvepcV7n3zCxfJq19/P+8KFS859ndakL+3X72F7wzrNX/fH5U6rzj9Y9FHahv79H3lpxPDtWbtN4zstjYDuY7W1dbHxi/ZkZ9yVYehZd6ILCkveiolNSYq/K8PQE3cgsAOBgEBAAAGBgEBAICCAgEBAICAQEEBAICAQEAgIICAQEAgIBAQCAggIBAQCAgEBcuf/Owc6S1xwmy9ckc4OBBAQCAgEBAICAfEWgIBAQBBuJAo38diBAAICAYGAQEAAX+eADbN2G27vhZ9NUrIDgVMYCAgEBAIC+BTWMz8BsQOBUxg4hbF1gx0IBAQCAgEBBARuJPJJkB0IBAQQEAgIBAQ+hYHPkuxAICDcj6cwbsGBHQgEBAICAQEEBAICAYGAQEAAAYGAQEAgIICAQEAgIBAQYIdCq9Pb/MXQF714d2DJO7lYrL5fajcggFMYCAgEBAICCAgEBAICAQEEBAICAYGAQEAAAYGAQEAgIICA8N/4Cwrd+oN/MhwGAAAAAElFTkSuQmCC';

export const SEED_IMAGE_RECOVERY =
  'data:image/png;base64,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';

/** Ordered set of embedded diagrams a multimodal turn can reference. */
export const SEED_IMAGES = [SEED_IMAGE_ARCHITECTURE, SEED_IMAGE_LATENCY, SEED_IMAGE_RECOVERY];

/**
 * Build an OpenAI/Anthropic-compatible multimodal content part that references
 * an embedded data-URI image. The URL is a self-contained `data:` URI, so the
 * trace transcript renders without any outbound image request.
 */
export function seedImagePart(dataUri: string, altText: string): JsonValue {
  return {
    type: 'image_url',
    image_url: {
      url: dataUri,
      media_type: 'image/png',
      detail: 'high',
    },
    alt: altText,
  };
}

/** Parse a `data:image/...;base64,<payload>` URI back into raw PNG bytes. */
export function seedImageBytes(dataUri: string): Uint8Array {
  const match = /^data:image\/\w+;base64,(.+)$/.exec(dataUri);
  if (!match || !match[1]) {
    throw new Error('Seed image is not an embedded base64 data URI.');
  }
  const binary = atob(match[1]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)!;
  }
  return bytes;
}

export interface SeedMultilingualSample {
  /** BCP-47 language tag of the sample (es / zh / ja / fr). */
  lang: string;
  /** Short user request in this language. */
  user: string;
  /** Short assistant acknowledgement in this language. */
  assistant: string;
}

/**
 * Real translated transcript samples (not labels) so the Workbench conversation
 * view shows genuinely multilingual traffic rather than a single-language seed.
 * Every sample carries the same troubleshooting semantics — the user asks why
 * no trace appears after connecting the agent, and the assistant checks the
 * project API key, OTLP endpoint, and recent ingest errors — translated into
 * four locales: Spanish (es), Simplified Chinese (zh), Japanese (ja), and
 * French (fr). Kept short to bound span payloads; selection is deterministic
 * and data-driven, so no UI i18n layer is introduced for this demo fixture.
 */
export const SEED_MULTILINGUAL: SeedMultilingualSample[] = [
  {
    lang: 'es',
    user: '¿Por qué no aparecen las trazas que acabo de enviar a Provon? Quiero revisar el estado del exportador OTLP.',
    assistant:
      'Reviso la clave de API del proyecto, el punto final OTLP y los errores de ingesta recientes antes de proponer una causa.',
  },
  {
    lang: 'zh',
    user: '我已经连接了 Agent，但 Provon 里看不到任何 trace。请帮我排查集成问题。',
    assistant: '我会先确认项目 API 密钥、OTLP 上报地址和最近的写入错误，再给出定位结论。',
  },
  {
    lang: 'ja',
    user: 'エージェントを連携したのに Provon にトレースが表示されません。設定を確認してもらえますか。',
    assistant:
      'まずプロジェクトの API キー、OTLP エンドポイント、直近の取り込みエラーを確認します。',
  },
  {
    lang: 'fr',
    user: "L'agent est connecté mais aucune trace n'apparaît dans Provon. Pouvez-vous diagnostiquer l'intégration ?",
    assistant:
      "Je vérifie d'abord la clé API du projet, le point de terminaison OTLP et les erreurs d'ingestion récentes.",
  },
];

/** Pick a deterministic multilingual sample for a run sequence. */
export function seedMultilingualFor(sequence: number): SeedMultilingualSample {
  return SEED_MULTILINGUAL[sequence % SEED_MULTILINGUAL.length]!;
}
