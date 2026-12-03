/**
 * Built-in hosted tools — Provon-native, in-process, read-only capabilities
 * exposed over MCP with `serverId = null`.
 */

import type { HostedToolDescriptor, HostedToolRegistry } from './registry.js';
import {
  createWebSearchExecutor,
  WEB_SEARCH_TOOL,
  type WebSearchOptions,
} from './duckduckgo-web-search.js';

/** Register every platform-neutral built-in hosted tool. */
export function registerBuiltInHostedTools(
  registry: HostedToolRegistry,
  options: WebSearchOptions = {},
): void {
  registry.register(WEB_SEARCH_TOOL, createWebSearchExecutor(options));
}

/** Descriptors of the built-in hosted tools, for read-only catalog synthesis. */
export const BUILT_IN_HOSTED_TOOL_DESCRIPTORS: readonly HostedToolDescriptor[] = [WEB_SEARCH_TOOL];

export {
  createHostedToolRegistry,
  HostedToolRegistry,
  type HostedToolDescriptor,
  type HostedToolEntry,
  type HostedToolExecutor,
  type McpToolExecutionContext,
} from './registry.js';
export { WEB_SEARCH_TOOL, type WebSearchOptions } from './duckduckgo-web-search.js';
