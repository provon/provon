/**
 * Case-insensitive `*` glob matching shared by rule configuration fields that
 * name tools (tool-call denylist rules, semantic policy tool patterns).
 */
export function wildcardMatch(pattern: string, value: string): boolean {
  const needle = pattern.trim().toLowerCase().replace(/\*+/g, '*');
  const text = value.trim().toLowerCase();
  let p = 0,
    t = 0,
    star = -1,
    retry = 0;
  while (t < text.length) {
    if (p < needle.length && needle[p] !== '*' && needle[p] === text[t]) {
      p++;
      t++;
    } else if (needle[p] === '*') {
      star = p++;
      retry = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++retry;
    } else return false;
  }
  while (needle[p] === '*') p++;
  return p === needle.length;
}
