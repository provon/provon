// Local OTel resource attributes for CLI-originated capture.
// Attached to every span so the server can identify the host, OS, and
// CLI version that produced the trace.

import { arch, hostname, release, type as osType, userInfo, version as osVersion } from 'node:os';
import type { OTelResourceAttributes } from './transcript-projection.js';

export function localOtelResourceAttributes(): OTelResourceAttributes {
  return {
    'os.type': process.platform,
    'os.name': osType(),
    'os.version': osVersion(),
    'os.description': `${osType()} ${release()}`,
    'host.arch': arch(),
    'host.name': hostname(),
    'process.runtime.name': process.release.name,
    'process.runtime.version': process.version,
    'process.runtime.description': `Node.js ${process.version}`,
    'telemetry.sdk.name': 'provon-cli',
    'telemetry.sdk.language': 'nodejs',
    'user.name': userInfo().username,
  };
}
