import { readFileSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';

// Enforces design-system discipline in the Workbench UI (packages/app):
// font sizes, colors, tracking, radius, and z-index must go through the semantic
// token layer defined in src/lib/styles/app.css — not arbitrary values, raw
// Tailwind palette colors, or Tailwind's default type scale.
//
// Rationale: bypassing the token layer breaks dark mode / theming, fragments the
// visual hierarchy, and lets two parallel systems (e.g. text-xs vs text-label)
// drift apart. Keeping everything on tokens is what makes the UI one design language.

const root = repositoryRoot;
const appDir = resolve(root, 'packages/app/src');

// shadcn primitives under ui/ are vendored and exempt (already ignored by ESLint too);
// app.css defines the tokens themselves.
const sourceFiles = listFiles(appDir, {
  extensions: ['.svelte', '.ts'],
  excludeDirectory: (directory) => directory.endsWith(`${sep}components${sep}ui`),
  excludeFile: (file) => file.endsWith('.test.ts') || basename(file) === 'app.css',
});

const forbidden = [
  {
    label: 'arbitrary font size (use a semantic text-* token)',
    pattern: /text-\[[0-9.]+(?:px|rem|em)\]/,
  },
  {
    label:
      'Tailwind default font size (use a semantic type-scale token: text-micro/caption/label/body/subhead/title/title-lg/heading/panel-title/metric/...)',
    pattern: /\btext-(?:xs|sm|base|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl|8xl|9xl)\b/,
  },
  {
    label:
      'raw palette color (use a semantic token: primary/success/warning/destructive/info, chart-*, or syntax-*)',
    pattern:
      /\b(?:bg|text|border|ring|fill|stroke|from|to|via|decoration|outline|divide|shadow|accent|caret)-(?:emerald|rose|red|amber|orange|yellow|sky|blue|indigo|violet|purple|fuchsia|pink|green|teal|cyan|lime|slate|gray|zinc|neutral|stone)-[0-9]+\b/,
  },
  {
    label:
      'categorical color (cat-*) is banned: distinguish categories by icon + label, keep color neutral (muted) and reserve hue for status/charts. The one sanctioned categorical hue family is identity-* (deterministic workspace/project avatar tiles from lib/utils/identity-color.ts)',
    pattern:
      /\b(?:bg|text|border|ring|fill|stroke|from|to|via|decoration|outline|divide)-cat-[0-9]+\b/,
  },
  {
    label:
      'opacity modifier on a text foreground color (muted-foreground is already dimmed; layering opacity hurts contrast — drop the /NN)',
    pattern:
      /\btext-(?:foreground|muted-foreground|primary|destructive|warning|success|info)\/[0-9]+\b/,
  },
  {
    label: 'arbitrary tracking value (use tracking-label/wide/wider/tight-title)',
    pattern: /\btracking-\[[^\]]+\]/,
  },
  {
    label: 'arbitrary radius (use rounded-sm/md/lg/xl per the --radius scale)',
    pattern: /\brounded-\[[0-9.]+px\]/,
  },
  {
    label:
      'arbitrary z-index (use z-(--z-*) with a layering token from app.css: overlay/dropdown/modal/popover/shell-overlay/toast/progress)',
    pattern: /\bz-\[[0-9]+\]/,
  },
  {
    label:
      'unsupported semantic z-index utility (Tailwind does not generate z-* theme utilities; use z-(--z-*) instead)',
    pattern: /(?<!-)\bz-(?:overlay|dropdown|modal|popover|shell-overlay|toast|progress)\b/,
  },
  {
    label:
      'direct ui/empty import (use the reusable EmptyState primitive at ui/empty-state/EmptyState.svelte for consistent empty/error states)',
    pattern: /from\s+['"]\$lib\/components\/ui\/empty['"]/,
    // EmptyState.svelte is the single sanctioned wrapper of ui/empty.
    exemptFile: /ui\/empty-state\/EmptyState\.svelte$/,
  },
];

const violations: string[] = [];
for (const file of sourceFiles) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    for (const rule of forbidden) {
      if (rule.exemptFile && rule.exemptFile.test(file)) continue;
      if (rule.pattern.test(line)) {
        violations.push(`${file}:${index + 1}: ${rule.label}: ${line.trim()}`);
      }
    }
  });
}

if (violations.length > 0) {
  console.error('Design token check failed (packages/app):');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`checked ${sourceFiles.length} app source files for design-token violations`);
}
