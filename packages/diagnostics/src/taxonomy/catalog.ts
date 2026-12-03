import type { FindingType, FindingTypeDescriptor } from './finding-types.js';
import { FINDING_TYPE_DESCRIPTORS } from './finding-types.js';

const DESCRIPTORS_BY_TYPE: ReadonlyMap<FindingType, FindingTypeDescriptor> = new Map(
  FINDING_TYPE_DESCRIPTORS.map((descriptor) => [descriptor.type, descriptor]),
);

/** Return the immutable static taxonomy descriptor for one built-in finding type. */
export function builtinFindingType(type: string): FindingTypeDescriptor {
  const descriptor = DESCRIPTORS_BY_TYPE.get(type as FindingType);
  if (!descriptor) throw new Error(`Unknown finding type: ${type}`);
  return descriptor;
}

/** Built-in taxonomy membership, independent of detector composition. */
export const BUILTIN_FINDING_TYPE_SET: ReadonlySet<string> = new Set(
  FINDING_TYPE_DESCRIPTORS.map((descriptor) => descriptor.type),
);
