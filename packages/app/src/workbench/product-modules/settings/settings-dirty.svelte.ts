/**
 * Shared dirty state for the settings overlay. Sections own their form state;
 * the overlay only needs to know whether leaving the current section would
 * discard an edit.
 */
export class SettingsDirtyTracker {
  dirty = $state(false);

  setDirty(value: boolean): void {
    this.dirty = value;
  }

  reset(): void {
    this.dirty = false;
  }
}
