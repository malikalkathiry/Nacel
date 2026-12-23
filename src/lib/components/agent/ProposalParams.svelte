<script lang="ts">
	import { describeParams } from '#lib/approval-params.js';

	let { actionType, params }: { actionType: string; params: unknown } = $props();
	const rows = $derived(describeParams(actionType, params));
</script>

{#if rows.length > 0}
	<dl class="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
		{#each rows as row (row.label)}
			<div class="flex flex-col gap-0.5">
				<dt class="text-xs font-medium text-muted-foreground">{row.label}</dt>
				<dd
					class={row.long
						? 'max-h-64 overflow-auto break-words whitespace-pre-wrap'
						: 'break-words'}
				>
					{row.value}
				</dd>
			</div>
		{/each}
	</dl>
{/if}
