<script lang="ts">
	import Field from '#lib/components/forms/Field.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import {
		channelFieldLabels,
		extraChannelKinds,
		type PersonChannel
	} from '#lib/contact-channels.js';

	let { idPrefix, channels = [] }: { idPrefix: string; channels?: PersonChannel[] } = $props();

	const current = $derived(
		Object.fromEntries(
			extraChannelKinds.map((kind) => [
				kind,
				channels.find((channel) => channel.kind === kind && channel.primary)?.value ?? ''
			])
		)
	);
</script>

<details
	class="rounded-lg border px-3"
	open={extraChannelKinds.some((kind) => current[kind] !== '')}
>
	<summary class="flex min-h-11 cursor-pointer items-center text-sm font-medium">
		Kanal lain (opsional)
	</summary>
	<div class="flex flex-col gap-4 pb-3">
		{#each extraChannelKinds as kind (kind)}
			<Field
				label={channelFieldLabels[kind]}
				id={`${idPrefix}-${kind}`}
				hint={kind === 'telepon' ? 'Contoh: 021 5000 1234' : 'Nama pengguna, contoh: tokokamu'}
			>
				<Input
					id={`${idPrefix}-${kind}`}
					name={kind}
					type={kind === 'telepon' ? 'tel' : 'text'}
					maxlength={60}
					autocomplete="off"
					value={current[kind]}
				/>
				{#if current[kind]}
					<input type="hidden" name={`${kind}Before`} value={current[kind]} />
				{/if}
			</Field>
		{/each}
	</div>
</details>
