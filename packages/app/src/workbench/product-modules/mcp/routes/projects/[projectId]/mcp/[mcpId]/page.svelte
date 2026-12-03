<script lang="ts">
  import McpDetailPage from '../../../../../components/McpDetailPage.svelte';
  import type { McpDetailData } from '../../../../../components/mcp-detail-data';

  let { data } = $props<{ data: McpDetailData }>();
</script>

<McpDetailPage {data} />
