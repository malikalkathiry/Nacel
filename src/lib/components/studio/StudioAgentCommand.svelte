<script lang="ts">
	import { deserialize } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Send from '@lucide/svelte/icons/send';
	import AttachmentPicker from '#lib/components/agent/AttachmentPicker.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { buildStudioAgentPrompt, STUDIO_AGENT_PROMPT_MAX } from '#lib/studio/agent-prompt.js';
	import type { StudioLayer } from '#lib/studio/scene.js';

	let {
		posterId,
		title,
		version,
		width,
		height,
		layerCount,
		selectedLayer
	}: {
		posterId: string;
		title: string;
		version: number;
		width: number;
		height: number;
		layerCount: number;
		selectedLayer: StudioLayer | null;
	} = $props();

	let instruction = $state('');
	let files = $state<File[]>([]);
	let field = $state<HTMLTextAreaElement | null>(null);
	let sending = $state(false);
	let statusMsg = $state('');
	let errMsg = $state('');
	let polling = $state(false);

	const suggestions = [
		'Buat judul lebih tegas dan kontras',
		'Gunakan palet warna hangat yang rapi',
		'Tambahkan badge PROMO di sudut atas'
	];

	const layerBadge = $derived(
		selectedLayer
			? selectedLayer.type === 'text'
				? `Teks: ${selectedLayer.text.slice(0, 20) || 'terpilih'}`
				: selectedLayer.type === 'shape'
					? `Bentuk: ${selectedLayer.shape}`
					: 'Gambar terpilih'
			: 'Semua layer'
	);

	$effect(() => {
		field?.focus();
	});

	$effect(() => {
		if (!polling) return;
		let ticks = 0;
		const timer = setInterval(() => {
			ticks += 1;
			void invalidate('studio:detail');
			if (ticks >= 12) polling = false;
		}, 2000);
		return () => clearInterval(timer);
	});

	async function sendToAgent(e?: Event) {
		e?.preventDefault();
		const prompt = buildStudioAgentPrompt({
			posterId,
			title,
			version,
			width,
			height,
			layerCount,
			selectedLayer,
			instruction,
			maxLength: STUDIO_AGENT_PROMPT_MAX
		});
		if (!prompt || sending) return;
		sending = true;
		errMsg = '';
		statusMsg = '';
		try {
			const fd = new FormData();
			fd.set('prompt', prompt);
			for (const file of files) fd.append('files', file);
			const res = await fetch(`${resolve('/(app)/agen')}?/send`, { method: 'POST', body: fd });
			const result = deserialize(await res.text());
			if (result.type === 'failure') {
				const data = result.data as { message?: string } | undefined;
				errMsg = data?.message ?? 'Gagal mengirim perintah ke agen.';
				return;
			}
			if (result.type === 'error') {
				errMsg = 'Terjadi kesalahan saat menghubungi agen.';
				return;
			}
			instruction = '';
			files = [];
			statusMsg = 'Perintah dikirim ke agen. Perubahan draf akan menyegarkan kanvas otomatis.';
			polling = true;
		} finally {
			sending = false;
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			void sendToAgent();
		}
	}
</script>

<form
	onsubmit={(e: Event) => void sendToAgent(e)}
	class="flex flex-col gap-2 rounded-xl border bg-card p-3"
>
	<div class="flex flex-wrap items-center justify-between gap-2 text-xs">
		<span class="font-medium text-foreground">Minta agen ubah desain</span>
		<span class="rounded-full border bg-muted px-2 py-0.5 text-xs text-muted-foreground">
			{title || 'Poster'} · v{version} · {layerBadge}
		</span>
	</div>

	<div class="flex flex-wrap gap-1.5">
		{#each suggestions as item (item)}
			<button
				type="button"
				class="min-h-8 rounded-full border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:border-primary hover:text-foreground"
				onclick={() => {
					instruction = item;
				}}
			>
				{item}
			</button>
		{/each}
	</div>

	<Textarea
		bind:ref={field}
		rows={2}
		maxlength={1600}
		bind:value={instruction}
		onkeydown={handleKeydown}
		aria-label="Minta agen ubah desain"
		placeholder={files.length > 0
			? 'Mis. pasang foto ini di tengah poster'
			: 'Tulis perubahan yang kamu mau…'}
		class="min-h-11 resize-none text-sm"
	/>

	<div class="flex flex-wrap items-center gap-2">
		<AttachmentPicker
			bind:files
			imagesOnly
			disabled={sending}
			onReject={(message: string) => {
				errMsg = message;
			}}
		/>
		<span class="text-xs text-muted-foreground">Foto referensi (opsional)</span>
		<Button
			type="submit"
			class="ml-auto h-11 shrink-0 gap-1.5"
			disabled={sending || !instruction.trim()}
		>
			<Send class="size-4" />
			<span>{sending ? 'Mengirim…' : 'Kirim'}</span>
		</Button>
	</div>

	{#if statusMsg}
		<p class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" role="status">
			<span>{statusMsg}</span>
			<a class="underline underline-offset-4 hover:text-foreground" href={resolve('/(app)/agen')}>
				Buka chat agen
			</a>
			<a
				class="underline underline-offset-4 hover:text-foreground"
				href={resolve('/(app)/persetujuan')}
			>
				Persetujuan
			</a>
		</p>
	{/if}
	{#if errMsg}
		<p class="text-xs text-destructive" role="alert">{errMsg}</p>
	{/if}
</form>
