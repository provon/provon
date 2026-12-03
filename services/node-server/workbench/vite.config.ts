import {
  createWorkbenchViteConfig,
  workbenchHostRoot,
} from '@provon/app/workbench-build/host-config';

const apiOrigin = process.env.PROVON_API_ORIGIN;
const hostRoot = workbenchHostRoot(import.meta.url);

export default createWorkbenchViteConfig({
  ...(apiOrigin ? { apiOrigin, proxyApiRequests: true } : {}),
  dashboardDefaultTimeRange: process.env.PROVON_DASHBOARD_DEFAULT_TIME_RANGE,
  signInNotice: process.env.PROVON_SIGN_IN_NOTICE,
  signInPrefill: process.env.PROVON_SIGN_IN_PREFILL,
  hostRoot,
  hostName: 'node',
});
