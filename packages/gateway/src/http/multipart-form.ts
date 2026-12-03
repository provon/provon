export function multipartFormFieldText(body: Uint8Array, fieldName: string): string | null {
  const range = multipartFormFieldRange(body, fieldName);
  if (!range) return null;
  return new TextDecoder().decode(body.subarray(range.start, range.end)).trim() || null;
}

export function replaceMultipartFormField(
  body: Uint8Array,
  fieldName: string,
  value: string,
): Uint8Array | undefined {
  const range = multipartFormFieldRange(body, fieldName);
  if (!range) return undefined;
  const replacement = new TextEncoder().encode(value);
  const next = new Uint8Array(range.start + replacement.byteLength + body.byteLength - range.end);
  next.set(body.subarray(0, range.start), 0);
  next.set(replacement, range.start);
  next.set(body.subarray(range.end), range.start + replacement.byteLength);
  return next;
}

function multipartFormFieldRange(
  body: Uint8Array,
  fieldName: string,
): { start: number; end: number } | null {
  const nameNeedle = new TextEncoder().encode(`name="${fieldName}"`);
  let cursor = 0;
  while (cursor < body.byteLength) {
    const nameIndex = indexOfBytes(body, nameNeedle, cursor, true);
    if (nameIndex < 0) return null;
    const valueStart = multipartValueStart(body, nameIndex + nameNeedle.byteLength);
    if (valueStart === null) {
      cursor = nameIndex + nameNeedle.byteLength;
      continue;
    }
    const valueEnd = multipartValueEnd(body, valueStart);
    if (valueEnd >= 0) return { start: valueStart, end: valueEnd };
    cursor = valueStart;
  }
  return null;
}

function multipartValueStart(body: Uint8Array, from: number): number | null {
  const crlf = indexOfBytes(body, new Uint8Array([13, 10, 13, 10]), from);
  const lf = indexOfBytes(body, new Uint8Array([10, 10]), from);
  if (crlf < 0 && lf < 0) return null;
  return crlf >= 0 && (lf < 0 || crlf < lf) ? crlf + 4 : lf + 2;
}

function multipartValueEnd(body: Uint8Array, from: number): number {
  const crlfBoundary = indexOfBytes(body, new Uint8Array([13, 10, 45, 45]), from);
  const lfBoundary = indexOfBytes(body, new Uint8Array([10, 45, 45]), from);
  if (crlfBoundary < 0) return lfBoundary;
  if (lfBoundary < 0) return crlfBoundary;
  return Math.min(crlfBoundary, lfBoundary);
}

function indexOfBytes(
  haystack: Uint8Array,
  needle: Uint8Array,
  from = 0,
  caseInsensitive = false,
): number {
  if (needle.byteLength === 0) return from;
  const limit = haystack.byteLength - needle.byteLength;
  for (let index = Math.max(0, from); index <= limit; index += 1) {
    let matched = true;
    for (let offset = 0; offset < needle.byteLength; offset += 1) {
      const left = haystack[index + offset]!;
      const right = needle[offset]!;
      if (caseInsensitive ? lowerAscii(left) !== lowerAscii(right) : left !== right) {
        matched = false;
        break;
      }
    }
    if (matched) return index;
  }
  return -1;
}

function lowerAscii(value: number): number {
  return value >= 65 && value <= 90 ? value + 32 : value;
}
