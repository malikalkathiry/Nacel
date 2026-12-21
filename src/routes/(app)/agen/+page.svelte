<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import AgentChat from '#lib/components/agent/AgentChat.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const selectThread = (id: string | null) =>
		goto(id ? resolve(`/(app)/agen?thread=${id}`) : resolve('/(app)/agen'));
</script>

<svelte:head>
	<title>Agen · Nacel</title>
</svelte:head>

<div
	class="mx-auto flex h-[calc(100dvh-9.5rem-env(safe-area-inset-bottom))] min-h-0 w-full max-w-3xl flex-col gap-4 p-4 md:h-[calc(100dvh-4.5rem)] md:p-8"
>
	<header class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold tracking-tight">Agen</h1>
		<p class="text-sm text-muted-foreground">
			Tanya stok atau kontak, atau minta agen mengajukan perubahan. Perubahan berdampak menunggu
			persetujuanmu. Agen tidak pernah memindahkan uang.
		</p>
	</header>

	<AgentChat
		{data}
		refresh={() => invalidate('app:agen')}
		onSelectThread={selectThread}
		prefill={page.url.searchParams.get('pesan')?.slice(0, 500) ?? ''}
	/>
</div>
