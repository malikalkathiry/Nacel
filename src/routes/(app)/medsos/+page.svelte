<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
	import Calendar from '@lucide/svelte/icons/calendar';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import List from '@lucide/svelte/icons/list';
	import Megaphone from '@lucide/svelte/icons/megaphone';
	import Plus from '@lucide/svelte/icons/plus';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Search from '@lucide/svelte/icons/search';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { formatDateTime, posterStatusLabels } from '#lib/format.js';
	import {
		formatShortDate,
		requiresPageSelection,
		socialChannelSettableStatuses,
		socialChannelStatusClasses,
		socialChannelStatusLabels,
		socialPlatformLabels,
		socialPlatforms,
		socialPostStatusClasses,
		socialPostStatusLabels,
		socialPostStatuses,
		toJakartaDateKey,
		type SocialPlatform
	} from '#lib/medsos/posts.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let search = $state('');
	let channelFilter = $state('');
	let statusFilter = $state('semua');
	let newPlatform = $state<SocialPlatform>('instagram');

	$effect(() => {
		search = data.query;
		channelFilter = data.channelId;
		statusFilter = data.status;
	});

	const attentionChannels = $derived(
		data.channels.filter((c) => c.status === 'perlu_sambung_ulang' || c.status === 'pilih_halaman')
	);
	const hasActiveFilters = $derived(
		data.query !== '' || data.channelId !== '' || data.status !== 'semua'
	);

	function applyQuery(
		next: {
			tampilan?: 'daftar' | 'minggu';
			minggu?: string;
			kanal?: string;
			status?: string;
			q?: string;
		} = {}
	) {
		const view = next.tampilan ?? data.view;
		const week = next.minggu ?? data.weekStart;
		const kanal = next.kanal ?? channelFilter;
		const status = next.status ?? statusFilter;
		const q = (next.q ?? search).trim();
		const params = new SvelteURLSearchParams();
		if (view === 'minggu') params.set('tampilan', 'minggu');
		if (view === 'minggu' && week !== data.currentWeekStart) params.set('minggu', week);
		if (kanal) params.set('kanal', kanal);
		if (status && status !== 'semua') params.set('status', status);
		if (q) params.set('q', q);
		const qs = params.toString();
		return goto(qs ? resolve(`/(app)/medsos?${qs}`) : resolve('/(app)/medsos'));
	}

	function onSearchSubmit(event: SubmitEvent) {
		event.preventDefault();
		void applyQuery();
	}

	const postsByDay = $derived(
		Map.groupBy(
			data.posts.filter((p) => p.scheduledAt !== null),
			(post) => toJakartaDateKey(post.scheduledAt!)
		)
	);
	const unscheduledDrafts = $derived(data.posts.filter((p) => p.scheduledAt === null));
	const weekRangeLabel = $derived(
		`${formatShortDate(data.days[0].date)} – ${formatShortDate(data.days[6].date)}`
	);
	const channelText = (post: PageProps['data']['posts'][number]) =>
		post.channels.map((c) => c.displayName).join(', ') || 'Tanpa kanal';
</script>

<ModulePage
	title="Medsos & engagement"
	description="Jadwal posting dan kanal media sosial (simulasi jadwal internal; tanpa posting keluar)."
	emptyTitle="Belum ada kanal medsos"
	emptyDescription="Tambahkan kanal Facebook, Instagram, Threads, atau TikTok untuk mulai menyusun draf dan jadwal posting."
	icon={Megaphone}
	hasData={data.channels.length > 0 || hasActiveFilters}
