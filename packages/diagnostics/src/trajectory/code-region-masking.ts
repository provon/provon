/**
 * Mask authored code regions before outcome cue matching.
 *
 * Tool/terminal output frequently *contains source code the agent authored* —
 * a fenced code block or a shell heredoc being written to a file. Negative cue
 * words inside that authored text (e.g. an `except … "Error solving …"` string,
 * a comment mentioning failure) are not an execution outcome: the command has
 * not run yet. Matching them produced false "negative result" findings on runs
 * that actually succeeded. This replaces the *content* of fenced code blocks and
 * heredoc bodies with spaces (newlines preserved so positions are unaffected),
 * leaving genuine execution output — including a real traceback after the
 * heredoc closes — intact. It parses generic markdown/shell syntax, not
 * task-specific content.
 */

const FENCED_CODE_RE = /(^|\n)([ \t]*```)[^\n]*\n[\s\S]*?```[ \t]*/g;

/** Replace every non-newline character in a matched region with spaces. */
function blankRegion(region: string): string {
  return region.replace(/[^\n]/g, ' ');
}

export function maskCodeRegions(text: string | null | undefined): string {
  if (!text) return '';
  let out = text.replace(FENCED_CODE_RE, (match) => blankRegion(match));
  out = maskHeredocs(out);
  return out;
}

const HEREDOC_OPEN_RE = /<<-?[ \t]*(?:"|')?([A-Za-z_][A-Za-z0-9_]*)(?:"|')?/;

/**
 * Line-by-line heredoc masking. When a line opens a heredoc (`<< DELIM`), every
 * following line up to and including the line that is only the delimiter is
 * blanked. The opening line's trailing code (after the redirection) is blanked
 * too; anything before the `<<` is preserved.
 */
function maskHeredocs(text: string): string {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const open = line.match(HEREDOC_OPEN_RE);
    if (!open || open.index === undefined) continue;
    const delim = open[1]!;
    // Blank the portion of the opening line at/after the redirection.
    lines[i] = line.slice(0, open.index) + blankRegion(line.slice(open.index));
    let j = i + 1;
    for (; j < lines.length; j += 1) {
      const body = lines[j]!;
      const isClosing = new RegExp(`^[ \\t]*${delim}[ \\t]*$`).test(body);
      lines[j] = blankRegion(body);
      if (isClosing) break;
    }
    i = j;
  }
  return lines.join('\n');
}
