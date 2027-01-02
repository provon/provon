<script lang="ts">
  import { Trash2 } from '@lucide/svelte';
  import { toast } from 'svelte-sonner';
  import type { ProjectSettings } from '@provon/api/workbench/api-types';
  import { apiClient } from '$lib/api/browser-client';
  import { deleteProject } from '$lib/api/projects';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';

  let {
    project,
    onDeleted,
  }: {
    project: ProjectSettings;
    onDeleted: () => Promise<void> | void;
  } = $props();

  let deleteDialogOpen = $state(false);
  let deleteConfirmation = $state('');
  let submitting = $state(false);

  const deleteConfirmed = $derived(deleteConfirmation === project.name);

  function openDeleteDialog(): void {
    deleteConfirmation = '';
    deleteDialogOpen = true;
  }

  async function handleDelete(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    if (deleteConfirmation !== project.name) {
      toast.error('Enter the project name exactly to confirm deletion');
      return;
    }
    submitting = true;
    try {
      await deleteProject(apiClient.withProject(project.id));
      await onDeleted();
    } catch (error) {
      toast.error('Could not delete project', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submitting = false;
    }
  }
</script>

<SettingsSection title="Danger zone" description="Destructive actions cannot be undone.">
  <div class="flex flex-col gap-4 py-3 sm:flex-row sm:items-center sm:justify-between">
    <div>
      <p class="flex items-center gap-2 font-medium">
        <Trash2 class="size-4 text-destructive" aria-hidden="true" />Delete {project.name}
      </p>
      <p class="mt-1 text-label text-muted-foreground">
        Project access ends immediately and its API keys are revoked. This cannot be undone.
      </p>
    </div>
    <Button type="button" variant="destructive" onclick={openDeleteDialog}>Delete project</Button>
  </div>
</SettingsSection>

<AlertDialog.Root bind:open={deleteDialogOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Delete project?</AlertDialog.Title>
      <AlertDialog.Description>
        This action cannot be undone. Type <strong>{project.name}</strong> to confirm.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <form method="POST" onsubmit={handleDelete} class="space-y-3">
      <Label for="delete-project-confirmation">Project name</Label>
      <Input
        id="delete-project-confirmation"
        name="confirmation"
        bind:value={deleteConfirmation}
        autocomplete="off"
        placeholder={project.name}
      />
      <AlertDialog.Footer>
        <AlertDialog.Cancel type="button">Cancel</AlertDialog.Cancel>
        <Button
          type="submit"
          variant="destructive"
          disabled={!deleteConfirmed || submitting}
          aria-busy={submitting}
        >
          Delete project
        </Button>
      </AlertDialog.Footer>
    </form>
  </AlertDialog.Content>
</AlertDialog.Root>
