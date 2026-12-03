import AccountMenuExtension from './account-menu-extension.svelte';

/**
 * Neutral default for the `$workbench/account-menu-extension` alias. Stays
 * disabled in the community build; a private host may point the alias at a
 * module with `enabled = true` without forking the public shell.
 */
export const accountMenuExtensionEnabled = false;

export { AccountMenuExtension };
