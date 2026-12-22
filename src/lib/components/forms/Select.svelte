<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import { cn } from '#lib/utils.js';

	let {
		children,
		value = $bindable(),
		class: className = '',
		...rest
	}: Omit<HTMLSelectAttributes, 'value'> & { value?: string; children: Snippet } = $props();
</script>

<select
	bind:value
	class={cn(
		'h-9 w-full rounded-md border border-input bg-card px-2.5 text-base text-foreground shadow-xs transition-[color,box-shadow,border-color] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30',
		className
	)}
	{...rest}
>
	{@render children()}
</select>
