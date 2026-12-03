<script lang="ts">
  import DashboardPageShell from '../../../../../components/DashboardPageShell.svelte';
  import type { DashboardPageData } from '../load-dashboard-page';

  let { data }: { data: DashboardPageData } = $props();
</script>

<DashboardPageShell
  projectId={data.projectId}
  projectSlug={data.projectSlug}
  projectActivatedAt={data.project.activatedAt}
  initialRange={data.range}
  initialPageFilters={data.pageFilters}
  dashboard={data.dashboard}
  dashboards={data.dashboards}
  defaultDashboardId={data.defaultDashboardId}
  canEdit={data.canEdit}
/>
