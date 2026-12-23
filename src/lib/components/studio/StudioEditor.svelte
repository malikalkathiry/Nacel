<script lang="ts">
	import { untrack } from 'svelte';
	import { deserialize } from '$app/forms';
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { DropdownMenu } from 'bits-ui';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import CalendarClock from '@lucide/svelte/icons/calendar-clock';
	import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical';
	import Download from '@lucide/svelte/icons/download';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import Redo2 from '@lucide/svelte/icons/redo-2';
	import Shapes from '@lucide/svelte/icons/shapes';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Type from '@lucide/svelte/icons/type';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import Upload from '@lucide/svelte/icons/upload';
	import ZoomIn from '@lucide/svelte/icons/zoom-in';
	import ZoomOut from '@lucide/svelte/icons/zoom-out';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { posterErrorLabels, posterStatusClasses, posterStatusLabels } from '#lib/format.js';
	import {
		createStarterScene,
		hasTypedPrice,
		layerPlainText,
		STARTER_CAPTION_TEXT,
		STUDIO_FONT_NAMES,
		STUDIO_LIMITS,
		STUDIO_PALETTES,
		STUDIO_SHAPE_TYPES,
		type StudioFontName,
		type StudioLayer,
		type StudioScene,
		type StudioShapeType
	} from '#lib/studio/scene.js';
	import { STUDIO_FONT_CATEGORIES } from '#lib/studio/agent-prompt.js';
	import {
		createHistoryState,
		markOwnSave,
		markOwnVersionBump,
		markTitleDirty,
		pushHistoryScene,
		replaceTopHistoryScene,
		stepRedo,
		stepUndo,
		syncServerPoster,
		type StudioHistoryState
	} from '#lib/studio/history.js';
	import StudioAgentCommand from './StudioAgentCommand.svelte';
	import PosterDeleteDialog from './PosterDeleteDialog.svelte';
	import StudioCanvas from './StudioCanvas.svelte';
	import StudioInspector from './StudioInspector.svelte';
	import StudioShapeGlyph from './StudioShapeGlyph.svelte';

	type PosterRecord = {
		id: string;
		title: string;
		status: string;
		renderFileId: string | null;
		revisionOf: string | null;
		errorCode: string | null;
		version: number;
		updatedAt: Date;
		scene: StudioScene;
	};

	type UploadItem = {
		id: string;
		name: string | null;
		mime: string;
		sizeBytes: number;
	};

	let {
		poster,
		products,
		uploads
	}: {
		poster: PosterRecord;
		products: { id: string; name: string; sellPriceIdr: number | null }[];
		uploads: UploadItem[];
	} = $props();

	const shapeButtons: { shape: StudioShapeType; label: string }[] = [
		{ shape: 'rect', label: 'Kotak' },
		{ shape: 'ellipse', label: 'Lingkaran' },
		{ shape: 'badge_promo', label: 'Badge' },
		{ shape: 'price_box', label: 'Kotak harga' },
		{ shape: 'arrow_right', label: 'Panah kanan' },
		{ shape: 'star', label: 'Bintang' },
		{ shape: 'polygon', label: 'Segi banyak' },
		{ shape: 'line', label: 'Garis' }
	];

	let leftTab = $state<'elemen' | 'template' | 'foto'>('elemen');
	let scene = $state<StudioScene>(untrack(() => $state.snapshot(poster.scene)));
	let title = $state(untrack(() => poster.title));
	let histState = $state.raw<StudioHistoryState>(
		untrack(() => createHistoryState(poster.id, poster.version, $state.snapshot(poster.scene)))
	);
	let selectedId = $state<string | null>(untrack(() => poster.scene.layers.at(-1)?.id ?? null));
	let saving = $state(false);
	let rendering = $state(false);
	let uploading = $state(false);
	let deleteOpen = $state(false);
	let feedback = $state('');
	let errorMsg = $state('');
	let zoom = $state(0.45);
	let advanced = $state(false);
	let aiOpen = $state(false);
	let autoEditId = $state<string | null>(null);
	let serverAhead = $state(false);
	let clockNow = $state(Date.now());
	let typingKey: string | null = null;
	let typingFallback = '';
	let canvasBox = $state<HTMLDivElement>();
	let exportCanvasPng: (() => string | null) | null = null;

	const dirty = $derived(histState.dirty);
	const selectedLayer = $derived(scene.layers.find((l) => l.id === selectedId) ?? null);
	const isBusyRender = $derived(poster.status === 'antre' || poster.status === 'merender');
	const queuedSeconds = $derived(
		poster.status === 'antre'
			? Math.max(0, Math.floor((clockNow - poster.updatedAt.getTime()) / 1000))
			: 0
	);
	const queuedClock = $derived(
		`${Math.floor(queuedSeconds / 60)}:${String(queuedSeconds % 60).padStart(2, '0')}`
	);
	const typedPriceCount = $derived(scene.layers.filter(hasTypedPrice).length);
	const hasStarterCaption = $derived(
		scene.layers.some((layer) => layerPlainText(layer).trim() === STARTER_CAPTION_TEXT)
	);
	const canUndo = $derived(histState.index > 0);
	const canRedo = $derived(histState.index < histState.entries.length - 1);
	const isCurrentRender = $derived(poster.status === 'siap' || poster.status === 'disetujui');
	const showRender = $derived(
		!!poster.renderFileId && !dirty && (advanced ? poster.status === 'disetujui' : isCurrentRender)
	);

	$effect(() => {
		const snapScene = $state.snapshot(poster.scene);
		const posterId = poster.id;
		const posterVersion = poster.version;
		const posterTitle = poster.title;
		const outcome = untrack(() => syncServerPoster(histState, posterId, posterVersion, snapScene));
		if (outcome.kind === 'unchanged') return;
		histState = outcome.state;
		serverAhead = outcome.kind === 'external_while_editing';
		if (outcome.scene) {
			scene = outcome.scene;
			title = posterTitle;
			selectedId = outcome.scene.layers.at(-1)?.id ?? null;
			if (outcome.kind === 'external_change') {
				feedback = 'Desain dimuat ulang karena diubah di tab lain atau oleh agen.';
				errorMsg = '';
			}
		}
	});

	$effect(() => {
		if (isBusyRender) return;
		const timer = setInterval(() => {
			if (!document.hidden) void invalidate('studio:detail');
		}, 30_000);
		return () => clearInterval(timer);
	});

	$effect(() => {
		if (poster.status !== 'antre') return;
		clockNow = Date.now();
		const timer = setInterval(() => (clockNow = Date.now()), 1000);
		return () => clearInterval(timer);
	});

	$effect(() => {
		if (!isBusyRender) return;
		const timer = setInterval(() => void invalidate('studio:detail'), 2000);
		return () => clearInterval(timer);
	});

	$effect(() => {
		const el = canvasBox;
		if (!el) return;
		const fitHeight = !advanced;
		const updateFit = () => {
			const byWidth = Math.max(240, el.clientWidth - 32) / scene.width;
			const byHeight = fitHeight ? (window.innerHeight * 0.7) / scene.height : Infinity;
			zoom = Math.min(0.85, Math.max(0.2, Number(Math.min(byWidth, byHeight).toFixed(2))));
		};
		updateFit();
		const obs = new ResizeObserver(updateFit);
		obs.observe(el);
		return () => obs.disconnect();
	});

	function commitScene(next: StudioScene) {
		typingKey = null;
		const res = pushHistoryScene($state.snapshot(histState), $state.snapshot(next));
		histState = res.state;
		scene = res.scene;
		errorMsg = '';
	}

	function commitLiveText(id: string, field: 'text' | 'label', value: string) {
		const snapScene = $state.snapshot(scene);
		const idx = snapScene.layers.findIndex((entry) => entry.id === id);
		if (idx === -1) return;
		const target = snapScene.layers[idx];
		const key = `${id}:${field}`;
		const nextLayers = [...snapScene.layers];
		if (field === 'text' && target.type === 'text') {
			if (typingKey !== key) typingFallback = target.text;
			nextLayers[idx] = { ...target, text: value };
		} else if (field === 'label' && target.type === 'shape') {
			if (typingKey !== key) typingFallback = target.label ?? '';
			nextLayers[idx] = { ...target, label: value };
		} else {
			return;
		}
		const nextScene: StudioScene = { ...snapScene, layers: nextLayers };
		const currentHist = $state.snapshot(histState);
		const res =
			typingKey === key
				? replaceTopHistoryScene(currentHist, nextScene)
				: pushHistoryScene(currentHist, nextScene);
		typingKey = key;
		histState = res.state;
		scene = res.scene;
		errorMsg = '';
	}

	function finishLiveText(id: string, field: 'text' | 'label') {
		const key = `${id}:${field}`;
		const fallback = typingFallback;
		if (typingKey === key) typingKey = null;
		const snapScene = $state.snapshot(scene);
		const idx = snapScene.layers.findIndex((entry) => entry.id === id);
		if (idx === -1) return;
		const target = snapScene.layers[idx];
		const nextLayers = [...snapScene.layers];
		if (field === 'text' && target.type === 'text') {
			if (target.text.trim()) return;
			const restored = fallback.trim() ? fallback : 'Teks baru';
			nextLayers[idx] = { ...target, text: restored };
			feedback = 'Teks kosong dikembalikan ke isi sebelumnya.';
		} else if (field === 'label' && target.type === 'shape') {
			const clean = (target.label ?? '').trim();
			if (clean === (target.label ?? '') && (clean.length > 0 || target.label === undefined)) {
				return;
			}
			const updated = { ...target };
			if (clean) updated.label = clean;
			else delete updated.label;
			nextLayers[idx] = updated;
		} else {
			return;
		}
		const nextScene: StudioScene = { ...snapScene, layers: nextLayers };
		const res = replaceTopHistoryScene($state.snapshot(histState), nextScene);
		histState = res.state;
		scene = res.scene;
	}

	function cancelLiveText(id: string, field: 'text' | 'label', originalValue: string) {
		const key = `${id}:${field}`;
		if (typingKey === key) {
			typingKey = null;
			undo();
			return;
		}
		const snapScene = $state.snapshot(scene);
		const idx = snapScene.layers.findIndex((entry) => entry.id === id);
		if (idx === -1) return;
		const target = snapScene.layers[idx];
		const nextLayers = [...snapScene.layers];
		if (field === 'text' && target.type === 'text') {
			nextLayers[idx] = { ...target, text: originalValue };
		} else if (field === 'label' && target.type === 'shape') {
			const updated = { ...target };
			if (originalValue) updated.label = originalValue;
			else delete updated.label;
			nextLayers[idx] = updated;
		}
		scene = { ...snapScene, layers: nextLayers };
	}

	async function persistScene(targetScene: StudioScene) {
		saving = true;
		errorMsg = '';
		feedback = '';
		try {
			const sentVersion = poster.version;
			const sentEditSeq = $state.snapshot(histState).editSeq;
			const fd = new FormData();
			fd.set('idempotencyKey', crypto.randomUUID());
			fd.set('expectedVersion', String(sentVersion));
			fd.set('title', title.trim() || poster.title);
			fd.set('scene', JSON.stringify($state.snapshot(targetScene)));
			const res = await fetch('?/simpanScene', { method: 'POST', body: fd });
			const result = deserialize(await res.text());
			if (result.type === 'failure') {
				const data = result.data as { message?: string; conflict?: boolean } | undefined;
				if (data?.conflict) {
					serverAhead = true;
					await invalidate('studio:detail');
					return false;
				}
				errorMsg = data?.message ?? 'Gagal menyimpan desain.';
				return false;
			}
			if (result.type === 'error') {
				errorMsg = 'Terjadi kesalahan saat menyimpan desain.';
				return false;
			}
			if (result.type === 'success') {
				const data = result.data as { revisionId?: string | null; version?: number } | undefined;
				if (data?.revisionId) {
					histState = markOwnSave(
						$state.snapshot(histState),
						data.version ?? sentVersion + 1,
						sentEditSeq
					);
					await goto(resolve('/(app)/studio/[id]', { id: data.revisionId }));
					return true;
				}
				histState = markOwnSave(
					$state.snapshot(histState),
					data?.version ?? sentVersion + 1,
					sentEditSeq
				);
				feedback = 'Draf tersimpan.';
				await invalidate('studio:detail');
				return true;
			}
			return false;
		} finally {
			saving = false;
		}
	}

	async function loadLatestVersion() {
		await invalidate('studio:detail');
		const latest = $state.snapshot(poster.scene);
		histState = createHistoryState(poster.id, poster.version, latest);
		scene = structuredClone(latest);
		title = poster.title;
		selectedId = latest.layers.at(-1)?.id ?? null;
		serverAhead = false;
		errorMsg = '';
		feedback = 'Versi terbaru dimuat. Editanmu yang belum tersimpan dibuang.';
	}

	async function saveAsCopy() {
		saving = true;
		errorMsg = '';
		try {
			const fd = new FormData();
			fd.set('idempotencyKey', crypto.randomUUID());
			fd.set('title', `${title.trim() || poster.title} (salinan)`);
			fd.set('scene', JSON.stringify($state.snapshot(scene)));
			const res = await fetch('?/simpanSalinan', { method: 'POST', body: fd });
			const result = deserialize(await res.text());
			if (result.type === 'success') {
				const data = result.data as { posterId?: string } | undefined;
				if (data?.posterId) {
					serverAhead = false;
					histState = { ...$state.snapshot(histState), dirty: false };
					await goto(resolve('/(app)/studio/[id]', { id: data.posterId }));
					return;
				}
			}
			const data = result.type === 'failure' ? (result.data as { message?: string }) : undefined;
			errorMsg = data?.message ?? 'Gagal menyimpan salinan desain.';
		} finally {
			saving = false;
		}
	}

	async function cancelRender() {
		const ok = await persistScene(scene);
		if (ok) feedback = 'Render dibatalkan. Desain kembali jadi draf.';
	}

	function undo() {
		typingKey = null;
		const res = stepUndo($state.snapshot(histState));
		if (!res) return;
		histState = res.state;
		scene = res.scene;
		if (selectedId && !res.scene.layers.some((l) => l.id === selectedId)) {
			selectedId = res.scene.layers.at(-1)?.id ?? null;
		}
		errorMsg = '';
	}

	function redo() {
		typingKey = null;
		const res = stepRedo($state.snapshot(histState));
		if (!res) return;
		histState = res.state;
		scene = res.scene;
		if (selectedId && !res.scene.layers.some((l) => l.id === selectedId)) {
			selectedId = res.scene.layers.at(-1)?.id ?? null;
		}
		errorMsg = '';
	}

	async function triggerRender() {
		if (dirty) {
			const ok = await persistScene(scene);
			if (!ok || dirty) return;
		}
		rendering = true;
		errorMsg = '';
		feedback = '';
		try {
			const sentVersion = poster.version;
			const fd = new FormData();
			fd.set('idempotencyKey', crypto.randomUUID());
			fd.set('expectedVersion', String(sentVersion));
			const res = await fetch('?/renderScene', { method: 'POST', body: fd });
			const result = deserialize(await res.text());
			if (result.type === 'failure') {
				const data = result.data as { message?: string } | undefined;
				errorMsg = data?.message ?? 'Gagal memulai render PNG.';
				return;
			}
			if (result.type === 'success') {
				histState = markOwnVersionBump($state.snapshot(histState), sentVersion + 1);
				feedback = 'Render PNG masuk antrean.';
				await invalidate('studio:detail');
			}
		} finally {
			rendering = false;
		}
	}

	async function handleUpload(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		uploading = true;
		errorMsg = '';
		try {
			const fd = new FormData();
			fd.set('foto', file);
			const res = await fetch('?/unggahFoto', { method: 'POST', body: fd });
			const result = deserialize(await res.text());
			if (result.type === 'failure') {
				const data = result.data as { message?: string } | undefined;
				errorMsg = data?.message ?? 'Gagal mengunggah foto.';
				return;
			}
			if (result.type === 'success') {
				const data = result.data as { uploadedId?: string } | undefined;
				await invalidate('studio:detail');
				if (data?.uploadedId) addImageLayer(data.uploadedId);
			}
		} finally {
			uploading = false;
			input.value = '';
		}
	}

	function addTextLayer(fontFamily: StudioFontName = 'Plus Jakarta Sans') {
		if (scene.layers.length >= STUDIO_LIMITS.maxLayers) {
			errorMsg = `Maksimal ${STUDIO_LIMITS.maxLayers} layer per desain.`;
			return;
		}
		const layer: StudioLayer = {
			id: crypto.randomUUID(),
			type: 'text',
			x: Math.round(scene.width * 0.1),
			y: Math.round(scene.height * 0.4),
			width: Math.round(scene.width * 0.8),
			height: 140,
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			text: 'Teks baru',
			fontFamily,
			fontSize: 64,
			fontWeight: 700,
			fill: '#1B1B1B',
			align: 'left',
			lineHeight: 1.2,
			letterSpacing: 0
		};
		selectedId = layer.id;
		autoEditId = layer.id;
		commitScene({ ...scene, layers: [...scene.layers, layer] });
	}

	function applyOrAddFont(font: StudioFontName) {
		if (selectedLayer?.type === 'text') {
			updateLayer(selectedLayer.id, { fontFamily: font });
			return;
		}
		addTextLayer(font);
	}

	function applyColorSwatch(color: string) {
		if (selectedLayer && (selectedLayer.type === 'text' || selectedLayer.type === 'shape')) {
			updateLayer(selectedLayer.id, { fill: color });
			return;
		}
		commitScene({ ...scene, background: { color } });
	}

	function addShapeLayer(shape: StudioShapeType) {
		if (scene.layers.length >= STUDIO_LIMITS.maxLayers) {
			errorMsg = `Maksimal ${STUDIO_LIMITS.maxLayers} layer per desain.`;
			return;
		}
		const isPill = shape.startsWith('badge_') || shape === 'price_box';
		const layer: StudioLayer = {
			id: crypto.randomUUID(),
			type: 'shape',
			shape,
			x: Math.round(scene.width * 0.25),
			y: Math.round(scene.height * 0.25),
			width: isPill ? 280 : 240,
			height: isPill ? 84 : shape === 'line' ? 24 : 240,
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			fill: '#B3261E',
			stroke: null,
			strokeWidth: 0,
			cornerRadius: isPill ? 24 : 0
		};
		selectedId = layer.id;
		commitScene({ ...scene, layers: [...scene.layers, layer] });
	}

	function addImageLayer(fileId: string) {
		if (scene.layers.length >= STUDIO_LIMITS.maxLayers) {
			errorMsg = `Maksimal ${STUDIO_LIMITS.maxLayers} layer per desain.`;
			return;
		}
		const size = Math.round(Math.min(scene.width, scene.height) * 0.55);
		const layer: StudioLayer = {
			id: crypto.randomUUID(),
			type: 'image',
			x: Math.round((scene.width - size) / 2),
			y: Math.round((scene.height - size) / 2),
			width: size,
			height: size,
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			fileId,
			fit: 'cover',
			cornerRadius: 16
		};
		selectedId = layer.id;
		commitScene({ ...scene, layers: [...scene.layers, layer] });
	}

	function updateLayer(id: string, patch: Partial<StudioLayer>) {
		const idx = scene.layers.findIndex((entry) => entry.id === id);
		if (idx === -1) return;
		const nextLayers = [...scene.layers];
		nextLayers[idx] = { ...nextLayers[idx], ...patch } as StudioLayer;
		commitScene({ ...scene, layers: nextLayers });
	}

	function moveLayer(id: string, delta: -1 | 1) {
		const idx = scene.layers.findIndex((entry) => entry.id === id);
		const nextIdx = idx + delta;
		if (idx === -1 || nextIdx < 0 || nextIdx >= scene.layers.length) return;
		const nextLayers = [...scene.layers];
		const [item] = nextLayers.splice(idx, 1);
		nextLayers.splice(nextIdx, 0, item);
		commitScene({ ...scene, layers: nextLayers });
	}

	function duplicateLayer(id: string) {
		if (scene.layers.length >= STUDIO_LIMITS.maxLayers) return;
		const src = scene.layers.find((entry) => entry.id === id);
		if (!src) return;
		const copy = {
			...$state.snapshot(src),
			id: crypto.randomUUID(),
			x: Math.min(STUDIO_LIMITS.maxCoord, src.x + 24),
			y: Math.min(STUDIO_LIMITS.maxCoord, src.y + 24)
		};
		selectedId = copy.id;
		commitScene({ ...scene, layers: [...scene.layers, copy] });
	}

	function deleteLayer(id: string) {
		const nextLayers = scene.layers.filter((entry) => entry.id !== id);
		if (selectedId === id) selectedId = nextLayers.at(-1)?.id ?? null;
		commitScene({ ...scene, layers: nextLayers });
	}

	function applyStarter(key: 'canvas-v1' | 'promo-feed' | 'promo-story') {
		const next = createStarterScene(key, {
			width: scene.width,
			height: key === 'promo-story' ? 1920 : scene.height,
			backgroundColor: scene.background.color,
			title
		});
		selectedId = next.layers.at(-1)?.id ?? null;
		commitScene(next);
	}

	function setCanvasSize(width: number, height: number) {
		if (
			width < STUDIO_LIMITS.minWidth ||
			width > STUDIO_LIMITS.maxWidth ||
			height < STUDIO_LIMITS.minHeight ||
			height > STUDIO_LIMITS.maxHeight ||
			width * height > STUDIO_LIMITS.maxTotalPixels
		) {
			errorMsg = `Ukuran kanvas harus ${STUDIO_LIMITS.minWidth}–${STUDIO_LIMITS.maxWidth} px dan total <= ${STUDIO_LIMITS.maxTotalPixels} piksel.`;
			return;
		}
		commitScene({ ...scene, width, height });
	}

	function downloadClientPng() {
		const url = exportCanvasPng?.();
		if (!url) return;
		const a = document.createElement('a');
		a.href = url;
		a.download = `${title.trim() || poster.title}.png`;
		a.click();
	}

	function handleKeydown(e: KeyboardEvent) {
		const active = document.activeElement;
		if (
			active instanceof HTMLInputElement ||
			active instanceof HTMLTextAreaElement ||
			active instanceof HTMLSelectElement ||
			active?.getAttribute('contenteditable') === 'true'
		) {
			return;
		}
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
			e.preventDefault();
			if (e.shiftKey) redo();
			else undo();
			return;
		}
		if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
			e.preventDefault();
			deleteLayer(selectedId);
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="mx-auto flex w-full max-w-7xl flex-col gap-3 p-3 md:p-6">
	<header class="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-3">
		<div class="flex min-w-0 basis-full flex-wrap items-center gap-2 sm:flex-1 sm:basis-0">
			<a
				href={resolve('/(app)/studio')}
				class="inline-flex h-11 shrink-0 items-center gap-1 rounded-md px-2 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground"
			>
				<ArrowLeft class="size-4" /> Semua poster
			</a>
			<Input
				aria-label="Judul poster"
				class="h-11 w-full min-w-0 font-medium sm:w-auto sm:max-w-xs"
				maxlength={120}
				bind:value={title}
				oninput={() => {
					histState = markTitleDirty($state.snapshot(histState));
				}}
			/>
			<span
				class={[
					'rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap',
					posterStatusClasses[poster.status]
				]}
			>
				{posterStatusLabels[poster.status] ?? poster.status}
			</span>
			<span class="text-xs text-muted-foreground">v{poster.version}</span>
			{#if poster.revisionOf}
				<a
					class="text-xs text-muted-foreground underline underline-offset-4"
					href={resolve('/(app)/studio/[id]', { id: poster.revisionOf })}
				>
					Revisi dari versi sebelumnya
				</a>
			{/if}
		</div>

		<div class="ml-auto flex items-center gap-2">
			<Button
				type="button"
				variant={advanced ? 'secondary' : 'outline'}
				class="h-11"
				aria-expanded={advanced}
				onclick={() => (advanced = !advanced)}
			>
				<SlidersHorizontal class="size-4" />
				{advanced ? 'Mode ringkas' : 'Mode lanjutan'}
			</Button>
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							type="button"
							variant="outline"
							size="icon"
							class="size-11"
							aria-label="Aksi lain desain"
						>
							<EllipsisVertical class="size-4" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Portal>
					<DropdownMenu.Content
						align="end"
						sideOffset={4}
						class="z-50 min-w-44 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
					>
						<DropdownMenu.Item
							disabled={saving || rendering || poster.status === 'merender'}
							class="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-destructive outline-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-destructive/10"
							onSelect={() => {
								deleteOpen = true;
							}}
						>
							<Trash2 class="size-4" /> Hapus desain
						</DropdownMenu.Item>
					</DropdownMenu.Content>
				</DropdownMenu.Portal>
			</DropdownMenu.Root>
		</div>
	</header>

	{#if feedback}
		<p class="rounded-lg border bg-muted px-3 py-2 text-sm" role="status">{feedback}</p>
	{/if}
	{#if poster.status === 'antre'}
		<div
			class="flex flex-wrap items-center gap-2 rounded-lg border bg-muted px-3 py-2 text-sm"
			role="status"
		>
			<p class="min-w-0 flex-1">
				Mesin render sedang dinyalakan… {queuedClock}. Kamu tetap bisa menyunting; menyimpan
				membatalkan render ini.
			</p>
			{#if queuedSeconds >= 180}
				<Button
					type="button"
					variant="outline"
					class="h-10"
					disabled={saving}
					onclick={() => void cancelRender()}
				>
					Batalkan render
				</Button>
			{/if}
		</div>
	{/if}
	{#if serverAhead}
		<div
			class="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
			role="alert"
		>
			<p class="min-w-0 flex-1">
				Ada versi lebih baru dari tab lain atau agen. Editanmu di sini belum tersimpan.
			</p>
			<Button
				type="button"
				variant="outline"
				class="h-10"
				disabled={saving}
				onclick={() => void loadLatestVersion()}
			>
				Muat versi terbaru
			</Button>
			<Button type="button" class="h-10" disabled={saving} onclick={() => void saveAsCopy()}>
				Simpan editanku sebagai salinan
			</Button>
		</div>
	{/if}
	{#if errorMsg}
		<p
			class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
			role="alert"
		>
			{errorMsg}
		</p>
	{/if}
	{#if poster.status === 'gagal'}
		<p
			class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
			role="alert"
		>
			{posterErrorLabels[poster.errorCode ?? ''] ?? 'Render gagal.'}
		</p>
	{/if}

	<div
		class={['grid gap-4', advanced && 'md:grid-cols-[260px_minmax(0,1fr)_300px] md:items-start']}
	>
		{#if advanced}
			<aside class="order-2 flex flex-col gap-3 rounded-xl border bg-card p-3 md:order-1">
				<div class="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
					{#each [['elemen', 'Elemen'], ['template', 'Template'], ['foto', 'Foto']] as [tabKey, tabLabel] (tabKey)}
						<button
							type="button"
							class={[
								'rounded-md px-2 py-1.5 text-xs font-medium',
								leftTab === tabKey ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground'
							]}
							onclick={() => {
								leftTab = tabKey as 'elemen' | 'template' | 'foto';
							}}
						>
							{tabLabel}
						</button>
					{/each}
				</div>

				{#if leftTab === 'elemen'}
					<div class="grid grid-cols-2 gap-2">
						<Button
							type="button"
							variant="outline"
							class="h-11 justify-start gap-2"
							onclick={() => addTextLayer()}
						>
							<Type class="size-4" /> Teks
						</Button>
						<Button
							type="button"
							variant="outline"
							class="h-11 justify-start gap-2"
							onclick={() => {
								leftTab = 'foto';
							}}
						>
							<ImagePlus class="size-4" /> Gambar
						</Button>
					</div>
					<div class="flex flex-col gap-1.5 border-t pt-3">
						<span class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
							<Shapes class="size-3.5" /> Bentuk, ikon & badge
						</span>
						<div class="grid grid-cols-4 gap-1.5">
							{#each shapeButtons.filter( (b) => STUDIO_SHAPE_TYPES.includes(b.shape) ) as item (item.shape)}
								<Button
									type="button"
									variant="outline"
									class="h-11 px-0 [&_svg]:size-5"
									title={item.label}
									aria-label={item.label}
									onclick={() => addShapeLayer(item.shape)}
								>
									<StudioShapeGlyph shape={item.shape} />
								</Button>
							{/each}
						</div>
					</div>
					<div class="flex flex-col gap-1.5 border-t pt-3">
						<span class="text-xs font-medium text-muted-foreground">
							Pustaka huruf ({STUDIO_FONT_NAMES.length} OFL)
						</span>
						<div class="flex max-h-52 flex-col gap-1 overflow-y-auto pr-0.5">
							{#each STUDIO_FONT_NAMES as font (font)}
								<button
									type="button"
									class={[
										'flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left hover:border-primary',
										selectedLayer?.type === 'text' && selectedLayer.fontFamily === font
											? 'border-primary bg-accent'
											: 'bg-background'
									]}
									onclick={() => applyOrAddFont(font)}
								>
									<span class="truncate text-sm" style:font-family={`"${font}"`}>{font}</span>
									<span class="shrink-0 text-xs text-muted-foreground">
										{STUDIO_FONT_CATEGORIES[font]}
									</span>
								</button>
							{/each}
						</div>
					</div>
					<div class="flex flex-col gap-2 border-t pt-3">
						<span class="text-xs font-medium text-muted-foreground">Palet warna</span>
						<div class="flex flex-col gap-2">
							{#each STUDIO_PALETTES as palette (palette.key)}
								<div class="flex items-center justify-between gap-2">
									<span class="w-12 shrink-0 text-xs text-muted-foreground">{palette.label}</span>
									<div class="flex flex-1 justify-end gap-1">
										{#each palette.colors as color (color)}
											<button
												type="button"
												class="size-6 rounded-md border hover:scale-105"
												style:background-color={color}
												title={`${palette.label} ${color}`}
												aria-label={`Pakai warna ${color} dari palet ${palette.label}`}
												onclick={() => applyColorSwatch(color)}
											></button>
										{/each}
									</div>
								</div>
							{/each}
						</div>
					</div>
				{:else if leftTab === 'template'}
					<div class="flex flex-col gap-2">
						<span class="text-xs font-medium text-muted-foreground">Ukuran preset</span>
						<div class="flex flex-col gap-1.5">
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-9 justify-start text-xs"
								onclick={() => setCanvasSize(1080, 1350)}
							>
								Feed Instagram · 1080×1350
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-9 justify-start text-xs"
								onclick={() => setCanvasSize(1080, 1920)}
							>
								Story · 1080×1920
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-9 justify-start text-xs"
								onclick={() => setCanvasSize(1080, 1080)}
							>
								Persegi · 1080×1080
							</Button>
						</div>
						<div class="grid grid-cols-2 gap-2 border-t pt-2">
							<Field label="Lebar" id="side-w">
								<Input
									id="side-w"
									type="number"
									min={STUDIO_LIMITS.minWidth}
									max={STUDIO_LIMITS.maxWidth}
									value={scene.width}
									onchange={(e: Event) =>
										setCanvasSize(
											Number((e.currentTarget as HTMLInputElement).value),
											scene.height
										)}
								/>
							</Field>
							<Field label="Tinggi" id="side-h">
								<Input
									id="side-h"
									type="number"
									min={STUDIO_LIMITS.minHeight}
									max={STUDIO_LIMITS.maxHeight}
									value={scene.height}
									onchange={(e: Event) =>
										setCanvasSize(scene.width, Number((e.currentTarget as HTMLInputElement).value))}
								/>
							</Field>
						</div>
						<div class="flex flex-col gap-1.5 border-t pt-2">
							<span class="text-xs font-medium text-muted-foreground">Susunan awal</span>
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-9 justify-start text-xs"
								onclick={() => applyStarter('promo-feed')}
							>
								Promo feed
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-9 justify-start text-xs"
								onclick={() => applyStarter('promo-story')}
							>
								Promo story
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-9 justify-start text-xs"
								onclick={() => applyStarter('canvas-v1')}
							>
								Kosongkan layer
							</Button>
						</div>
					</div>
				{:else}
					<div class="flex flex-col gap-3">
						<label
							class="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-md border bg-background px-3 text-xs font-medium hover:bg-accent"
						>
							<Upload class="size-4" />
							<span>{uploading ? 'Mengunggah…' : 'Unggah foto (maks 2 MB)'}</span>
							<input
								type="file"
								class="hidden"
								accept="image/png,image/jpeg,image/webp"
								disabled={uploading}
								onchange={handleUpload}
							/>
						</label>
						{#if uploads.length === 0}
							<p class="text-xs text-muted-foreground">
								Belum ada foto di galeri usaha. Unggah PNG, JPEG, atau WebP.
							</p>
						{:else}
							<div class="grid max-h-80 grid-cols-2 gap-2 overflow-y-auto">
								{#each uploads as item (item.id)}
									<button
										type="button"
										class="flex flex-col overflow-hidden rounded-lg border bg-background text-left hover:border-primary"
										onclick={() => addImageLayer(item.id)}
									>
										<img
											src={resolve('/(app)/studio/berkas/[id]', { id: item.id })}
											alt={item.name ?? 'Foto galeri'}
											class="h-20 w-full object-cover"
											loading="lazy"
										/>
										<span class="truncate px-1.5 py-1 text-xs text-muted-foreground">
											{item.name ?? 'Foto'}
										</span>
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
			</aside>
		{/if}

		<section class="order-1 flex min-w-0 flex-col gap-3 md:order-2">
			{#if advanced}
				<div
					class="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2 text-xs"
				>
					<span class="text-muted-foreground">
						{scene.width}×{scene.height} px · {scene.layers.length}/{STUDIO_LIMITS.maxLayers} layer
					</span>
					<div class="flex flex-wrap items-center gap-1">
						<Button
							type="button"
							variant="ghost"
							size="icon"
							class="size-10"
							disabled={!canUndo || saving}
							onclick={undo}
							title="Urungkan (Ctrl+Z)"
							aria-label="Urungkan"
						>
							<Undo2 class="size-4" />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							class="size-10"
							disabled={!canRedo || saving}
							onclick={redo}
							title="Ulangi (Ctrl+Shift+Z)"
							aria-label="Ulangi"
						>
							<Redo2 class="size-4" />
						</Button>
						<Button
							type="button"
							variant="outline"
							class="h-10"
							disabled={saving || poster.status === 'merender'}
							onclick={() => void persistScene(scene)}
						>
							{saving ? 'Menyimpan…' : dirty ? 'Simpan draf*' : 'Simpan draf'}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							class="size-10"
							aria-label="Perkecil tampilan kanvas"
							onclick={() => {
								zoom = Math.max(0.15, Number((zoom - 0.05).toFixed(2)));
							}}
						>
							<ZoomOut class="size-4" />
						</Button>
						<span class="w-12 text-center font-mono">{Math.round(zoom * 100)}%</span>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							class="size-10"
							aria-label="Perbesar tampilan kanvas"
							onclick={() => {
								zoom = Math.min(1.5, Number((zoom + 0.05).toFixed(2)));
							}}
						>
							<ZoomIn class="size-4" />
						</Button>
					</div>
				</div>
			{/if}

			<div
				bind:this={canvasBox}
				class={[
					'flex items-center justify-center overflow-auto rounded-xl border bg-muted p-4',
					advanced && 'min-h-[28rem]'
				]}
			>
				{#if showRender && poster.renderFileId}
					<img
						src={resolve('/(app)/studio/berkas/[id]', { id: poster.renderFileId })}
						alt={`Poster ${poster.title}`}
						class="max-h-[70vh] rounded-lg border object-contain"
					/>
				{:else}
					<StudioCanvas
						{scene}
						{selectedId}
						editable={advanced}
						{zoom}
						{autoEditId}
						onSelect={(id: string | null) => {
							selectedId = id;
						}}
						onUpdateLayer={updateLayer}
						onLiveText={commitLiveText}
						onFinishText={finishLiveText}
						onCancelInlineText={cancelLiveText}
						onAutoEditConsumed={() => {
							autoEditId = null;
						}}
						onReadyExport={(fn: (() => string | null) | null) => {
							exportCanvasPng = fn;
						}}
					/>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
				<Button
					type="button"
					variant={aiOpen ? 'secondary' : 'outline'}
					class="h-11"
					aria-expanded={aiOpen}
					onclick={() => (aiOpen = !aiOpen)}
				>
					<Sparkles class="size-4" /> Edit via AI
				</Button>

				{#if dirty && !advanced}
					<Button
						type="button"
						variant="outline"
						class="h-11"
						disabled={saving || poster.status === 'merender'}
						onclick={() => void persistScene(scene)}
					>
						{saving ? 'Menyimpan…' : 'Simpan draf'}
					</Button>
				{/if}

				{#if poster.status === 'draf' || poster.status === 'gagal' || dirty}
					<Button
						type="button"
						variant={poster.status === 'disetujui' ? 'outline' : 'default'}
						class="h-11"
						disabled={saving || rendering || isBusyRender}
						onclick={() => void triggerRender()}
					>
						{rendering || isBusyRender ? 'Merender…' : 'Render PNG'}
					</Button>
				{/if}

				{#if poster.status === 'siap' && !dirty}
					<ActionSheet
						label="Setujui poster"
						title={`Setujui ${poster.title}`}
						description="Poster ditandai disetujui. Harga di gambar dicek ulang ke harga jual produk. Tidak ada yang diposting ke medsos."
						action="?/setujui"
						submitLabel="Setujui"
					>
						{#snippet fields()}
							<input type="hidden" name="version" value={poster.version} />
							<p class="text-sm">
								Pastikan gambar sudah benar. Menyunting desain disetujui akan membuat revisi draf
								baru.
							</p>
							{#if hasStarterCaption}
								<p class="text-sm text-amber-800 dark:text-amber-200">
									Masih ada teks contoh "{STARTER_CAPTION_TEXT}". Ganti dulu, lalu render ulang.
								</p>
							{/if}
							{#if typedPriceCount > 0}
								<p class="text-sm text-amber-800 dark:text-amber-200">
									Ada {typedPriceCount} harga yang diketik manual, bukan diambil dari produk. Pastikan
									angkanya benar.
								</p>
							{/if}
						{/snippet}
					</ActionSheet>
				{/if}

				{#if poster.renderFileId && isCurrentRender}
					<Button
						variant="outline"
						class="h-11"
						href={resolve('/(app)/studio/berkas/[id]', { id: poster.renderFileId })}
						download={`${title.trim() || poster.title}.png`}
					>
						<Download class="size-4" /> Unduh PNG
					</Button>
				{:else}
					<Button type="button" variant="outline" class="h-11" onclick={downloadClientPng}>
						<Download class="size-4" /> Unduh PNG
					</Button>
				{/if}

				{#if isCurrentRender}
					<Button
						variant={poster.status === 'disetujui' ? 'default' : 'outline'}
						class="h-11"
						href={`${resolve('/(app)/medsos')}?poster=${poster.id}`}
					>
						<CalendarClock class="size-4" /> Jadwalkan ke Medsos
					</Button>
				{/if}
			</div>

			{#if aiOpen}
				<StudioAgentCommand
					posterId={poster.id}
					{title}
					version={poster.version}
					width={scene.width}
					height={scene.height}
					layerCount={scene.layers.length}
					{selectedLayer}
				/>
			{/if}
		</section>

		{#if advanced}
			<div class="order-3">
				<StudioInspector
					{scene}
					{selectedLayer}
					{selectedId}
					{products}
					onSelect={(id: string | null) => {
						selectedId = id;
					}}
					onUpdateLayer={updateLayer}
					onLiveText={commitLiveText}
					onFinishText={finishLiveText}
					onSetBackground={(color: string) => commitScene({ ...scene, background: { color } })}
					onMoveLayer={moveLayer}
					onDuplicateLayer={duplicateLayer}
					onDeleteLayer={deleteLayer}
				/>
			</div>
		{/if}
	</div>
</div>

<PosterDeleteDialog
	target={{ id: poster.id, title: poster.title, status: poster.status, version: poster.version }}
	bind:open={deleteOpen}
	action="?/hapus"
	onDeleted={() => goto(resolve('/(app)/studio'), { state: { dihapus: true } })}
/>
