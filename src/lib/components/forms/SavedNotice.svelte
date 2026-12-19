<script lang="ts">
	import { resolve } from '$app/paths';

	let { done }: { done?: string } = $props();
</script>

{#if done}
	<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
		Tersimpan: {done}.
		<a class="underline underline-offset-4" href={resolve('/(app)/audit')}>Lihat di Audit</a>
	</p>
{/if}
