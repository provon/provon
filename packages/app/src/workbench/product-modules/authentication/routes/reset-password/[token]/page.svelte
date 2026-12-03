<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Card from '$lib/components/ui/card';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import * as Alert from '$lib/components/ui/alert';
  import AuthCardShell from '../../../components/AuthCardShell.svelte';
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import { apiClient } from '$lib/api/browser-client';
  import { resetPassword } from '$lib/api/auth';

  // One fixed control height (40px) at every breakpoint; 16px input text keeps
  // iOS Safari from auto-zooming on focus. The important `md:` variant
  // deterministically overrides the base Input's own responsive md text size.
  const authInputClass = 'h-10 text-control md:text-control!';

  let { data } = $props<{ data: { token: string } }>();
  let error = $state('');
  let submitting = $state(false);
  let passwordVisible = $state(false);

  async function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (submitting) return;

    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const password = String(formData.get('password') ?? '');

    if (password.length < 8) {
      error = 'Password must be at least 8 characters long';
      return;
    }

    submitting = true;
    error = '';

    try {
      await resetPassword(apiClient, {
        token: data.token,
        password,
        confirmPassword: password,
      });
      window.location.href = '/login?reset=1';
    } catch (submitError) {
      error = submitError instanceof Error ? submitError.message : 'Unable to reset password';
      submitting = false;
    }
  }
</script>

<svelte:head>
  <title>Set new password · Provon</title>
</svelte:head>

<AuthCardShell title="Reset access" description="Set a new password to return to your Provon workbench.">
  <Card.Content class="space-y-4">
    {#if error}
      <Alert.Root variant="destructive">
        <Alert.Title>Unable to reset password</Alert.Title>
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>
    {/if}

    <form class="space-y-4" method="POST" onsubmit={handleSubmit}>
      <div class="space-y-2">
        <Label for="password">New password</Label>
        <div class="relative">
          <Input class={`${authInputClass} pr-11`} id="password" name="password" type={passwordVisible ? 'text' : 'password'} autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck={false} required minlength={8} placeholder="At least 8 characters" />
          <button
            class="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            type="button"
            aria-label={passwordVisible ? 'Hide password' : 'Show password'}
            aria-pressed={passwordVisible}
            onclick={() => (passwordVisible = !passwordVisible)}
          >
            {#if passwordVisible}<EyeOff class="size-4" />{:else}<Eye class="size-4" />{/if}
          </button>
        </div>
        <p class="text-caption text-muted-foreground">Must be at least 8 characters long.</p>
      </div>
      <Button class="h-10 w-full text-body font-medium shadow-none" type="submit" disabled={submitting}>
        {submitting ? 'Updating...' : 'Update password'}
      </Button>
    </form>
  </Card.Content>
  <Card.Footer class="justify-center text-subhead text-muted-foreground">
    <a class="font-medium text-primary underline-offset-4 hover:underline" href="/login">Back to sign in</a>
  </Card.Footer>
</AuthCardShell>
