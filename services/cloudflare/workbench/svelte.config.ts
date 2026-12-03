import adapter from '@sveltejs/adapter-static';
import {
  createWorkbenchHostConfig,
  workbenchHostRoot,
} from '@provon/app/workbench-build/host-config';

const hostRoot = workbenchHostRoot(import.meta.url);

export default createWorkbenchHostConfig({
  adapter: adapter({ fallback: 'index.html' }),
  hostRoot,
  hostName: 'worker',
});
