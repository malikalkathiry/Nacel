<script lang="ts">
	import type { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import { cn } from '#lib/utils.js';

	let { highlight, class: className }: { highlight: HoverHighlight; class?: string } = $props();
</script>

<div
	bind:this={highlight.pill}
	aria-hidden="true"
	class="pointer-events-none absolute top-0 left-0 transition-[transform,width,height,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
	style={highlight.style()}
>
	<div class={cn('absolute inset-0', className)}></div>
</div>
