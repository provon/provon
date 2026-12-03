import { describe, expect, it } from 'vitest';
import { maskCodeRegions } from './code-region-masking.js';

describe('maskCodeRegions', () => {
  it('blanks negative cue words inside a fenced code block but keeps surrounding text', () => {
    const text =
      'Here is the script:\n```python\nexcept Exception:\n    print("Error solving")\n```\nThe run completed.';
    const masked = maskCodeRegions(text);
    expect(masked).not.toContain('Error solving');
    expect(masked).toContain('The run completed.');
    expect(masked).toContain('Here is the script:');
  });

  it('blanks negative cue words inside a quoted shell heredoc body', () => {
    const text = [
      "cat > solve.py << 'EOF'",
      'try:',
      '    do_work()',
      'except Exception as e:',
      '    print(f"Error solving ODE: {e}")',
      'EOF',
      'python3 solve.py',
      '(1 - x)*exp(x)',
    ].join('\n');
    const masked = maskCodeRegions(text);
    expect(masked).not.toContain('Error solving ODE');
    // Real execution output after the heredoc closes is preserved.
    expect(masked).toContain('python3 solve.py');
    expect(masked).toContain('(1 - x)*exp(x)');
  });

  it('keeps a genuine error in execution output outside code regions', () => {
    const text = 'python3 solve.py\nTraceback (most recent call last):\nValueError: bad input';
    expect(maskCodeRegions(text)).toContain('Traceback');
    expect(maskCodeRegions(text)).toContain('ValueError: bad input');
  });

  it('preserves newline structure', () => {
    const text = 'a\n```\nline with error\n```\nb';
    expect(maskCodeRegions(text).split('\n')).toHaveLength(text.split('\n').length);
  });
});
