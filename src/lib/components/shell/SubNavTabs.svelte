<script lang="ts">
	export type SubNavTab = {
		href: string;
		label: string;
		active: boolean;
	};

	let { label, tabs }: { label: string; tabs: SubNavTab[] } = $props();

	let navEl: HTMLElement | null = $state(null);
	let hoverPill = $state({ left: 0, width: 0, visible: false });

	function movePill(target: EventTarget | null) {
		if (!navEl || !(target instanceof HTMLElement)) return;
		const navRect = navEl.getBoundingClientRect();
		const itemRect = target.getBoundingClientRect();
		hoverPill = {
			left: itemRect.left - navRect.left + navEl.scrollLeft,
			width: itemRect.width,
			visible: true
		};
	}

	function hidePill() {
		hoverPill = { ...hoverPill, visible: false };
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- callers pass pre-resolved paths via resolve() -->
<nav
	bind:this={navEl}
	onmouseleave={hidePill}
	class="relative flex flex-wrap gap-x-1 border-b px-4 min-[400px]:flex-nowrap min-[400px]:overflow-x-auto md:px-8"
	aria-label={label}
>
	<div
		aria-hidden="true"
		class="pointer-events-none absolute top-1.5 bottom-1.5 left-0 rounded-lg bg-accent ring-1 ring-border/70 transition-[transform,width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
		style:width={`${hoverPill.width}px`}
		style:transform={`translateX(${hoverPill.left}px)`}
		style:opacity={hoverPill.visible ? 1 : 0}
	></div>
	{#each tabs as tab (tab.href)}
		<a
			href={tab.href}
			onmouseenter={(e) => movePill(e.currentTarget)}
			onfocus={(e) => movePill(e.currentTarget)}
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
		</a>
	{/each}
</nav>
