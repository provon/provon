import type { Component } from 'svelte';
import type { WorkspaceOrganization } from '@provon/api/workbench/api-types';

/**
 * Neutral default for the `$workbench/settings-extension` alias. A private host
 * supplies its own implementation through the alias to render organization
 * settings sections that are owned outside the public settings module.
 *
 * Sections are addressed by the id appended to
 * `/settings/organizations/:organizationId/:section` and receive only the
 * neutral organization identity; commercial data stays inside the host section.
 */
export interface SettingsExtensionSectionProps {
  organization: WorkspaceOrganization;
}

export interface SettingsExtensionSection {
  /** Section id used in the organization settings URL. */
  id: string;
  component: Component<SettingsExtensionSectionProps>;
}

export const settingsExtensionSections: SettingsExtensionSection[] = [];
