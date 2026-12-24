import adapter from '@sveltejs/adapter-static';
import { resolve } from 'node:path';
import {
  createWorkbenchHostConfig,
  workbenchHostRoot,
} from '@provon/app/workbench-build/host-config';

const hostRoot = workbenchHostRoot(import.meta.url);
const outputDir = resolve(hostRoot, '../build/shell');

export default createWorkbenchHostConfig({
  adapter: adapter({ pages: outputDir, assets: outputDir, fallback: 'index.html' }),
  hostRoot,
  hostName: 'desktop',
});
