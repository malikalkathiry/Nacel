<script lang="ts">
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';

	export type SubNavTab = {
		href: string;
		label: string;
		active: boolean;
		badge?: number;
	};

	let { label, tabs }: { label: string; tabs: SubNavTab[] } = $props();

	const tabGlide = new HoverHighlight();
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- callers pass pre-resolved paths via resolve() -->
<nav
	onmouseleave={tabGlide.hide}
	onfocusout={tabGlide.hide}
	class="relative flex flex-wrap gap-x-1 border-b px-4 min-[400px]:flex-nowrap min-[400px]:overflow-x-auto md:px-8"
	aria-label={label}
>
	<HoverGlide highlight={tabGlide} class="my-1.5 rounded-lg bg-accent ring-1 ring-border/70" />
	{#each tabs as tab (tab.href)}
		<a
			href={tab.href}
			onmouseenter={tabGlide.move}
			onfocus={tabGlide.move}
			aria-current={tab.active ? 'page' : undefined}
			class="group relative z-10 flex h-11 shrink-0 items-center border-b-2 px-2 text-sm font-medium transition-[color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] min-[400px]:px-3 {tab.active
				? 'border-primary text-foreground'
				: 'border-transparent text-muted-foreground hover:text-foreground'}"
		>
			<span
				class="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
			>
				{tab.label}
			</span>
			{#if tab.badge}
				<span
					class="ml-1.5 flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] leading-5 font-medium text-background"
				>
					{tab.badge > 99 ? '99+' : tab.badge}
				</span>
			{/if}
		</a>
	{/each}
</nav>
