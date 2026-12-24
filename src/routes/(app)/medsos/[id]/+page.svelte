<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import CalendarCheck from '@lucide/svelte/icons/calendar-check';
	import Pencil from '@lucide/svelte/icons/pencil';
	import XCircle from '@lucide/svelte/icons/x-circle';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import PostTargetFields from '#lib/components/medsos/PostTargetFields.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatDateTime, posterStatusClasses, posterStatusLabels } from '#lib/format.js';
	import {
		socialChannelStatusClasses,
		socialChannelStatusLabels,
		socialPlatformLabels,
		socialPostStatusClasses,
		socialPostStatusLabels,
		socialTargetStatusClasses,
		socialTargetStatusLabels,
		toDatetimeLocal
	} from '#lib/medsos/posts.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const post = $derived(data.post);
	const targetIds = $derived(new Set(post.channels.map((c) => c.id)));
	const allChannelsActive = $derived(
		post.channels.length > 0 && post.channels.every((c) => c.status === 'aktif')
	);
	const posterReady = $derived(!post.posterId || post.posterStatus === 'disetujui');
	const canEdit = $derived(post.status === 'draf');
	const canCancel = $derived(post.status === 'draf' || post.status === 'terjadwal');
</script>

<svelte:head><title>{post.title} · Medsos · Nacel</title></svelte:head>

