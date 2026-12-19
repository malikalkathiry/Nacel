<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLSelectAttributes } from 'svelte/elements';

	let {
		children,
		value = $bindable(''),
		...rest
	}: Omit<HTMLSelectAttributes, 'value'> & { value?: string; children: Snippet } = $props();
</script>

<select
	bind:value
	class="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
	{...rest}
>
	{@render children()}
</select>
