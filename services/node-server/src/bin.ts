#!/usr/bin/env node
import { bootstrap } from './bootstrap.js';
import { startServer } from './index.js';

await bootstrap({ start: startServer });