<div class="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 md:p-8">
	<a
		href={resolve('/(app)/medsos')}
		class="inline-flex h-11 w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	>
		<ArrowLeft class="size-4" /> Kembali ke Medsos
	</a>

	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="flex flex-col gap-1">
			<div class="flex flex-wrap items-center gap-2">
				<h1 class="text-2xl font-semibold tracking-tight">{post.title}</h1>
				<span
					class="rounded-full px-2.5 py-0.5 text-xs font-medium {socialPostStatusClasses[
						post.status
					]}"
				>
					{socialPostStatusLabels[post.status]}
				</span>
			</div>
			<p class="text-sm text-muted-foreground">
				{post.scheduledAt
					? `Jadwal: ${formatDateTime(post.scheduledAt, page.data.timezone)}`
					: 'Belum dijadwalkan'}
				{#if post.approvedAt}· Disetujui {formatDateTime(post.approvedAt, page.data.timezone)}{/if}
			</p>
		</div>

		<div class="flex flex-wrap gap-2">
			{#if canEdit}
				{@render editDraftSheet()}
				{@render scheduleSheet()}
			{/if}
			{#if canCancel}
				{@render cancelSheet()}
			{/if}
		</div>
	</header>

	<SavedNotice done={form?.done} />

	<div class="rounded-xl border bg-muted/40 p-4 text-xs text-muted-foreground" role="note">
		Persetujuan mengikat isi, poster, kanal, dan jadwal. Tanpa persetujuan sebelum jam tayang,
		posting tidak dijadwalkan. Posting terjadwal diterbitkan otomatis per kanal. Jika ada kanal yang
		gagal, minta agen menerbitkan ulang: hanya kanal yang belum terbit yang dicoba lagi.
	</div>

	{#if post.errorReason}
		<p
			class="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
			role="alert"
		>
			{post.errorReason}
		</p>
	{/if}

	<div class="grid gap-4 md:grid-cols-2">
		<section class="flex flex-col gap-2 rounded-xl border bg-card p-4">
			<h2 class="text-sm font-medium">Isi & caption</h2>
			<p class="text-sm whitespace-pre-wrap">{post.caption}</p>
		</section>

		<section class="flex flex-col gap-3 rounded-xl border bg-card p-4">
			<h2 class="text-sm font-medium">Kanal target ({post.channels.length})</h2>
			{#if post.channels.length === 0}
				<p class="text-xs text-muted-foreground">Belum ada kanal target dipilih.</p>
			{:else}
				<ul class="flex flex-col gap-3">
					{#each post.channels as ch (ch.id)}
						<li class="flex flex-col gap-1 text-sm">
							<div class="flex items-center justify-between gap-2">
								<div class="min-w-0">
									<p class="truncate font-medium">{ch.displayName}</p>
									<p class="truncate text-xs text-muted-foreground">
										{socialPlatformLabels[ch.platform]} · {ch.handle}
									</p>
								</div>
								<div class="flex shrink-0 flex-col items-end gap-1">
									<span
										class="rounded-full px-2 py-0.5 text-xs font-medium {socialTargetStatusClasses[
											ch.targetStatus
										]}"
									>
										{socialTargetStatusLabels[ch.targetStatus]}
									</span>
									<span
										class="rounded-full px-2 py-0.5 text-xs font-medium {socialChannelStatusClasses[
											ch.status
										]}"
									>
										Kanal {socialChannelStatusLabels[ch.status].toLowerCase()}
									</span>
								</div>
							</div>
							{#if ch.targetStatus === 'terbit'}
								<p class="text-xs text-muted-foreground">
									{ch.publishedAt
										? `Terbit ${formatDateTime(ch.publishedAt, page.data.timezone)}`
										: 'Terbit'}{ch.externalId ? ` · ID ${ch.externalId}` : ''}
								</p>
							{:else if ch.errorReason}
								<p class="text-xs text-destructive">{ch.errorReason}</p>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>

	{#if post.posterId}
		<section class="flex flex-col gap-3 rounded-xl border bg-card p-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="text-sm font-medium">Poster Studio tertaut</h2>
				{#if post.posterStatus}
					<span
						class="rounded-full px-2 py-0.5 text-xs font-medium {posterStatusClasses[
							post.posterStatus
						] ?? 'bg-muted text-muted-foreground'}"
					>
						{posterStatusLabels[post.posterStatus] ?? post.posterStatus}
					</span>
				{/if}
			</div>
			<p class="text-sm">{post.posterTitle ?? 'Poster'}</p>
			{#if post.posterRenderFileId}
				<div class="max-w-xs overflow-hidden rounded-lg border bg-muted">
					<img
						src={resolve('/(app)/studio/berkas/[id]', { id: post.posterRenderFileId })}
						alt={`Poster ${post.posterTitle ?? post.title}`}
						class="h-auto w-full object-contain"
					/>
				</div>
			{/if}
		</section>
	{/if}
</div>

{#snippet editDraftSheet()}
	<ActionSheet
		label="Ubah draf"
		icon={Pencil}
		variant="outline"
		title="Ubah draf posting"
		description="Mengubah isi draf menaikkan versi dan membatalkan persetujuan jadwal yang tertunda."
		action="?/updateDraft"
		submitLabel="Simpan draf"
	>
		{#snippet fields()}
			<Field label="Judul posting" id="edit-title">
				<Input id="edit-title" name="title" value={post.title} required maxlength={120} />
			</Field>
			<PostTargetFields
				channels={data.channels}
				selected={[...targetIds]}
				caption={post.caption}
				idPrefix="edit"
			/>
			{#if data.posters.length > 0}
				<Field label="Poster Studio (opsional)" id="edit-poster">
					<Select id="edit-poster" name="posterId" value={post.posterId ?? ''}>
						<option value="">Tanpa poster</option>
						{#each data.posters as p (p.id)}
							<option value={p.id}>
								{p.title} ({posterStatusLabels[p.status] ?? p.status})
							</option>
						{/each}
					</Select>
				</Field>
			{/if}
			<Field label="Rencana jadwal tayang (opsional)" id="edit-schedule" hint="Zona waktu WIB.">
				<Input
					id="edit-schedule"
					type="datetime-local"
					name="scheduledLocal"
					value={toDatetimeLocal(post.scheduledAt, page.data.timezone)}
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet scheduleSheet()}
	<ActionSheet
		label="Jadwalkan"
		icon={CalendarCheck}
		title="Jadwalkan posting"
		description="Menandai posting sebagai Terjadwal setelah seluruh syarat terpenuhi. Posting terbit otomatis ke kanal saat jam tayang."
		action="?/schedule"
		submitLabel="Setujui & jadwalkan"
	>
		{#snippet fields()}
			<Field label="Waktu tayang (WIB)" id="sched-time">
				<Input
					id="sched-time"
					type="datetime-local"
					name="scheduledLocal"
					value={data.defaultSchedule}
					required
				/>
			</Field>
			{#if !allChannelsActive || !posterReady}
				<p
					class="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
					role="alert"
				>
					{#if !allChannelsActive}
						Semua kanal target harus berstatus Aktif sebelum bisa dijadwalkan.
					{/if}
					{#if !posterReady}
						Poster Studio yang dilampirkan belum berstatus Disetujui.
					{/if}
				</p>
			{/if}
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet cancelSheet()}
	<ActionSheet
		label="Batalkan"
		icon={XCircle}
		variant="outline"
		title="Batalkan posting"
		description="Posting akan ditandai Dibatalkan dan tercatat di Audit."
		action="?/cancel"
		submitLabel="Batalkan posting"
	>
		{#snippet fields()}
			<p class="text-sm text-muted-foreground">
				Posting "{post.title}" akan berstatus Dibatalkan.
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}
