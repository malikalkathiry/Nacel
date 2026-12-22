<!--
	Popup styling adapted from shadcn-svelte's Select (https://github.com/huntabyte/shadcn-svelte, MIT),
	built on bits-ui Select (https://github.com/huntabyte/bits-ui, MIT).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import { Select as SelectPrimitive } from 'bits-ui';
	import CheckIcon from '@lucide/svelte/icons/check';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import ChevronUpIcon from '@lucide/svelte/icons/chevron-up';
	import { cn } from '#lib/utils.js';

	type Item = { value: string; label: string; disabled: boolean };

	let {
		children,
		value = $bindable(),
		class: className = '',
		id,
		disabled,
		'aria-label': ariaLabel,
		...rest
	}: Omit<HTMLSelectAttributes, 'value'> & { value?: string; children: Snippet } = $props();

	const emptyValue = '\u0000';
	const toBits = (v: string) => (v === '' ? emptyValue : v);
	const fromBits = (v: string) => (v === emptyValue ? '' : v);

	let native = $state<HTMLSelectElement>();
	let trigger = $state<HTMLButtonElement | null>(null);
	let items = $state<Item[]>([]);
	let labelId = $state<string>();
	let open = $state(false);
	let ready = $state(false);

	const current = $derived(value ?? '');
	const selected = $derived(items.find((item) => item.value === current));

	$effect(() => {
		if (!native) return;
		const select = native;
		const read = () => {
			items = Array.from(select.options, (option) => ({
				value: option.value,
				label: option.text,
				disabled: option.disabled
			}));
			const label = select.labels?.[0];
			if (label && select.id) {
				label.id ||= `${select.id}-label`;
				labelId = label.id;
			}
		};
		read();
		ready = true;
		const observer = new MutationObserver(read);
		observer.observe(select, {
			childList: true,
			subtree: true,
			attributes: true,
			characterData: true
		});
		return () => observer.disconnect();
	});

	const choose = (next: string) => {
		if (!native) return;
		native.value = fromBits(next);
		native.dispatchEvent(new Event('input', { bubbles: true }));
		native.dispatchEvent(new Event('change', { bubbles: true }));
	};
</script>

<div
	data-slot="select"
	class={cn('group/select relative h-9 w-full text-base md:text-sm', className)}
>
	<select
		bind:this={native}
		bind:value
		{id}
		{disabled}
		tabindex={ready ? -1 : undefined}
		aria-hidden={ready ? 'true' : undefined}
		class={ready
			? 'pointer-events-none absolute inset-0 size-full opacity-0'
			: 'absolute inset-0 size-full rounded-md border border-input bg-card px-2 text-foreground shadow-xs dark:bg-input/30'}
		onfocus={() => trigger?.focus()}
		{...rest}
	>
		{@render children()}
	</select>
	<SelectPrimitive.Root
		type="single"
		value={toBits(current)}
		onValueChange={choose}
		items={items.map((item) => ({ ...item, value: toBits(item.value) }))}
		disabled={disabled ?? undefined}
		bind:open
	>
		<SelectPrimitive.Trigger
			bind:ref={trigger}
			aria-label={ariaLabel}
			aria-labelledby={ariaLabel ? undefined : labelId}
			class={cn(
				'flex size-full items-center justify-between gap-2 rounded-md border border-input bg-card px-2.5 text-left text-foreground shadow-xs transition-[color,box-shadow,border-color] outline-none group-has-[select[aria-invalid=true]]/select:border-destructive group-has-[select[aria-invalid=true]]/select:ring-3 group-has-[select[aria-invalid=true]]/select:ring-destructive/20 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:border-ring dark:bg-input/30',
				!ready && 'invisible'
			)}
		>
			<span class={cn('truncate', (!selected || selected.disabled) && 'text-muted-foreground')}>
				{selected?.label ?? ''}
			</span>
			<ChevronDownIcon
				class={cn(
					'size-4 shrink-0 text-muted-foreground transition-transform duration-200',
					open && 'rotate-180'
				)}
			/>
		</SelectPrimitive.Trigger>
		<SelectPrimitive.Portal>
			<SelectPrimitive.Content
				sideOffset={4}
				class="relative z-50 max-h-(--bits-select-content-available-height) min-w-(--bits-select-anchor-width) origin-(--bits-select-content-transform-origin) overflow-hidden rounded-lg border bg-popover text-sm text-popover-foreground shadow-lg data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
			>
				<SelectPrimitive.ScrollUpButton
					class="flex h-6 cursor-default items-center justify-center text-muted-foreground"
				>
					<ChevronUpIcon class="size-4" />
				</SelectPrimitive.ScrollUpButton>
				<SelectPrimitive.Viewport class="max-h-72 p-1">
					{#each items as item, index (index)}
						<SelectPrimitive.Item
							value={toBits(item.value)}
							label={item.label}
							disabled={item.disabled}
							class="relative flex min-h-9 w-full cursor-default items-center gap-2 rounded-md py-1.5 pr-8 pl-2.5 outline-none select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground md:min-h-8"
						>
							{#snippet children({ selected: isSelected })}
								<span class="truncate">{item.label}</span>
								{#if isSelected}
									<CheckIcon class="absolute right-2.5 size-4 text-primary" />
								{/if}
							{/snippet}
						</SelectPrimitive.Item>
					{/each}
				</SelectPrimitive.Viewport>
				<SelectPrimitive.ScrollDownButton
					class="flex h-6 cursor-default items-center justify-center text-muted-foreground"
				>
					<ChevronDownIcon class="size-4" />
				</SelectPrimitive.ScrollDownButton>
			</SelectPrimitive.Content>
		</SelectPrimitive.Portal>
	</SelectPrimitive.Root>
</div>
