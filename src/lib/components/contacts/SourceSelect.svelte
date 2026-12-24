<script lang="ts">
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import {
		contactSourceLabels,
		contactSources,
		type ContactSource
	} from '#lib/contact-channels.js';

	let { id, value = null }: { id: string; value?: string | null } = $props();

	const legacy = $derived(value && !contactSources.includes(value as ContactSource) ? value : null);
</script>

<Field label="Sumber (opsional)" {id} hint="Dari mana orang ini mengenal usahamu.">
	<Select {id} name="source" value={value ?? ''}>
		<option value="">Tidak diisi</option>
		{#if legacy}
			<option value={legacy}>{legacy} (isian lama)</option>
		{/if}
		{#each contactSources as source (source)}
			<option value={source}>{contactSourceLabels[source]}</option>
		{/each}
	</Select>
	{#if value}
		<input type="hidden" name="sourceBefore" {value} />
	{/if}
</Field>
