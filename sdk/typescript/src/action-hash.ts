import { stringifyJson } from './json.js';
import type { JsonValue } from './types.js';

export interface ToolCallIdentity {
  kind: string;
  name: string;
  arguments: JsonValue;
}

/**
 * 计算与服务端一致的 action 身份：`sha256:` + 规范化 JSON 的十六进制摘要。
 * 输入必须来自与发送请求体同一份规范化结果。
 */
export async function computeActionHash(toolCall: ToolCallIdentity): Promise<string> {
  const serialized = stringifyJson({
    kind: toolCall.kind,
    name: toolCall.name.trim(),
    arguments: toolCall.arguments,
  });
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(serialized),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
  return `sha256:${hex}`;
}
