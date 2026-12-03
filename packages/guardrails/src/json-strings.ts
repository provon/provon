import type { GuardrailLocation } from './types.js';

/** Visits JSON string leaves in order. Paths are positions, never executable queries. */
export async function mapJsonStrings(
  value: unknown,
  path: string,
  map: (text: string, location: GuardrailLocation) => Promise<string>,
): Promise<unknown> {
  let nodes = 0;
  const walk = async (node: unknown, pointer: string, depth: number): Promise<unknown> => {
    if (++nodes > 10_000 || depth > 32) throw new Error('guardrail_json_limit');
    if (typeof node === 'string') return map(node, { path: pointer });
    if (Array.isArray(node)) {
      const result = [];
      for (let index = 0; index < node.length; index++)
        result.push(await walk(node[index], `${pointer}/${index}`, depth + 1));
      return result;
    }
    if (node && typeof node === 'object') {
      const entries = [];
      for (const [key, item] of Object.entries(node))
        entries.push([
          key,
          await walk(item, `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`, depth + 1),
        ]);
      return Object.fromEntries(entries);
    }
    return node;
  };
  return walk(value, path, 0);
}
