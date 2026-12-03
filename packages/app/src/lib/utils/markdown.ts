import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import type { Schema } from 'hast-util-sanitize';

export interface MarkdownRenderOptions {
  baseUrl?: string | null;
  assetBaseUrl?: string | null;
}

type HastNode = {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const SAFE_MARKDOWN_SCHEMA: Schema = {
  ...defaultSchema,
  tagNames: uniqueStrings([
    ...(defaultSchema.tagNames ?? []),
    'a',
    'audio',
    'b',
    'br',
    'caption',
    'center',
    'code',
    'col',
    'colgroup',
    'del',
    'details',
    'div',
    'em',
    'figcaption',
    'figure',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'hr',
    'i',
    'img',
    'kbd',
    'li',
    'ol',
    'p',
    'pre',
    's',
    'small',
    'source',
    'span',
    'strong',
    'sub',
    'summary',
    'sup',
    'table',
    'tbody',
    'td',
    'tfoot',
    'th',
    'thead',
    'tr',
    'track',
    'u',
    'ul',
    'video',
  ]),
  attributes: {
    ...defaultSchema.attributes,
    '*': uniqueSchemaAttributes(defaultSchema.attributes?.['*'], ['align', 'style', 'title']),
    a: uniqueSchemaAttributes(defaultSchema.attributes?.a, ['href', 'rel', 'target', 'title']),
    audio: ['controls', 'loop', 'muted', 'preload', 'src', 'title'],
    col: ['span', 'width'],
    img: uniqueSchemaAttributes(defaultSchema.attributes?.img, [
      'align',
      'alt',
      'decoding',
      'height',
      'loading',
      'src',
      'title',
      'width',
    ]),
    source: ['media', 'src', 'type'],
    table: uniqueSchemaAttributes(defaultSchema.attributes?.table, ['align', 'title', 'width']),
    td: uniqueSchemaAttributes(defaultSchema.attributes?.td, [
      'align',
      'colspan',
      'rowspan',
      'title',
      'width',
    ]),
    th: uniqueSchemaAttributes(defaultSchema.attributes?.th, [
      'align',
      'colspan',
      'rowspan',
      'scope',
      'title',
      'width',
    ]),
    track: ['default', 'kind', 'label', 'src', 'srclang'],
    video: [
      'controls',
      'height',
      'loop',
      'muted',
      'playsinline',
      'poster',
      'preload',
      'src',
      'title',
      'width',
    ],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto'],
    poster: ['http', 'https'],
    src: ['http', 'https'],
  },
};

export function renderSafeMarkdown(markdown: string, options: MarkdownRenderOptions = {}): string {
  return String(
    unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypeRaw)
      .use(rehypePrepareReadmeHtml(options))
      .use(rehypeSanitize, SAFE_MARKDOWN_SCHEMA)
      .use(rehypeStringify)
      .processSync(markdown),
  );
}

function rehypePrepareReadmeHtml(options: MarkdownRenderOptions) {
  return function plugin() {
    return function transform(tree: HastNode): void {
      prepareTree(tree, options);
    };
  };
}

function prepareTree(node: HastNode, options: MarkdownRenderOptions): boolean {
  if (node.type === 'element' && !prepareElement(node, options)) return false;

  const nextChildren: HastNode[] = [];
  for (const child of node.children ?? []) {
    if (!prepareTree(child, options)) continue;
    const isEmptyLink =
      child.type === 'element' && child.tagName?.toLowerCase() === 'a' && !child.properties?.href;
    if (isEmptyLink) {
      nextChildren.push(...(child.children ?? []));
    } else {
      nextChildren.push(child);
    }
  }
  if (node.children) node.children = nextChildren;
  return true;
}

function prepareElement(node: HastNode, options: MarkdownRenderOptions): boolean {
  const tagName = node.tagName?.toLowerCase();
  const properties = node.properties;
  if (!tagName || !properties) return true;

  sanitizeAlignProperty(properties);
  sanitizeStyleProperty(properties);

  if (tagName === 'a') {
    normalizeUrlProperty(properties, 'href', options, {
      allowMailto: true,
      baseUrl: options.baseUrl,
    });
    if (typeof properties.href === 'string' && /^https?:\/\//i.test(properties.href)) {
      properties.target ??= '_blank';
      properties.rel ??= 'noreferrer noopener';
    }
    return true;
  }

  if (tagName === 'img') {
    const hasSource = normalizeUrlProperty(properties, 'src', options, {
      allowMailto: false,
      baseUrl: options.assetBaseUrl ?? options.baseUrl,
    });
    if (!hasSource) return false;
    if (typeof properties.src === 'string') {
      properties.loading ??= 'lazy';
      properties.decoding ??= 'async';
    }
    return true;
  }

  if (['audio', 'source', 'track', 'video'].includes(tagName)) {
    const hasSource = normalizeUrlProperty(properties, 'src', options, {
      allowMailto: false,
      baseUrl: options.assetBaseUrl ?? options.baseUrl,
    });
    if ((tagName === 'source' || tagName === 'track') && !hasSource) return false;
  }

  if (tagName === 'video') {
    normalizeUrlProperty(properties, 'poster', options, {
      allowMailto: false,
      baseUrl: options.assetBaseUrl ?? options.baseUrl,
    });
  }

  return true;
}

