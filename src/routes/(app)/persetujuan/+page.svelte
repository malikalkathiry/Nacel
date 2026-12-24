<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import ClipboardCheck from '@lucide/svelte/icons/clipboard-check';
	import Play from '@lucide/svelte/icons/play';
	import RotateCw from '@lucide/svelte/icons/rotate-cw';
	import ProposalParams from '#lib/components/agent/ProposalParams.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { actorLabels, formatDateTime, riskLabels, statusLabels } from '#lib/format.js';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let busy = $state(false);

	const submit = () => {
		busy = true;
		return async ({ update }: { update: () => Promise<void> }) => {
			await update();
			await invalidateAll();
			busy = false;
		};
	};
</script>

<svelte:head>
	<title>Persetujuan · Nacel</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="flex flex-col gap-1">
			<h1 class="text-2xl font-semibold tracking-tight">Persetujuan</h1>
			<p class="text-sm text-muted-foreground">
				Usulan agen yang menunggu keputusanmu. Agen tidak pernah memindahkan uang.
			</p>
		</div>
		{#if data.agentPaused}
			<form method="POST" action="?/pause" use:enhance={submit}>
				<input type="hidden" name="paused" value="false" />
				<Button type="submit" variant="outline" disabled={busy}>
					<Play class="size-4" /> Lanjutkan agen
				</Button>
			</form>
		{/if}
	</header>

	{#if data.agentPaused}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			Agen sedang dijeda. Usulan baru ditolak sampai agen dilanjutkan.
		</p>
	{/if}

	{#if form && 'message' in form && form.message}
		<p
			class="rounded-lg border border-destructive/40 px-4 py-3 text-sm text-destructive"
			role="alert"
		>
			{form.message}
		</p>
	{/if}

	{#if data.stuck.length > 0}
		<section class="flex flex-col gap-3">
			<h2 class="text-sm font-medium">Sudah disetujui, belum berjalan</h2>
			<ul class="flex flex-col gap-4">
				{#each data.stuck as proposal (proposal.id)}
					<li class="flex flex-col gap-4 rounded-xl border border-destructive/40 bg-card p-5">
						<div class="flex flex-col gap-1">
							<div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
								<span>{actorLabels[proposal.proposerType] ?? proposal.proposerType}</span>
								{#if proposal.decidedAt}
									<span>·</span>
									<span>Disetujui {formatDateTime(proposal.decidedAt, page.data.timezone)}</span>
								{/if}
							</div>
							<h3 class="text-base font-medium">{proposal.summary}</h3>
							<p class="text-sm text-muted-foreground">
								Kamu sudah menyetujui usulan ini, tetapi aksinya belum selesai dijalankan. Coba
								jalankan ulang; kalau masa berlakunya sudah lewat, usulan ditandai kedaluwarsa.
							</p>
						</div>
						<ProposalParams actionType={proposal.actionType} params={proposal.params} />
						<form method="POST" action="?/retry" use:enhance={submit}>
							<input type="hidden" name="proposalId" value={proposal.id} />
							<Button type="submit" variant="outline" disabled={busy}>
								<RotateCw class="size-4" /> Jalankan ulang
							</Button>
						</form>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if data.pending.length === 0}
		<section
			class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-16 text-center"
		>
			<span
				class="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground"
			>
				<ClipboardCheck class="size-6" />
			</span>
			<h2 class="text-base font-medium">Tidak ada yang menunggu persetujuan</h2>
			<p class="max-w-md text-sm text-muted-foreground">
				Usulan agen yang berdampak akan muncul di sini.
			</p>
		</section>
	{:else}
		<ul class="flex flex-col gap-4">
			{#each data.pending as proposal (proposal.id)}
				<li class="flex flex-col gap-4 rounded-xl border bg-card p-5">
					<div class="flex flex-col gap-1">
						<div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
							<span class="rounded-full bg-muted px-2 py-0.5 font-medium">
								{riskLabels[proposal.riskClass] ?? 'Perlu persetujuan'}
							</span>
							<span>{actorLabels[proposal.proposerType] ?? proposal.proposerType}</span>
							<span>·</span>
							<span>{formatDateTime(proposal.createdAt, page.data.timezone)}</span>
							<span>·</span>
							<span>
								Berlaku sampai {formatDateTime(proposal.expiresAt, page.data.timezone)}, lewat itu
								batal otomatis
							</span>
						</div>
						<h2 class="text-base font-medium">{proposal.summary}</h2>
					</div>
					<ul class="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
						{#each proposal.impacts as impact (impact)}
							<li>{impact}</li>
						{/each}
					</ul>
					<ProposalParams actionType={proposal.actionType} params={proposal.params} />
					<form method="POST" action="?/decide" use:enhance={submit} class="flex flex-wrap gap-2">
						<input type="hidden" name="proposalId" value={proposal.id} />
						<input type="hidden" name="payloadHash" value={proposal.payloadHash} />
						<Button type="submit" name="decision" value="setuju" disabled={busy}>Setujui</Button>
						<Button type="submit" name="decision" value="tolak" variant="outline" disabled={busy}>
							Tolak
						</Button>
					</form>
				</li>
			{/each}
		</ul>
	{/if}

	{#if data.recent.length > 0}
		<section class="flex flex-col gap-3">
			<h2 class="text-sm font-medium">Keputusan terakhir</h2>
			<ul class="divide-y rounded-xl border bg-card">
				{#each data.recent as item (item.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
						<span class="min-w-0 flex-1">
							{item.summary}
							{#if item.error}
								<span class="mt-0.5 block text-xs text-destructive">{item.error}</span>
							{/if}
						</span>
						<span class="text-xs text-muted-foreground">
							{statusLabels[item.status] ?? item.status} · {formatDateTime(
								item.updatedAt,
								page.data.timezone
							)}
						</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>
