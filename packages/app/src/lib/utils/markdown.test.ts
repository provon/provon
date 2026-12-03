import { describe, expect, it } from 'vitest';
import { renderSafeMarkdown } from './markdown';

describe('renderSafeMarkdown', () => {
  it('renders common markdown blocks', () => {
    const html = renderSafeMarkdown(
      `# Title

Intro with **bold** and [repo](./blob/main/config.json).

- one
- two

| Name | Value |
| --- | --- |
| Engine | Test |

\`\`\`json
{"ok": true}
\`\`\`
`,
      { baseUrl: 'https://huggingface.co/example/model/raw/main/' },
    );

    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain(
      'href="https://huggingface.co/example/model/raw/main/blob/main/config.json"',
    );
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<li>two</li>');
    expect(html).toContain('<table>');
    expect(html).toContain('<pre><code class="language-json">{"ok": true}');
  });

  it('escapes raw html and rejects script urls', () => {
    const html = renderSafeMarkdown(
      '<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n![bad](javascript:alert(1))',
    );

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('<p>bad</p>');
  });

  it('resolves markdown images against the readme base url', () => {
    const html = renderSafeMarkdown('![chart](assets/chart.png)', {
      baseUrl: 'https://huggingface.co/example/model/raw/main/',
    });

    expect(html).toContain(
      '<img src="https://huggingface.co/example/model/raw/main/assets/chart.png" alt="chart" loading="lazy" decoding="async">',
    );
  });

  it('resolves markdown images against the asset base url when provided', () => {
    const html = renderSafeMarkdown('[file](docs/usage.md)\n\n![chart](assets/chart.png)', {
      baseUrl: 'https://huggingface.co/example/model/raw/main/',
      assetBaseUrl: 'https://huggingface.co/example/model/resolve/main/',
    });

    expect(html).toContain('href="https://huggingface.co/example/model/raw/main/docs/usage.md"');
    expect(html).toContain(
      '<img src="https://huggingface.co/example/model/resolve/main/assets/chart.png" alt="chart" loading="lazy" decoding="async">',
    );
  });

  it('renders safe Hugging Face README html fragments', () => {
    const html = renderSafeMarkdown(
      `<p align="center">
  <img src="assets/qwythos.png" alt="Qwythos-9B" width="640"/>
</p>

<table>
<tr>
<td>

## v3 released

- redownload the GGUFs

</td>
</tr>
</table>`,
      { baseUrl: 'https://huggingface.co/example/model/raw/main/' },
    );

    expect(html).toContain('<p align="center">');
    expect(html).toContain(
      '<img src="https://huggingface.co/example/model/raw/main/assets/qwythos.png" alt="Qwythos-9B" width="640" loading="lazy" decoding="async">',
    );
    expect(html).toContain('<table>');
    expect(html).toContain('<td>');
    expect(html).toContain('<h2>v3 released</h2>');
    expect(html).toContain('<li>redownload the GGUFs</li>');
    expect(html).toContain('</table>');
  });

  it('strips unsafe html attributes and urls', () => {
    const html = renderSafeMarkdown(
      '<img src="javascript:alert(1)" onerror="alert(1)" alt="bad" />\n\n<p onclick="alert(1)" align="center">Safe</p>',
    );

    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('<img');
    expect(html).toContain('<p align="center">Safe</p>');
  });

  it('renders Hugging Face badge rows and styled warning blocks', () => {
    const html = renderSafeMarkdown(
      `![Tencent Hy3 1M GGUF](banner.png)

<div align="center">

[![Base](https://img.shields.io/badge/base-tencent%2FHy3-2563eb)](https://huggingface.co/tencent/Hy3)
[![Params](https://img.shields.io/badge/params-299B%20MoE%20(~17B%20active)-2563eb)]()
[![Context: 1M](https://img.shields.io/badge/context-1%2C048%2C576%20tokens%20(baked)-8A2BE2)]()

</div>

<p align="center"><b>Hy3 (Hunyuan) 1M Context GGUF</b>: first GGUF conversion.</p>

<div style="border: 3px solid #dc2626; background: #fef2f2; border-radius: 12px; padding: 16px 20px; margin: 16px 0;">
<p style="margin:0; font-size: 16px; color: #991b1b;"><b>EXPERIMENTAL, READ BEFORE USING</b></p>
<p style="margin: 8px 0 0 0; color: #7f1d1d; font-size: 14px;">
These are early GGUFs built before official support existed.
</p>
</div>`,
      {
        baseUrl: 'https://huggingface.co/satgeze/Hy3-1M-GGUF/raw/main/',
        assetBaseUrl: 'https://huggingface.co/satgeze/Hy3-1M-GGUF/resolve/main/',
      },
    );

    expect(html).toContain(
      '<img src="https://huggingface.co/satgeze/Hy3-1M-GGUF/resolve/main/banner.png" alt="Tencent Hy3 1M GGUF" loading="lazy" decoding="async">',
    );
    expect(html).toContain('<div align="center">');
    expect(html).toContain(
      '<a href="https://huggingface.co/tencent/Hy3" target="_blank" rel="noreferrer noopener"><img src="https://img.shields.io/badge/base-tencent%2FHy3-2563eb" alt="Base" loading="lazy" decoding="async"></a>',
    );
    expect(html).toContain(
      '<img src="https://img.shields.io/badge/params-299B%20MoE%20(~17B%20active)-2563eb" alt="Params" loading="lazy" decoding="async">',
    );
    expect(html).toContain(
      '<img src="https://img.shields.io/badge/context-1%2C048%2C576%20tokens%20(baked)-8A2BE2" alt="Context: 1M" loading="lazy" decoding="async">',
    );
    expect(html).toContain(
      '<p align="center"><b>Hy3 (Hunyuan) 1M Context GGUF</b>: first GGUF conversion.</p>',
    );
    expect(html).toContain(
      '<div style="border: 3px solid #dc2626; background: #fef2f2; border-radius: 12px; padding: 16px 20px; margin: 16px 0">',
    );
    expect(html).toContain('<p style="margin: 8px 0 0 0; color: #7f1d1d; font-size: 14px">');
    expect(html).toContain('These are early GGUFs built before official support existed.');
    expect(html).not.toContain(')]()');
    expect(html).not.toContain('-2563eb)]');
    expect(html).not.toContain('-8A2BE2)]');
  });
});
