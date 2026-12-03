/**
 * Blob key layout primitives.
 *
 * Generic building blocks only: project/date/object-kind path construction and
 * its inverse. Staging-area keys for specific producers live with those
 * producers — each had exactly one consumer and named a downstream domain, so
 * they failed both the shared and domain-neutral halves of kernel's admission
 * rule.
 */
export function blobProjectPrefix(input: { projectId: string }): string {
  return `projects/${encodePathPart(input.projectId)}/blobs/`;
}

export function blobProjectDatePrefix(input: { projectId: string; timeMs: number }): string {
  return `${blobProjectPrefix(input)}${blobDatePath(input.timeMs)}/`;
}

export function blobProjectObjectDatePrefix(input: {
  projectId: string;
  timeMs: number;
  objectKind: string;
}): string {
  return `${blobProjectDatePrefix(input)}${encodePathPart(input.objectKind)}/`;
}

export interface ParsedBlobDateKey {
  projectId: string;
  objectKind: string;
  dayPrefix: string;
  objectDayPrefix: string;
  dayStartMs: number;
  dayEndMs: number;
}

export function parseBlobDateKey(key: string): ParsedBlobDateKey | null {
  const parts = key.split('/');
  if (
    parts.length < 8 ||
    parts[0] !== 'projects' ||
    parts[2] !== 'blobs' ||
    !parts[1] ||
    !parts[3] ||
    !parts[4] ||
    !parts[5] ||
    !parts[6]
  ) {
    return null;
  }
  const year = numberPart(parts[3], 4);
  const month = numberPart(parts[4], 2);
  const day = numberPart(parts[5], 2);
  if (year === null || month === null || day === null) return null;
  const dayStartMs = Date.UTC(year, month - 1, day);
  const date = new Date(dayStartMs);
  if (
    !Number.isFinite(dayStartMs) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return {
    projectId: decodePathPart(parts[1]),
    objectKind: decodePathPart(parts[6]),
    dayPrefix: `${parts.slice(0, 6).join('/')}/`,
    objectDayPrefix: `${parts.slice(0, 7).join('/')}/`,
    dayStartMs,
    dayEndMs: dayStartMs + 24 * 60 * 60 * 1000,
  };
}

export function encodePathPart(value: string): string {
  return encodeURIComponent(value);
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function blobDatePath(timeMs: number): string {
  const date = new Date(timeMs);
  const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${yyyy}/${mm}/${dd}`;
}

function numberPart(value: string, length: number): number | null {
  if (value.length !== length || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}
