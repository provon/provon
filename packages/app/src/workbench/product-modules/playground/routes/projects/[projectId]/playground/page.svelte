<script lang="ts">
  import ChatPlaygroundPage from '../../../../components/ChatPlaygroundPage.svelte';

  let props = $props();
</script>

<svelte:head>
  <title>Chat playground · Provon</title>
</svelte:head>

<ChatPlaygroundPage {...props} />
