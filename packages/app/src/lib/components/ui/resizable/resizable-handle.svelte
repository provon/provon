<script lang="ts">
	import * as ResizablePrimitive from "paneforge";
	import { cn, type WithoutChildrenOrChild } from "$lib/utils";

	let {
		ref = $bindable(null),
		class: className,
		withHandle = false,
		...restProps
	}: WithoutChildrenOrChild<ResizablePrimitive.PaneResizerProps> & {
		withHandle?: boolean;
	} = $props();
</script>

<ResizablePrimitive.PaneResizer
	bind:ref
	data-slot="resizable-handle"
	class={cn(
                "cn-resizable-handle group focus-visible:ring-ring relative z-20 -mx-[3.5px] flex w-2 items-center justify-center bg-transparent before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-border before:transition-colors before:duration-200 hover:before:bg-primary/50 focus-visible:ring-1 focus-visible:ring-offset-1 focus-visible:outline-hidden data-[active=keyboard]:before:bg-primary/70 data-[active=pointer]:before:bg-primary data-[direction=vertical]:-my-[3.5px] data-[direction=vertical]:mx-0 data-[direction=vertical]:h-2 data-[direction=vertical]:w-full data-[direction=vertical]:before:inset-x-0 data-[direction=vertical]:before:inset-y-auto data-[direction=vertical]:before:top-1/2 data-[direction=vertical]:before:h-px data-[direction=vertical]:before:w-full data-[direction=vertical]:before:translate-x-0 data-[direction=vertical]:before:-translate-y-1/2 [&[data-direction=vertical]>div]:rotate-90",
		className
	)}
	{...restProps}
>
	{#if withHandle}
                <div class="z-10 flex h-6 w-1 shrink-0 rounded-lg bg-border transition-colors group-hover:bg-primary/50 group-data-[active=keyboard]:bg-primary/70 group-data-[active=pointer]:bg-primary"></div>
	{/if}
</ResizablePrimitive.PaneResizer>
