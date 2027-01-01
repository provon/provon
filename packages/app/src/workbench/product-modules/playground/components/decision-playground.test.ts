import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const componentsDir = __dirname;
const clientDir = resolve(componentsDir, '../client');
const readComponent = (file: string): string => readFileSync(resolve(componentsDir, file), 'utf8');
const readClient = (file: string): string => readFileSync(resolve(clientDir, file), 'utf8');
const routeLoad = readFileSync(
  resolve(componentsDir, '../routes/projects/[projectId]/playground/decisions/page.ts'),
  'utf8',
);

const page = readComponent('DecisionPlaygroundPage.svelte');
const resultPanel = readComponent('DecisionResultPanel.svelte');
const questionsEditor = readComponent('DecisionQuestionsEditor.svelte');
const state = readClient('decision-state.svelte.ts');
const examples = readClient('decision-examples.ts');

describe('Decision playground', () => {
  it('keeps chat and decision as exclusive playground modes', () => {
    expect(page).toContain('PlaygroundModeSwitch');
    expect(page).toContain('mode="decision"');
    expect(page).toContain('ModelSelect');
    expect(routeLoad).toContain("endpoint: 'decisions'");
  });

  it('links provider setup to the organization decision inventory route when an organization is active', () => {
    expect(page).toContain('workspaceOrganizationRoutes.modelsDecision($activeOrganization.slug)');
    expect(page).toContain('$activeOrganization');
    expect(page).not.toContain('workspaceProjectRoutes.modelsDecision');
    expect(page).not.toContain("kind: 'decision'");
  });

  it('groups examples by the answer type they demonstrate', () => {
    expect(examples).toContain("id: 'noul'");
    expect(examples).toContain("id: 'choice'");
    expect(examples).toContain("id: 'score'");
    expect(page).toContain('DECISION_EXAMPLE_GROUPS');
    expect(page).toContain('role="radio"');
  });

  it('edits the request as a form or as raw JSON, never both at once', () => {
    expect(page).toContain("{ value: 'form', label: 'Form' }");
    expect(page).toContain("{ value: 'json', label: 'JSON' }");
    expect(page).toContain('setEditorMode');
    expect(state).toContain("editorMode = $state<DecisionEditorMode>('form')");
    expect(questionsEditor).toContain('Yes / No');
  });

  it('runs the decision with the keyboard shortcut and resets the loaded example', () => {
    expect(page).toContain('event.key !==');
    expect(page).toContain('play.canRun');
    expect(page).toContain('Reset example');
    expect(page).toContain('Run decision');
    expect(page).toContain('<Kbd');
  });

  it('renders typed answers with a preview and raw JSON view', () => {
    expect(resultPanel).toContain("{ value: 'preview', label: 'Preview' }");
    expect(resultPanel).toContain("{ value: 'json', label: 'JSON' }");
    expect(resultPanel).toContain('Yes probability');
    expect(resultPanel).toContain('confidence');
    expect(resultPanel).toContain('Run to see results.');
  });

  it('does not stream decision responses', () => {
    expect(state).not.toContain('stream: true');
    expect(resultPanel).not.toContain('EventSource');
  });
});
