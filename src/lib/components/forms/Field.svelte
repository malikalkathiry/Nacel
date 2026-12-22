<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Label } from '#lib/components/ui/label/index.js';

	let {
		label,
		id,
		hint,
		children
	}: { label: string; id: string; hint?: string; children: Snippet } = $props();
</script>

<div class="flex flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	{@render children()}
	{#if hint}
		<p id={`${id}-hint`} class="text-xs text-muted-foreground">{hint}</p>
	{/if}
</div>