>
	{#snippet actions()}
		<div class="flex flex-wrap gap-2">
			{@render addChannelSheet()}
			{#if data.channels.length > 0}
				{@render addPostSheet()}
			{/if}
		</div>
	{/snippet}
	{#snippet emptyAction()}
		{@render addChannelSheet()}
	{/snippet}

	<SavedNotice done={form?.done} />

	{#if attentionChannels.length > 0}
		<div
			class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
			role="status"
		>
			<div class="flex items-center gap-2 font-medium">
				<AlertTriangle class="size-4 shrink-0" />
				<span>
					{attentionChannels.length} kanal menunggu dipilih Page atau perlu disambung ulang
				</span>
			</div>
			<div class="flex flex-wrap gap-2">
				{#each attentionChannels as ch (ch.id)}
					{#if ch.status === 'pilih_halaman'}
						{@render selectPageSheet(ch, 'default')}
					{:else}
						{@render reconnectChannelSheet(ch)}
					{/if}
				{/each}
			</div>
		</div>
	{/if}

	<div class="grid gap-6 lg:grid-cols-[280px_1fr] lg:items-start">
		<aside class="flex flex-col gap-2">
			<h2 class="text-sm font-medium text-muted-foreground">
				Kanal terhubung ({data.channels.length})
			</h2>
			<div class="flex gap-2 overflow-x-auto pb-1 lg:hidden">
				{#each data.channels as ch (ch.id)}
					<div
						class="flex min-w-56 shrink-0 flex-col justify-between gap-2 rounded-xl border bg-card p-3"
					>
						<div class="flex flex-col gap-0.5">
							<span class="truncate text-sm font-medium">{ch.displayName}</span>
							<span class="truncate text-xs text-muted-foreground">
								{socialPlatformLabels[ch.platform]} · {ch.handle}
							</span>
							{#if ch.pageName}
								<span class="truncate text-xs text-muted-foreground">Page: {ch.pageName}</span>
							{/if}
						</div>
						<div class="flex items-center justify-between gap-2">
							<span
								class="rounded-full px-2 py-0.5 text-xs font-medium {socialChannelStatusClasses[
									ch.status
								]}"
							>
								{socialChannelStatusLabels[ch.status]}
							</span>
							{#if ch.status === 'pilih_halaman'}
								{@render selectPageSheet(ch, 'outline')}
							{:else}
								{@render channelStatusSheet(ch)}
							{/if}
						</div>
					</div>
				{/each}
			</div>

			<ul class="hidden flex-col gap-2 lg:flex">
				{#each data.channels as ch (ch.id)}
					<li class="flex flex-col gap-2 rounded-xl border bg-card p-3">
						<div class="flex items-start justify-between gap-2">
							<div class="min-w-0">
								<p class="truncate text-sm font-medium">{ch.displayName}</p>
								<p class="truncate text-xs text-muted-foreground">
									{socialPlatformLabels[ch.platform]} · {ch.handle}
								</p>
								{#if ch.pageName}
									<p class="truncate text-xs text-muted-foreground">Page: {ch.pageName}</p>
								{/if}
							</div>
							<span
								class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium {socialChannelStatusClasses[
									ch.status
								]}"
							>
								{socialChannelStatusLabels[ch.status]}
							</span>
						</div>
						<div class="flex flex-wrap gap-2">
							{#if ch.status === 'pilih_halaman'}
								{@render selectPageSheet(ch, 'outline')}
							{:else}
								{@render channelStatusSheet(ch)}
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		</aside>

		<div class="flex min-w-0 flex-col gap-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div class="flex gap-1" role="group" aria-label="Pilih tampilan jadwal">
					<Button
						type="button"
						class="h-11"
						variant={data.view === 'daftar' ? 'default' : 'outline'}
						aria-pressed={data.view === 'daftar'}
						onclick={() => void applyQuery({ tampilan: 'daftar' })}
					>
						<List class="size-4" />
						Daftar
					</Button>
					<Button
						type="button"
						class="h-11"
						variant={data.view === 'minggu' ? 'default' : 'outline'}
						aria-pressed={data.view === 'minggu'}
						onclick={() => void applyQuery({ tampilan: 'minggu' })}
					>
						<Calendar class="size-4" />
						Minggu
					</Button>
				</div>

				{#if data.view === 'minggu'}
					<div class="flex flex-wrap items-center gap-1">
						<Button
							type="button"
							variant="outline"
							size="sm"
							class="h-11 px-3"
							aria-label="Minggu sebelumnya"
							onclick={() => void applyQuery({ tampilan: 'minggu', minggu: data.prevWeek })}
						>
							<ChevronLeft class="size-4" />
						</Button>
						<span class="px-2 text-xs font-medium text-muted-foreground sm:text-sm">
							{weekRangeLabel}
						</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
							class="h-11 px-3"
							aria-label="Minggu berikutnya"
							onclick={() => void applyQuery({ tampilan: 'minggu', minggu: data.nextWeek })}
						>
							<ChevronRight class="size-4" />
						</Button>
						{#if data.weekStart !== data.currentWeekStart}
							<Button
								type="button"
								variant="outline"
								class="h-11"
								onclick={() =>
									void applyQuery({ tampilan: 'minggu', minggu: data.currentWeekStart })}
							>
								Hari ini
							</Button>
						{/if}
					</div>
				{/if}
			</div>

			<form
				method="GET"
				class="flex flex-col gap-2 md:flex-row"
				role="search"
				onsubmit={onSearchSubmit}
			>
				<div class="flex flex-1 gap-2">
					<Input
						name="q"
						type="search"
						maxlength={80}
						class="h-11 text-base md:text-sm"
						placeholder="Cari judul atau caption..."
						aria-label="Cari posting"
						bind:value={search}
					/>
					<Button type="submit" variant="outline" class="h-11 shrink-0">
						<Search class="size-4" />
						Cari
					</Button>
				</div>
				<div class="grid grid-cols-2 gap-2 md:flex">
					<Select
						id="filter-kanal-medsos"
						class="h-11 text-base md:w-44 md:text-sm"
						aria-label="Saring kanal"
						bind:value={channelFilter}
						onchange={() => void applyQuery({ kanal: channelFilter })}
					>
						<option value="">Semua kanal</option>
						{#each data.channels as ch (ch.id)}
							<option value={ch.id}>{ch.displayName}</option>
						{/each}
					</Select>
					<Select
						id="filter-status-medsos"
						class="h-11 text-base md:w-40 md:text-sm"
						aria-label="Saring status posting"
						bind:value={statusFilter}
						onchange={() => void applyQuery({ status: statusFilter })}
					>
						<option value="semua">Semua status</option>
						{#each socialPostStatuses as st (st)}
							<option value={st}>{socialPostStatusLabels[st]}</option>
						{/each}
					</Select>
				</div>
			</form>

			{#if data.posts.length === 0}
				<section
					class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-12 text-center"
				>
					<h3 class="text-base font-medium">
						{hasActiveFilters ? 'Tidak ada posting pada saringan ini' : 'Belum ada posting'}
					</h3>
					<p class="max-w-md text-sm text-muted-foreground">
						{hasActiveFilters
							? 'Coba ubah kata kunci atau filter kanal dan status.'
							: 'Buat draf posting pertama, tautkan poster Studio, lalu ajukan penjadwalan.'}
					</p>
					{#if !hasActiveFilters && data.channels.length > 0}
						{@render addPostSheet()}
					{/if}
				</section>
			{:else if data.view === 'daftar'}
				<div class="hidden overflow-x-auto rounded-xl border bg-card md:block">
					<table class="w-full text-left text-sm">
						<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
							<tr>
								<th class="px-4 py-3 font-medium">Jadwal</th>
								<th class="px-4 py-3 font-medium">Kanal</th>
								<th class="px-4 py-3 font-medium">Posting</th>
								<th class="px-4 py-3 font-medium">Status</th>
								<th class="px-4 py-3 font-medium">Dibuat / disetujui</th>
							</tr>
						</thead>
						<tbody class="divide-y">
							{#each data.posts as post (post.id)}
								<tr class="hover:bg-muted/40">
									<td class="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground">
										{post.scheduledAt ? formatDateTime(post.scheduledAt) : 'Belum dijadwalkan'}
									</td>
									<td class="px-4 py-3 text-xs">{channelText(post)}</td>
									<td class="px-4 py-3">
										<a
											href={resolve('/(app)/medsos/[id]', { id: post.id })}
											class="inline-flex min-h-11 flex-col justify-center font-medium underline-offset-4 hover:underline"
										>
											<span>{post.title}</span>
											{#if post.posterTitle}
												<span class="text-xs font-normal text-muted-foreground">
													Poster: {post.posterTitle}
												</span>
											{/if}
										</a>
									</td>
									<td class="px-4 py-3">
										<span
											class="inline-block rounded-full px-2 py-0.5 text-xs font-medium {socialPostStatusClasses[
												post.status
											]}"
										>
											{socialPostStatusLabels[post.status]}
										</span>
									</td>
									<td class="px-4 py-3 text-xs text-muted-foreground">
										{post.approvedAt
											? `Disetujui ${formatDateTime(post.approvedAt)}`
											: `Dibuat ${formatDateTime(post.createdAt)}`}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>

				<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
					{#each data.posts as post (post.id)}
						<li>
							<a
								href={resolve('/(app)/medsos/[id]', { id: post.id })}
								class="flex min-h-11 flex-col gap-1.5 px-4 py-3 hover:bg-muted/50"
							>
								<div class="flex items-center justify-between gap-2">
									<span class="min-w-0 truncate text-xs text-muted-foreground">
										{post.scheduledAt ? formatDateTime(post.scheduledAt) : 'Belum dijadwalkan'} · {channelText(
											post
										)}
									</span>
									<span
										class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium {socialPostStatusClasses[
											post.status
										]}"
									>
										{socialPostStatusLabels[post.status]}
									</span>
								</div>
								<span class="font-medium">{post.title}</span>
							</a>
						</li>
					{/each}
				</ul>
			{:else}
				<div class="hidden grid-cols-7 gap-2 md:grid">
					{#each data.days as day (day.date)}
						{@const items = postsByDay.get(day.date) ?? []}
						<div
							class="flex min-h-40 flex-col gap-2 rounded-xl border bg-card p-2 {day.date ===
							data.today
								? 'border-primary'
								: ''}"
						>
							<div class="flex items-center justify-between border-b pb-1 text-xs">
								<span class="font-medium text-muted-foreground">{day.weekdayShort}</span>
								<span class="font-semibold">{day.dayNumber}</span>
							</div>
							{#each items as post (post.id)}
								<a
									href={resolve('/(app)/medsos/[id]', { id: post.id })}
									class="flex min-h-11 flex-col gap-1 rounded-lg border p-2 text-xs hover:bg-muted/50"
								>
									<span class="line-clamp-2 font-medium">{post.title}</span>
									<span class="truncate text-muted-foreground">{channelText(post)}</span>
									<span
										class="w-fit rounded-full px-1.5 py-0.5 text-xs font-medium {socialPostStatusClasses[
											post.status
										]}"
									>
										{socialPostStatusLabels[post.status]}
									</span>
								</a>
							{/each}
						</div>
					{/each}
				</div>

				<div class="flex flex-col gap-3 md:hidden">
					{#each data.days as day (day.date)}
						{@const items = postsByDay.get(day.date) ?? []}
						<section
							class="rounded-xl border bg-card p-3 {day.date === data.today
								? 'border-primary'
								: ''}"
						>
							<h3 class="mb-2 text-xs font-medium text-muted-foreground">
								{formatShortDate(day.date)}
							</h3>
							{#if items.length === 0}
								<p class="text-xs text-muted-foreground">Tidak ada jadwal.</p>
							{:else}
								<ul class="flex flex-col gap-2">
									{#each items as post (post.id)}
										<li>
											<a
												href={resolve('/(app)/medsos/[id]', { id: post.id })}
												class="flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 py-2 hover:bg-muted/50"
											>
												<div class="min-w-0">
													<p class="truncate text-sm font-medium">{post.title}</p>
													<p class="truncate text-xs text-muted-foreground">
														{channelText(post)}
													</p>
												</div>
												<span
													class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium {socialPostStatusClasses[
														post.status
													]}"
												>
													{socialPostStatusLabels[post.status]}
												</span>
											</a>
										</li>
									{/each}
								</ul>
							{/if}
						</section>
					{/each}
				</div>

				{#if unscheduledDrafts.length > 0}
					<section class="flex flex-col gap-2 rounded-xl border bg-card p-4">
						<h3 class="text-xs font-medium text-muted-foreground">
							Draf tanpa tanggal tayang ({unscheduledDrafts.length})
						</h3>
						<ul class="flex flex-col divide-y">
							{#each unscheduledDrafts as post (post.id)}
								<li>
									<a
										href={resolve('/(app)/medsos/[id]', { id: post.id })}
										class="flex min-h-11 items-center justify-between gap-2 py-2 hover:underline"
									>
										<span class="truncate text-sm font-medium">{post.title}</span>
										<span
											class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium {socialPostStatusClasses[
												post.status
											]}"
										>
											{socialPostStatusLabels[post.status]}
										</span>
									</a>
								</li>
							{/each}
						</ul>
					</section>
				{/if}
			{/if}
		</div>
	</div>
</ModulePage>

{#snippet addChannelSheet()}
	<ActionSheet
		label="Tambah kanal"
		icon={Plus}
		variant="outline"
		title="Tambah kanal medsos"
		description="Daftarkan metadata kanal untuk jadwal internal. Tanpa login OAuth atau token di MVP."
		action="?/createChannel"
		submitLabel="Simpan kanal"
	>
		{#snippet fields()}
			<Field label="Platform" id="ch-platform">
				<Select id="ch-platform" name="platform" bind:value={newPlatform} required>
					{#each socialPlatforms as p (p)}
						<option value={p}>{socialPlatformLabels[p]}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Nama tampilan" id="ch-display">
				<Input
					id="ch-display"
					name="displayName"
					required
					maxlength={80}
					placeholder="Toko Batik Utama"
				/>
			</Field>
			<Field label="Handle atau username" id="ch-handle">
				<Input id="ch-handle" name="handle" required maxlength={120} placeholder="@tokobatik" />
			</Field>
			{#if requiresPageSelection(newPlatform)}
				<Field
					label="Nama Page (opsional)"
					id="ch-page"
					hint="Kosongkan untuk menandai kanal sebagai Pilih Page dan memilihnya di langkah berikutnya."
				>
					<Input id="ch-page" name="pageName" maxlength={120} placeholder="Toko Batik Official" />
				</Field>
			{/if}
			<Field label="Catatan (opsional)" id="ch-note">
				<Input id="ch-note" name="note" maxlength={300} placeholder="Jam aktif 19.00 WIB" />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet selectPageSheet(
	ch: PageProps['data']['channels'][number],
	variant: 'default' | 'outline'
)}
	<ActionSheet
		label={variant === 'default' ? `Pilih Page (${ch.displayName})` : 'Pilih Page'}
		{variant}
		size="sm"
		title={`Pilih Page untuk ${ch.displayName}`}
		description="Langkah kedua aktivasi kanal Facebook atau Instagram."
		action="?/selectPage"
		submitLabel="Simpan Page"
	>
		{#snippet fields()}
			<input type="hidden" name="channelId" value={ch.id} />
			<Field label="Nama Page bisnis" id={`page-${ch.id}`}>
				<Input
					id={`page-${ch.id}`}
					name="pageName"
					required
					maxlength={120}
					placeholder="Toko Batik Page"
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet reconnectChannelSheet(ch: PageProps['data']['channels'][number])}
	<ActionSheet
		label={`Sambung ulang (${ch.displayName})`}
		icon={RefreshCw}
		variant="outline"
		size="sm"
		title={`Sambung ulang ${ch.displayName}`}
		description="Tandai kanal kembali Aktif untuk jadwal posting internal."
		action="?/setChannelStatus"
		submitLabel="Aktifkan kembali"
	>
		{#snippet fields()}
			<input type="hidden" name="channelId" value={ch.id} />
			<input type="hidden" name="status" value="aktif" />
			<p class="text-sm text-muted-foreground">
				Di MVP status ini menandai kanal siap dipakai dalam simulasi jadwal internal tanpa OAuth
				nyata.
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet channelStatusSheet(ch: PageProps['data']['channels'][number])}
	<ActionSheet
		label="Ubah status"
		variant="ghost"
		size="sm"
		title={`Status ${ch.displayName}`}
		description="Ubah status ketersediaan kanal untuk penjadwalan internal."
		action="?/setChannelStatus"
		submitLabel="Simpan status"
	>
		{#snippet fields()}
			<input type="hidden" name="channelId" value={ch.id} />
			<Field label="Status kanal" id={`st-${ch.id}`}>
				<Select id={`st-${ch.id}`} name="status" value={ch.status} required>
					{#each socialChannelSettableStatuses as st (st)}
						<option value={st}>
							{socialChannelStatusLabels[st]}
						</option>
					{/each}
				</Select>
			</Field>
			<Field label="Catatan status (opsional)" id={`note-${ch.id}`}>
				<Input id={`note-${ch.id}`} name="note" value={ch.note ?? ''} maxlength={300} />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet addPostSheet()}
	<ActionSheet
		label="Buat posting"
		icon={Plus}
		title="Buat draf posting"
		description="Menyimpan draf internal. Penjadwalan tetap melalui konfirmasi eksplisit dan tidak mengirim keluar di MVP."
		action="?/createPost"
		submitLabel="Simpan draf"
		startOpen={data.prefillPosterId !== null}
	>
		{#snippet fields()}
			<Field label="Judul posting" id="post-title">
				<Input
					id="post-title"
					name="title"
					required
					maxlength={120}
					placeholder="Promo Akhir Pekan"
				/>
			</Field>
			<fieldset class="flex flex-col gap-2">
				<legend class="text-sm font-medium">Kanal target</legend>
				<div class="flex flex-col gap-1.5 rounded-lg border p-2">
					{#each data.channels as ch, idx (ch.id)}
						<label class="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm">
							<input
								type="checkbox"
								name="channelIds"
								value={ch.id}
								checked={ch.status === 'aktif' || idx === 0}
								class="size-4"
							/>
							<span class="min-w-0 flex-1 truncate">{ch.displayName}</span>
							<span class="text-xs text-muted-foreground">
								{socialChannelStatusLabels[ch.status]}
							</span>
						</label>
					{/each}
				</div>
			</fieldset>
			<Field label="Caption" id="post-caption">
				<Textarea
					id="post-caption"
					name="caption"
					required
					maxlength={2200}
					rows={4}
					placeholder="Tulis isi posting..."
				/>
			</Field>
			{#if data.posters.length > 0}
				<Field
					label="Poster Studio (opsional)"
					id="post-poster"
					hint="Untuk menjadwalkan posting, poster yang dilampirkan wajib berstatus Disetujui."
				>
					<Select id="post-poster" name="posterId">
						<option value="">Tanpa poster</option>
						{#each data.posters as p (p.id)}
							<option value={p.id} selected={p.id === data.prefillPosterId}>
								{p.title} ({posterStatusLabels[p.status] ?? p.status})
							</option>
						{/each}
					</Select>
				</Field>
			{/if}
			<Field
				label="Rencana jadwal tayang (opsional)"
				id="post-schedule"
				hint="Zona waktu WIB (Asia/Jakarta)."
			>
				<Input id="post-schedule" type="datetime-local" name="scheduledLocal" />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}
