import {
  createWorkbenchViteConfig,
  workbenchHostRoot,
} from '@provon/app/workbench-build/host-config';

const hostRoot = workbenchHostRoot(import.meta.url);

export default createWorkbenchViteConfig({
  hostRoot,
  hostName: 'desktop',
});