function normalizeUrlProperty(
  properties: Record<string, unknown>,
  propertyName: string,
  options: MarkdownRenderOptions,
  input: { allowMailto: boolean; baseUrl?: string | null },
): boolean {
  const rawValue = properties[propertyName];
  const value =
    typeof rawValue === 'string' ? rawValue : Array.isArray(rawValue) ? rawValue[0] : null;
  if (typeof value !== 'string') {
    delete properties[propertyName];
    return false;
  }

  const resolved = resolveMarkdownUrl(value, options, input);
  if (!resolved) {
    delete properties[propertyName];
    return false;
  }
  properties[propertyName] = resolved;
  return true;
}

function resolveMarkdownUrl(
  rawUrl: string,
  options: MarkdownRenderOptions,
  input: { allowMailto: boolean; baseUrl?: string | null },
): string | null {
  const value = rawUrl.trim().replace(/^<|>$/g, '');
  if (!value || hasControlCharacter(value)) return null;
  if (value.startsWith('#')) return value;
  if (input.allowMailto && /^mailto:/i.test(value)) return value;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null;

  const baseUrl = input.baseUrl ?? options.baseUrl;
  if (!baseUrl) return value.startsWith('/') ? value : null;

  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return null;
  }
}

function sanitizeAlignProperty(properties: Record<string, unknown>): void {
  const value = properties.align;
  if (typeof value !== 'string') {
    if (value !== undefined) delete properties.align;
    return;
  }

  const normalized = value.toLowerCase();
  if (['center', 'left', 'right', 'justify'].includes(normalized)) {
    properties.align = normalized;
  } else {
    delete properties.align;
  }
}

function sanitizeStyleProperty(properties: Record<string, unknown>): void {
  const value = properties.style;
  if (typeof value !== 'string') {
    if (value !== undefined) delete properties.style;
    return;
  }

  const sanitized = sanitizeStyleAttribute(value);
  if (sanitized) properties.style = sanitized;
  else delete properties.style;
}

const ALLOWED_CSS_PROPERTIES = new Set([
  'background',
  'background-color',
  'border',
  'border-bottom',
  'border-color',
  'border-left',
  'border-radius',
  'border-right',
  'border-style',
  'border-top',
  'border-width',
  'color',
  'font-size',
  'font-style',
  'font-weight',
  'height',
  'line-height',
  'margin',
  'margin-bottom',
  'margin-left',
  'margin-right',
  'margin-top',
  'max-height',
  'max-width',
  'min-height',
  'min-width',
  'padding',
  'padding-bottom',
  'padding-left',
  'padding-right',
  'padding-top',
  'text-align',
  'vertical-align',
  'width',
]);

function sanitizeStyleAttribute(value: string): string | null {
  const declarations: string[] = [];

  for (const declaration of value.split(';')) {
    const separatorIndex = declaration.indexOf(':');
    if (separatorIndex === -1) continue;

    const property = declaration.slice(0, separatorIndex).trim().toLowerCase();
    const propertyValue = declaration.slice(separatorIndex + 1).trim();
    if (!ALLOWED_CSS_PROPERTIES.has(property) || !isSafeCssValue(propertyValue)) continue;

    declarations.push(`${property}: ${propertyValue}`);
  }

  return declarations.length ? declarations.join('; ') : null;
}

function isSafeCssValue(value: string): boolean {
  if (!value || value.length > 160) return false;
  if (/[<>"'`\\]/.test(value)) return false;
  if (!/^[#%(),.\sA-Za-z0-9_-]+$/.test(value)) return false;
  return !/(?:@import|expression\s*\(|javascript:|url\s*\()/i.test(value);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) <= 0x1f) return true;
  }
  return false;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function uniqueSchemaAttributes(existing: unknown, extra: readonly string[]): string[] {
  const stringAttributes = Array.isArray(existing)
    ? existing.filter((attribute): attribute is string => typeof attribute === 'string')
    : [];
  return uniqueStrings([...stringAttributes, ...extra]);
}
