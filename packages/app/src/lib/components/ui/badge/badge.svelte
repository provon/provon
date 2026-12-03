<script lang="ts" module>
	import { type VariantProps } from "tailwind-variants";
	import { tv } from "$lib/utils/tv";

	export const badgeVariants = tv({
		base: "h-6 gap-1 rounded-full border border-transparent px-2.5 py-0.5 text-caption font-medium transition-all has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&>svg]:size-3! focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive group/badge inline-flex w-fit shrink-0 items-center justify-center overflow-hidden whitespace-nowrap transition-colors focus-visible:ring-[3px] [&>svg]:pointer-events-none",
		variants: {
			variant: {
				default: "bg-primary text-primary-foreground [a]:hover:bg-primary/90",
				secondary: "bg-secondary text-secondary-foreground [a]:hover:bg-foreground/8",
				destructive: "bg-destructive-muted text-destructive-muted-foreground [a]:hover:bg-destructive/20 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
				outline: "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground bg-transparent",
				ghost: "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/60",
				link: "text-foreground underline-offset-4 hover:underline",
				success: "bg-success-muted text-success-muted-foreground",
				error: "bg-destructive-muted text-destructive-muted-foreground",
				warning: "bg-warning-muted text-warning-muted-foreground",
				info: "bg-info-muted text-info-muted-foreground",
			},
		},
		defaultVariants: {
			variant: "default",
		},
	});

	export type BadgeVariant = VariantProps<typeof badgeVariants>["variant"];
</script>

<script lang="ts">
	import type { HTMLAnchorAttributes } from "svelte/elements";
	import { cn, type WithElementRef } from "$lib/utils";

	let {
		ref = $bindable(null),
		href,
		class: className,
		variant = "default",
		children,
		...restProps
	}: WithElementRef<HTMLAnchorAttributes> & {
		variant?: BadgeVariant;
	} = $props();
</script>

<svelte:element
	this={href ? "a" : "span"}
	bind:this={ref}
	data-slot="badge"
	{href}
	class={cn(badgeVariants({ variant }), className)}
	{...restProps}
>
	{@render children?.()}
</svelte:element>
