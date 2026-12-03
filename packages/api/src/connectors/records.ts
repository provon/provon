import type { ProjectConnectorRecord as StoredConnector } from '@provon/meta-store/connectors/types';
import { isProjectConnectorKind } from './catalog.js';
import { projectConnectorConfig } from './config.js';
import type { ProjectConnectorRecord } from './types.js';

export function projectConnectorRecord(record: StoredConnector): ProjectConnectorRecord {
  if (!isProjectConnectorKind(record.kind))
    throw new Error(`Unsupported connector kind: ${record.kind}`);
  return {
    ...record,
    kind: record.kind,
    config: projectConnectorConfig(record.kind, record.config),
  };
}
