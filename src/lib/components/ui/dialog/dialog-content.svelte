<script lang="ts">
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';
	import SheetOverlay from '#lib/components/ui/sheet/sheet-overlay.svelte';
	import SheetPortal from '#lib/components/ui/sheet/sheet-portal.svelte';
	import { cn, type WithoutChildrenOrChild } from '#lib/utils.js';
	import type { Snippet } from 'svelte';

	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & { children: Snippet } = $props();
</script>

<SheetPortal>
	<SheetOverlay />
	<DialogPrimitive.Content
		bind:ref
		data-slot="dialog-content"
		class={cn(
			'fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] flex-col gap-4 overflow-hidden rounded-t-2xl border bg-popover text-sm text-popover-foreground shadow-lg duration-200 data-closed:animate-out data-closed:fade-out-0 data-closed:slide-out-to-bottom-10 data-open:animate-in data-open:fade-in-0 data-open:slide-in-from-bottom-10 md:inset-auto md:top-1/2 md:left-1/2 md:w-full md:max-w-lg md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl md:data-closed:slide-out-to-bottom-0 md:data-closed:zoom-out-95 md:data-open:slide-in-from-bottom-0 md:data-open:zoom-in-95',
			className
		)}
		{...restProps}
	>
		{@render children?.()}
		<DialogPrimitive.Close>
			{#snippet child({ props })}
				<Button variant="ghost" class="absolute top-2 right-2 size-11" size="icon-sm" {...props}>
					<XIcon />
					<span class="sr-only">Tutup</span>
				</Button>
			{/snippet}
		</DialogPrimitive.Close>
	</DialogPrimitive.Content>
</SheetPortal>
