<script lang="ts">
	import { page } from '$app/state';
	import { deserialize } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import PaperclipIcon from '@lucide/svelte/icons/paperclip';
	import History from '@lucide/svelte/icons/history';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Square from '@lucide/svelte/icons/square';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import AttachmentPicker from './AttachmentPicker.svelte';
	import ProposalParams from './ProposalParams.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { actorLabels, formatDateTime, statusLabels } from '#lib/format.js';
	import type { ChatData } from './chat.js';

	let {
		data,
		refresh,
		prefill = '',
		portalTo = null,
		onSelectThread
	}: {
		data: ChatData;
		refresh: () => Promise<void>;
		prefill?: string;
		portalTo?: HTMLElement | null;
		onSelectThread?: (id: string | null) => void;
	} = $props();
	let scroller = $state<HTMLElement>();
	let picker = $state<{ addFiles: (files: Iterable<File> | null) => void }>();
	let atBottom = $state(true);
	let dragging = $state(false);
	let sending = $state(false);
	let deciding = $state(false);
	let lastPrefill = '';
	let draft = $state('');
	$effect(() => {
		if (prefill !== lastPrefill) {
			lastPrefill = prefill;
			if (!draft.trim()) draft = prefill;
		}
	});
	let files = $state<File[]>([]);
	let formError = $state<string | null>(null);
	let decisionError = $state<string | null>(null);

	let fresh = $state(false);
	let listOpen = $state(false);
	let confirmOpen = $state(false);
	let hiding = $state(false);
	let stopping = $state(false);
	const runActive = $derived(data.run?.status === 'antre' || data.run?.status === 'berjalan');
	const blocked = $derived(data.agentPaused || data.circuitSeconds > 0);
	const cannotSend = $derived(blocked || runActive);

	const failureMessages: Record<string, string> = {
		waktu_habis: 'Agen terlalu lama menjawab dan dihentikan. Coba pesan yang lebih singkat.',
		penyedia_penuh:
			'Batas pemakaian layanan AI sedang penuh. Stok, PO, Persetujuan, dan Audit tetap berfungsi.',
		penyedia_habis:
			'Kuota layanan AI sedang habis. Stok, PO, Persetujuan, dan Audit tetap berfungsi.',
		penyedia_galat: 'Layanan AI sedang bermasalah. Coba lagi sebentar lagi.',
		dihentikan: 'Pekerjaan agen dihentikan.',
		agen_dijeda: 'Agen dijeda saat sedang bekerja.',
		jawaban_kosong: 'Agen tidak memberi jawaban. Coba kirim ulang.',
		worker_mati: 'Agen tidak aktif saat ini. Coba lagi sebentar lagi.',
		antre_kedaluwarsa: 'Agen tidak aktif saat ini. Coba lagi sebentar lagi.',
		hermes_gagal: 'Agen tidak dapat dihubungi saat ini. Coba lagi sebentar lagi.'
	};
	const progressText = $derived.by(() => {
		const tool = data.activeTool;
		if (!tool) return 'Agen sedang berpikir…';
		const done =
			tool === 'submit_proposal'
				? 'Usulan sudah diajukan'
				: tool.startsWith('studio_')
					? 'Desain sudah diproses'
					: 'Data sudah dibaca';
		return `${done}, menyusun jawaban…`;
	});
	const failureText = $derived(
		data.run && ['gagal', 'dihentikan'].includes(data.run.status)
			? (failureMessages[data.run.errorCode ?? ''] ?? 'Agen gagal menyelesaikan pesan ini.')
			: null
	);

	type Entry =
		| {
				kind: 'pesan';
				at: number;
				id: string;
				runId: string | null;
				role: string;
				content: string;
				files: string[];
		  }
		| { kind: 'usulan'; at: number; proposal: ChatData['proposals'][number] };

	const timeline = $derived(
		[
			...data.messages.map((item): Entry => ({
				kind: 'pesan',
				at: new Date(item.createdAt).getTime(),
				id: item.id,
				runId: item.runId,
				role: item.role,
				content: item.content,
				files:
					item.role === 'user'
						? data.attachments.filter((file) => file.runId === item.runId).map((file) => file.name)
						: []
			})),
			...data.proposals.map((proposal): Entry => ({
				kind: 'usulan',
				at: new Date(proposal.createdAt).getTime(),
				proposal
			}))
		].sort((a, b) => a.at - b.at)
	);

	$effect(() => {
		void [timeline.length, data.liveText, runActive, failureText];
		if (atBottom) scroller?.scrollTo({ top: scroller.scrollHeight });
	});

	function trackScroll() {
		if (!scroller) return;
		atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
	}

	function jumpToLatest() {
		atBottom = true;
		scroller?.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
	}

	function dropFiles(event: DragEvent) {
		event.preventDefault();
		dragging = false;
		if (!(sending || blocked)) picker?.addFiles(event.dataTransfer?.files ?? null);
	}

	function pasteFiles(event: ClipboardEvent) {
		const pasted = event.clipboardData?.files;
		if (!pasted || pasted.length === 0) return;
		event.preventDefault();
		picker?.addFiles(pasted);
	}

	let lastInvalidatedRunId: string | null = null;
	let initialRunChecked = false;
	$effect(() => {
		const id = data.run?.id ?? null;
		const status = data.run?.status;
		if (!initialRunChecked) {
			initialRunChecked = true;
			if (status === 'selesai') lastInvalidatedRunId = id;
			return;
		}
		if (id && status === 'selesai' && id !== lastInvalidatedRunId) {
			lastInvalidatedRunId = id;
			void invalidateAll();
		}
	});

	$effect(() => {
		if (!runActive) return;
		const timer = setInterval(() => void refresh(), 700);
		return () => clearInterval(timer);
	});

	async function postAction(path: string, body: FormData) {
		const response = await fetch(path, {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		return deserialize(await response.text());
	}

	async function send(event: SubmitEvent) {
		event.preventDefault();
		sending = true;
		formError = null;
		const body = new FormData();
		const startNewThread = fresh;
		body.set('prompt', draft);
		body.set('threadId', startNewThread ? '' : (data.threadId ?? ''));
		for (const file of files) body.append('files', file);
		try {
			const result = await postAction(`${resolve('/(app)/agen')}?/send`, body);
			if (result.type === 'success') {
				draft = '';
				files = [];
				if (startNewThread) onSelectThread?.(null);
				fresh = false;
			} else if (result.type === 'failure')
				formError = (result.data?.message as string | undefined) ?? 'Pesan gagal dikirim.';
			else formError = 'Pesan gagal dikirim.';
			await refresh();
		} catch {
			formError = 'Pesan gagal dikirim. Periksa koneksi lalu coba lagi.';
		} finally {
			sending = false;
		}
	}

	async function stop() {
		stopping = true;
		formError = null;
		try {
			const result = await postAction(`${resolve('/(app)/agen')}?/stop`, new FormData());
			if (result.type !== 'success') formError = 'Agen gagal dihentikan. Coba lagi.';
			await refresh();
		} catch {
			formError = 'Agen gagal dihentikan. Periksa koneksi lalu coba lagi.';
		} finally {
			stopping = false;
		}
	}

	async function hide(all: boolean) {
		hiding = true;
		formError = null;
		const body = new FormData();
		if (!all && data.threadId) body.set('threadId', data.threadId);
		try {
			const result = await postAction(`${resolve('/(app)/agen')}?/hide`, body);
			if (result.type === 'success') {
				confirmOpen = false;
				listOpen = false;
				fresh = false;
				onSelectThread?.(null);
			} else if (result.type === 'failure')
				formError = (result.data?.message as string | undefined) ?? 'Riwayat gagal dihapus.';
			else formError = 'Riwayat gagal dihapus.';
			await refresh();
		} catch {
			formError = 'Riwayat gagal dihapus. Periksa koneksi lalu coba lagi.';
		} finally {
			hiding = false;
		}
	}

	const examplePrompts = [
		{
			label: 'Tambah produk',
			prompt: 'Tambah produk Kemeja Flanel Merah L, SKU KFM-L, harga 145000, stok awal 12'
		},
		{
			label: 'Catat pesanan',
			prompt: 'Catat pesanan Shopee dari Budi, 2 pcs'
		},
		{
			label: 'Buat poster promo',
			prompt: 'Buat poster promo untuk produk '
		}
	];

	const studioPhotoNote =
		/\n\[Foto "[^"\n]*" (?:ada di galeri Studio: fileId=[0-9a-f-]+|tidak masuk galeri Studio karena [^\]\n]+)\]/g;

	function parseStudioContext(content: string): { studioContext: boolean; text: string } {
		const visible = content.replace(studioPhotoNote, '');
		const match = visible.match(/^\[Studio · posterId=[^\]]+\]\r?\n([\s\S]*)$/);
		if (!match) return { studioContext: false, text: visible };
		return { studioContext: true, text: match[1] };
	}

	function hasMissingProposalClaim(entry: Extract<Entry, { kind: 'pesan' }>): boolean {
		if (entry.role !== 'assistant' || !entry.runId) return false;
		if (data.run?.id === entry.runId && runActive) return false;
		if (!/\b(diajukan|menunggu persetujuan|usulan)\b/i.test(entry.content)) return false;
		return !data.proposals.some((proposal) => proposal.runId === entry.runId);
	}

	function riskBadgeLabel(riskClass: string): string {
		if (riskClass === 'R1') return 'Risiko rendah · otomatis';
		if (riskClass === 'R2') return 'Perlu persetujuan';
		return riskClass;
	}

	function startFresh() {
		fresh = true;
		confirmOpen = false;
		listOpen = false;
		formError = null;
		decisionError = null;
		files = [];
	}

	function sendOnEnter(event: KeyboardEvent) {
		if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
		event.preventDefault();
		if (sending || cannotSend || !draft.trim()) return;
		(event.currentTarget as HTMLTextAreaElement).form?.requestSubmit();
	}

	async function decide(proposal: ChatData['proposals'][number], decision: 'setuju' | 'tolak') {
		deciding = true;
		decisionError = null;
		const body = new FormData();
		body.set('proposalId', proposal.id);
		body.set('payloadHash', proposal.payloadHash);
		body.set('decision', decision);
		try {
			const result = await postAction(`${resolve('/(app)/persetujuan')}?/decide`, body);
			if (result.type === 'failure') {
				decisionError = (result.data?.message as string | undefined) ?? 'Keputusan gagal.';
				await refresh();
			} else if (result.type === 'success' && decision === 'setuju') {
				await Promise.all([refresh(), invalidateAll()]);
			} else {
				await refresh();
			}
		} catch {
			decisionError = 'Keputusan gagal. Periksa koneksi lalu coba lagi.';
		} finally {
			deciding = false;
		}
	}

	const isActionable = (proposal: ChatData['proposals'][number]) =>
		proposal.status === 'menunggu' && new Date(proposal.expiresAt).getTime() > Date.now();

	const actionableProposals = $derived(fresh ? [] : data.proposals.filter(isActionable));

	async function decideAll() {
		if (actionableProposals.length === 0) return;
		deciding = true;
		decisionError = null;
		try {
			for (const proposal of actionableProposals) {
				const body = new FormData();
				body.set('proposalId', proposal.id);
				body.set('payloadHash', proposal.payloadHash);
				body.set('decision', 'setuju');
				const result = await postAction(`${resolve('/(app)/persetujuan')}?/decide`, body);
				if (result.type === 'failure') {
					decisionError = (result.data?.message as string | undefined) ?? 'Keputusan gagal.';
					break;
				}
			}
			await Promise.all([refresh(), invalidateAll()]);
		} catch {
			decisionError = 'Keputusan gagal. Periksa koneksi lalu coba lagi.';
		} finally {
			deciding = false;
		}
	}
</script>

<div class="flex h-full min-h-0 flex-col gap-4">
	{#if data.agentPaused}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			Agen sedang dijeda. Lanjutkan agen di halaman Persetujuan untuk memakai chat.
		</p>
	{:else if data.circuitSeconds > 0}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			Batas pemakaian layanan AI sedang penuh. Stok, PO, Persetujuan, dan Audit tetap berfungsi.
			Coba lagi sekitar {data.circuitSeconds} detik lagi.
		</p>
	{/if}

	<div class="flex shrink-0 items-center justify-end gap-1">
		<Button
			type="button"
			variant="ghost"
			size="icon"
			class="size-9 rounded-full"
			aria-expanded={listOpen}
			disabled={data.threads.length === 0}
			onclick={() => (listOpen = !listOpen)}
		>
			<History class="size-4" />
			<span class="sr-only">Riwayat percakapan</span>
		</Button>
		<Button
			type="button"
			variant="ghost"
			size="icon"
			class="size-9 rounded-full"
			title="Percakapan baru"
			disabled={sending || fresh || (timeline.length === 0 && !failureText && !runActive)}
			onclick={startFresh}
		>
			<SquarePen class="size-4" />
			<span class="sr-only">Percakapan baru</span>
		</Button>
		<Button
			type="button"
			variant="ghost"
			size="icon"
			class="size-9 rounded-full"
			title={data.threads.length === 0 ? 'Belum ada riwayat percakapan' : 'Hapus riwayat'}
			aria-expanded={confirmOpen}
			disabled={data.threads.length === 0}
			onclick={() => {
				listOpen = false;
				confirmOpen = !confirmOpen;
			}}
		>
			<Trash2 class="size-4" />
			<span class="sr-only">Hapus riwayat</span>
		</Button>
	</div>

	{#if confirmOpen}
		<div
			class="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm"
			role="alertdialog"
			aria-label="Hapus riwayat chat"
		>
			<span class="mr-auto">
				{runActive ? 'Agen masih bekerja pada percakapan aktif.' : 'Hapus riwayat chat?'}
			</span>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={hiding || !data.threadId || fresh || runActive}
				onclick={() => hide(false)}
			>
				Percakapan ini
			</Button>
			<Button
				type="button"
				variant="destructive"
				size="sm"
				disabled={hiding}
				onclick={() => hide(true)}
			>
				Semua
			</Button>
			<Button type="button" variant="ghost" size="sm" onclick={() => (confirmOpen = false)}>
				Batal
			</Button>
		</div>
	{/if}

	<section
		bind:this={scroller}
		onscroll={trackScroll}
		ondragover={(event) => {
			event.preventDefault();
			dragging = true;
		}}
		ondragleave={() => (dragging = false)}
		ondrop={dropFiles}
		class="relative flex min-h-32 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border bg-card p-4 {dragging
			? 'border-primary ring-2 ring-ring'
			: ''}"
		aria-live="polite"
		aria-label="Percakapan dengan agen"
	>
		{#if (fresh || timeline.length === 0) && !runActive && !failureText}
			<div class="my-auto flex flex-col items-center gap-3 py-6 text-center">
				<p class="text-sm text-muted-foreground">
					Tanya stok, catat pesanan, atau minta agen menyiapkan usulan.
				</p>
				<div class="flex flex-wrap justify-center gap-2">
					{#each examplePrompts as ex (ex.label)}
						<button
							type="button"
							onclick={() => {
								draft = ex.prompt;
								document.getElementById('prompt')?.focus();
							}}
							class="rounded-full border bg-background px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
						>
							{ex.label}
						</button>
					{/each}
				</div>
			</div>
		{/if}

		{#each fresh ? [] : timeline as entry (entry.kind === 'pesan' ? entry.id : entry.proposal.id)}
			{#if entry.kind === 'pesan'}
				{@const parsed =
					entry.role === 'user'
						? parseStudioContext(entry.content)
						: { studioContext: false, text: entry.content }}
				<div class="flex flex-col {entry.role === 'user' ? 'items-end' : 'items-start'} gap-1">
					{#if parsed.studioContext}
						<span class="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
							Konteks: Editor Studio
						</span>
					{/if}
					<p
						class="max-w-[85%] rounded-2xl px-4 py-2 text-sm break-words whitespace-pre-wrap {entry.role ===
						'user'
							? 'bg-primary text-primary-foreground'
							: 'bg-muted'}"
					>
						{parsed.text}
						{#if entry.files.length > 0}
							<span class="mt-1 flex flex-wrap gap-1 text-xs opacity-80">
								{#each entry.files as name, position (position)}
									<span class="inline-flex items-center gap-1 rounded bg-black/10 px-1.5 py-0.5">
										<PaperclipIcon class="size-3" />{name}
									</span>
								{/each}
							</span>
						{/if}
					</p>
					{#if hasMissingProposalClaim(entry)}
						<p class="px-1 text-xs text-amber-600 dark:text-amber-400">
							Tidak ada usulan yang dibuat dari pesan ini.
						</p>
					{/if}
				</div>
			{:else}
				{@const proposal = entry.proposal}
				<article class="flex flex-col gap-3 rounded-xl border bg-background p-4">
					<div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						<span class="rounded-full bg-muted px-2 py-0.5 font-medium">
							{riskBadgeLabel(proposal.riskClass)}
						</span>
						<span>{actorLabels.agent} mengusulkan</span>
						<span>·</span>
						<span>{formatDateTime(proposal.createdAt, page.data.timezone)}</span>
					</div>
					<h2 class="text-sm font-medium">{proposal.summary}</h2>
					{#if proposal.impacts.length > 0}
						<ul class="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
							{#each proposal.impacts as impact (impact)}
								<li>{impact}</li>
							{/each}
						</ul>
					{/if}
					{#if isActionable(proposal)}
						<ProposalParams actionType={proposal.actionType} params={proposal.params} />
						<div class="flex flex-wrap gap-2">
							<Button disabled={deciding} onclick={() => decide(proposal, 'setuju')}>
								Setujui
							</Button>
							<Button
								variant="outline"
								disabled={deciding}
								onclick={() => decide(proposal, 'tolak')}
							>
								Tolak
							</Button>
						</div>
					{:else}
						<p class="text-xs text-muted-foreground">
							{statusLabels[proposal.status] ?? proposal.status}
							{#if proposal.error}· {proposal.error}{/if}
						</p>
					{/if}
				</article>
			{/if}
		{/each}

		{#if !fresh && runActive}
			<div class="flex justify-start" role="status" aria-live="polite">
				<div
					class="flex max-w-[85%] items-center gap-2.5 rounded-2xl border border-dashed bg-muted/60 px-4 py-2.5 text-sm text-muted-foreground"
				>
					<LoaderCircle class="size-4 shrink-0 animate-spin text-primary" />
					{#if data.liveText}
						<p class="break-words whitespace-pre-wrap text-foreground">{data.liveText}</p>
					{:else}
						<span class="animate-pulse">
							{data.run?.status === 'antre' ? 'Menunggu giliran…' : progressText}
						</span>
					{/if}
				</div>
			</div>
		{/if}

		{#if !fresh && failureText}
			<p
				class="rounded-lg border border-destructive/40 px-4 py-3 text-sm text-destructive"
				role="alert"
			>
				{failureText}
			</p>
		{/if}

		{#if decisionError}
			<p
				class="rounded-lg border border-destructive/40 px-4 py-3 text-sm text-destructive"
				role="alert"
			>
				{decisionError}
			</p>
		{/if}
	</section>

	{#if formError}
		<p
			class="rounded-lg border border-destructive/40 px-4 py-3 text-sm text-destructive"
			role="alert"
		>
			{formError}
		</p>
	{/if}

	{#if !atBottom}
		<Button type="button" variant="outline" size="sm" class="self-center" onclick={jumpToLatest}>
			<ArrowDown class="size-4" /> Ke pesan terbaru
		</Button>
	{/if}

	{#if actionableProposals.length >= 2}
		<div
			class="flex shrink-0 items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2 text-sm"
		>
			<span class="text-muted-foreground">
				{actionableProposals.length} usulan menunggu persetujuan
			</span>
			<Button type="button" size="sm" disabled={deciding} onclick={decideAll}>
				Setujui semua ({actionableProposals.length})
			</Button>
		</div>
	{/if}

	{#if listOpen}
		<ul class="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-xl border bg-card p-1">
			{#each data.threads as item (item.id)}
				<li>
					<button
						type="button"
						aria-current={!fresh && item.id === data.threadId ? 'true' : undefined}
						onclick={() => {
							fresh = false;
							listOpen = false;
							onSelectThread?.(item.id);
						}}
						class="flex w-full flex-col rounded-lg px-3 py-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none {!fresh &&
						item.id === data.threadId
							? 'bg-accent'
							: ''}"
					>
						<span class="truncate">{item.title || 'Percakapan'}</span>
						{#if item.automation}
							<span class="text-xs text-muted-foreground">
								Ringkasan dan usulan otomatis, semua menunggu persetujuanmu
							</span>
						{/if}
						<span class="text-xs text-muted-foreground">
							{formatDateTime(item.createdAt, page.data.timezone)}
						</span>
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if runActive}
		<p class="shrink-0 px-3 text-xs text-muted-foreground" role="status">
			Agen masih bekerja. Pesanmu bisa dikirim setelah selesai, atau tekan Hentikan.
		</p>
	{/if}

	<form
		onsubmit={send}
		class="flex shrink-0 flex-wrap items-end gap-1 rounded-3xl border bg-background p-2 focus-within:ring-2 focus-within:ring-ring"
	>
		<AttachmentPicker
			bind:this={picker}
			bind:files
			{portalTo}
			disabled={sending || blocked}
			onReject={(message: string) => {
				formError = message;
			}}
		/>
		<label class="sr-only" for="prompt">Pesan untuk agen</label>
		<textarea
			id="prompt"
			bind:value={draft}
			oninput={() => (formError = null)}
			onkeydown={sendOnEnter}
			onpaste={pasteFiles}
			rows="1"
			maxlength="2000"
			required
			placeholder="Tanya stok, catat pesanan, atau minta poster…"
			class="field-sizing-content max-h-48 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-sm focus-visible:outline-none"
		></textarea>
		{#if runActive}
			<Button
				type="button"
				size="icon"
				variant="outline"
				class="size-10 shrink-0 rounded-full"
				disabled={stopping}
				onclick={stop}
			>
				<Square class="size-4 fill-current" />
				<span class="sr-only">Hentikan agen</span>
			</Button>
		{:else}
			<Button
				type="submit"
				size="icon"
				class="size-10 shrink-0 rounded-full"
				disabled={sending || cannotSend || !draft.trim()}
			>
				<ArrowUp class="size-5" />
				<span class="sr-only">Kirim</span>
			</Button>
		{/if}
	</form>
</div>
