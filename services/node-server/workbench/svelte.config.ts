import adapter from '@sveltejs/adapter-node';
import { resolve } from 'node:path';
import {
  createWorkbenchHostConfig,
  workbenchHostRoot,
} from '@provon/app/workbench-build/host-config';

const hostRoot = workbenchHostRoot(import.meta.url);

export default createWorkbenchHostConfig({
  adapter: adapter({
    out: resolve(hostRoot, '../dist/workbench'),
  }),
  hostRoot,
  hostName: 'node',
});
