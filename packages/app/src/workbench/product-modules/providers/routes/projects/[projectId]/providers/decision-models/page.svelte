<script lang="ts">
  import ProvidersInventoryPage from '../../../../../components/ProvidersInventoryPage.svelte';

  let { data } = $props();
</script>

<ProvidersInventoryPage {data} family="decision" />
