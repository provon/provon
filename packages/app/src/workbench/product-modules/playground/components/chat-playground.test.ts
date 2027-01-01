import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const componentsDir = __dirname;
const clientDir = resolve(componentsDir, '../client');
const read = (file: string): string => readFileSync(resolve(componentsDir, file), 'utf8');
const readClient = (file: string): string => readFileSync(resolve(clientDir, file), 'utf8');

const column = read('ChatPlaygroundColumn.svelte');
const transcript = read('ComparisonTranscript.svelte');
const errorBanner = read('RunErrorBanner.svelte');
const metricsStrip = read('ComparisonMetricsStrip.svelte');
const composer = read('ComparisonComposer.svelte');
const chatToolbar = read('ChatPlaygroundToolbar.svelte');
const chatPage = read('ChatPlaygroundPage.svelte');
const addModelPopover = read('AddModelPopover.svelte');
const toolsPopover = read('PlaygroundToolsPopover.svelte');
const chatState = readClient('chat-playground-state.svelte.ts');
const routePage = readFileSync(
  resolve(componentsDir, '../routes/projects/[projectId]/playground/page.svelte'),
  'utf8',
);
const routeLoad = readFileSync(
  resolve(componentsDir, '../routes/projects/[projectId]/playground/page.ts'),
  'utf8',
);

/**
 * Invariants the chat playground must not regress on. These are behavioral
 * assertions: they pin decisions that are easy to undo accidentally during a
 * later refactor without depending on presentation details.
 */
describe('Chat playground canvas', () => {
  it('lets the composer grow with the message instead of staying one row', () => {
    expect(composer).toContain('autoResize');
  });

  it('keeps composer submission locked until the async send completes', () => {
    // If the page discards the send promise with `void`, ComparisonComposer
    // releases `sending` immediately and a second Enter appends the same turn.
    expect(composer).toContain('onSend: (content: string) => Promise<void>');
    expect(composer).toContain('await onSend(text)');
    expect(chatPage).toContain('onSend={handleSend}');
    expect(chatPage).not.toMatch(/onSend=\{\(content\) => void handleSend\(content\)\}/);
  });

  it('selects the model before a column is added', () => {
    expect(addModelPopover).toContain('ModelSelect');
    expect(chatToolbar).toContain("from './AddModelPopover.svelte'");
  });

  it('renders the fresh canvas as the playground entry point', () => {
    // The playground opens directly on a new chat: no library, no saved-canvas
    // identity, and no back link to a history page.
    expect(routePage).toContain('ChatPlaygroundPage');
    expect(routeLoad).toContain('listPlaygroundTools');
    expect(routeLoad).not.toContain('listPlaygrounds');
    expect(chatPage).toContain('Chat playground');
    expect(chatPage).not.toContain('DetailSummary');
    expect(chatToolbar).toContain('PlaygroundModeSwitch');
    expect(chatToolbar).toContain('mode="chat"');
    expect(chatPage).not.toContain('Back to playgrounds');
    expect(chatPage).not.toContain('Save as Playground');
    expect(chatPage).not.toContain('Not saved');
    expect(chatPage).not.toContain('PlaygroundRenameDialog');
    expect(chatPage).not.toContain('PlaygroundDeleteDialog');
  });

  it('clears the conversation without resetting models, params, or tools', () => {
    expect(chatToolbar).toContain('play.clearConversation()');
    expect(chatToolbar).toContain('play.hasConversation');
    expect(chatState).toContain('clearConversation');
    // The clear path resets messages/results and invalidates in-flight runs,
    // but leaves the shared setup (system prompt, params, tool selection) as is.
    expect(chatState).toContain('conversationGeneration += 1');
    expect(chatState).toContain('messages: []');
    expect(chatState).toContain('lastResult: null');
  });

  it('keeps the playground state in memory instead of persisting canvases', () => {
    expect(chatState).not.toContain('createPlayground');
    expect(chatState).not.toContain('updatePlayground');
    expect(chatState).not.toContain('deletePlayground');
    expect(chatState).not.toContain('executePlaygroundAgent');
    expect(chatState).toContain('executeInstantAgent');
    expect(chatState).toContain('executeInstantPlay');
  });

  it('shares one MCP tool selection across every column', () => {
    expect(chatToolbar).toContain("from './PlaygroundToolsPopover.svelte'");
    expect(chatToolbar).toContain('enabledCount={play.enabledToolCount}');
    expect(chatToolbar).toContain(
      'onEnableNames={(toolNames) => play.setEnabledToolNames(toolNames)}',
    );
    expect(toolsPopover).toContain('{#each visibleGroups as group');
    expect(toolsPopover).toContain('onToggleTool(row.name)');
    expect(chatState).toContain('buildPlaygroundToolGroups');
    expect(chatState).toContain('toggleEnabledToolName');
  });

  it('offers recovery on a failed run instead of only dismissing the error', () => {
    expect(errorBanner).toContain('Retry');
    expect(errorBanner).toContain('Dismiss error');
  });

  it('links provider setup to organization models settings only when an organization is active', () => {
    expect(chatPage).toContain('workspaceOrganizationRoutes.models($activeOrganization.slug)');
    expect(chatPage).not.toContain('workspaceProjectRoutes.models');
    expect(chatPage).toContain('{:else if providersHref}');
  });

  it('composes the transcript, metrics strip and error banner in the column', () => {
    expect(column).toContain("from './ComparisonTranscript.svelte'");
    expect(column).toContain("from './ComparisonMetricsStrip.svelte'");
    expect(column).toContain("from './RunErrorBanner.svelte'");
    expect(column).not.toContain('Output rate');
    expect(column).not.toContain('Copied to clipboard');
    expect(metricsStrip).toContain('Output rate');
    expect(transcript).toContain('Copied to clipboard');
  });
});
