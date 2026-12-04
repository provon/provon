#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createProvonClient } from './client.js';
import { ProvonMcpConfigError, readProvonMcpConfig, type ProvonMcpConfig } from './config.js';
import { createProvonMcpServer } from './server.js';

const config = loadConfig();
const client = createProvonClient(config);
serveStdio(() => createProvonMcpServer(client, { writesEnabled: config.writesEnabled }), {
  onerror: (error) => console.error(`[provon-mcp] ${error.message}`),
});

function loadConfig(): ProvonMcpConfig {
  try {
    return readProvonMcpConfig(process.env);
  } catch (error) {
    if (error instanceof ProvonMcpConfigError) {
      console.error(`[provon-mcp] ${error.message}`);
      process.exit(1);
    }
    throw error;
  }
}
