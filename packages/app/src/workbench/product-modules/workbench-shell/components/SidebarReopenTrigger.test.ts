import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'SidebarReopenTrigger.svelte'), 'utf8');

describe('SidebarReopenTrigger', () => {
  it('shows the reopen trigger only while the sidebar is collapsed or on mobile', () => {
    expect(source).toContain("sidebar.state === 'collapsed' || sidebar.isMobile");
    expect(source).toContain('<Sidebar.Trigger');
    expect(source).toContain('aria-label="Open sidebar"');
  });

  it('keeps the collapsed update badge on the reopen trigger', () => {
    expect(source).toContain('<DesktopUpdateBadge />');
  });

  it('places the project primary action beside the reopen trigger', () => {
    expect(source).toContain('primaryAction?: SidebarPrimaryAction');
    expect(source).toContain('data-slot="sidebar-seat-primary-action"');
    expect(source).toContain('href={primaryAction.href}');
    expect(source).toContain('Icon icon={primaryAction.icon}');
    expect(source).toContain('aria-label={primaryAction.label}');
  });

  it('styles the seat controls as borderless ghost buttons', () => {
    expect(source).not.toContain('border border-border');
    expect(source).not.toContain('shadow-xs');
    expect(source).toContain('rounded-full');
    expect(source).toContain('hover:bg-foreground/5');
  });
});
