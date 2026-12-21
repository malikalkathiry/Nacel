<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import type Konva from 'konva';
	import {
		Ellipse,
		Group,
		Image as KonvaImage,
		Layer,
		Line,
		Path,
		Rect,
		RegularPolygon,
		Stage,
		Star,
		Text as KonvaText,
		Transformer
	} from 'svelte-konva';
	import '#lib/studio/fonts.css';
	import {
		clipRoundedRect,
		computeImageBox,
		computeShapeLabel,
		computeShapeSpec,
		computeTextConfig
	} from '#lib/studio/konva-scene.js';
	import { STUDIO_LIMITS, type StudioLayer, type StudioScene } from '#lib/studio/scene.js';

	let {
		scene,
		selectedId = null,
		editable = true,
		zoom = 0.45,
		autoEditId = null,
		onSelect,
		onUpdateLayer,
		onLiveText,
		onFinishText,
		onCancelInlineText,
		onAutoEditConsumed,
		onReadyExport
	}: {
		scene: StudioScene;
		selectedId?: string | null;
		editable?: boolean;
		zoom?: number;
		autoEditId?: string | null;
		onSelect?: (id: string | null) => void;
		onUpdateLayer?: (id: string, patch: Partial<StudioLayer>) => void;
		onLiveText?: (id: string, field: 'text' | 'label', value: string) => void;
		onFinishText?: (id: string, field: 'text' | 'label') => void;
		onCancelInlineText?: (id: string, field: 'text' | 'label', originalValue: string) => void;
		onAutoEditConsumed?: () => void;
		onReadyExport?: (exporter: (() => string | null) | null) => void;
	} = $props();

	let mounted = $state(false);
	let editingId = $state<string | null>(null);
	let editingField = $state<'text' | 'label'>('text');
	let editingDraft = $state('');
	let editingInitial = '';
	let overlayRef = $state<HTMLTextAreaElement>();
	let designLayerRef = $state<{ node: Konva.Layer }>();
	let transformerRef = $state<{ node: Konva.Transformer }>();
	let componentRefs = $state<Record<string, { node: Konva.Node } | undefined>>({});
	const loadedImages = new SvelteMap<string, HTMLImageElement>();
	const pendingImages = new SvelteSet<string>();

	const editingLayer = $derived(
		editingId ? (scene.layers.find((entry) => entry.id === editingId) ?? null) : null
	);

	function clamp(value: number, min: number, max: number) {
		return Math.min(max, Math.max(min, value));
	}

	function ensureImageLoaded(fileId: string) {
		if (!mounted || loadedImages.has(fileId) || pendingImages.has(fileId)) return;
		pendingImages.add(fileId);
		const img = new window.Image();
		img.onload = () => {
			pendingImages.delete(fileId);
			loadedImages.set(fileId, img);
		};
		img.onerror = () => {
			pendingImages.delete(fileId);
		};
		img.src = resolve('/(app)/studio/berkas/[id]', { id: fileId });
	}

	$effect(() => {
		for (const layer of scene.layers) {
			if (layer.type === 'image') {
				ensureImageLoaded(layer.fileId);
			}
		}
	});

	$effect(() => {
		const tr = transformerRef?.node;
		if (!tr) return;
		if (!editable || !selectedId || editingId === selectedId) {
			tr.nodes([]);
			tr.getLayer()?.batchDraw();
			return;
		}
		const layer = scene.layers.find((entry) => entry.id === selectedId);
		const target = componentRefs[selectedId]?.node;
		if (!layer || !layer.visible || layer.locked || !target) {
			tr.nodes([]);
		} else {
			tr.nodes([target]);
		}
		tr.getLayer()?.batchDraw();
	});

	async function startInlineEdit(layer: StudioLayer, selectAll = false) {
		if (!editable || layer.locked) return;
		if (layer.type !== 'text' && layer.type !== 'shape') return;
		onSelect?.(layer.id);
		editingId = layer.id;
		editingField = layer.type === 'text' ? 'text' : 'label';
		editingInitial = layer.type === 'text' ? layer.text : (layer.label ?? '');
		editingDraft = editingInitial;
		await tick();
		if (overlayRef) {
			overlayRef.focus();
			if (selectAll) {
				overlayRef.select();
			} else {
				const end = overlayRef.value.length;
				overlayRef.setSelectionRange(end, end);
			}
		}
	}

	function commitInlineEdit() {
		if (!editingId) return;
		const id = editingId;
		const field = editingField;
		editingId = null;
		onFinishText?.(id, field);
	}

	function cancelInlineEdit() {
		if (!editingId) return;
		const id = editingId;
		const field = editingField;
		const orig = editingInitial;
		editingId = null;
		onCancelInlineText?.(id, field, orig);
	}

	function handleOverlayInput(e: Event) {
		if (!editingId) return;
		editingDraft = (e.currentTarget as HTMLTextAreaElement).value;
		onLiveText?.(editingId, editingField, editingDraft);
	}

	function handleOverlayKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			cancelInlineEdit();
			return;
		}
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			commitInlineEdit();
		}
	}

	$effect(() => {
		if (!autoEditId || !mounted || !editable) return;
		const target = scene.layers.find((entry) => entry.id === autoEditId);
		if (target) {
			onAutoEditConsumed?.();
			void startInlineEdit(target, true);
		}
	});

	$effect(() => {
		if (!onReadyExport) return;
		onReadyExport(() => {
			const layer = designLayerRef?.node;
			if (!layer) return null;
			return layer.toDataURL({
				pixelRatio: 1 / zoom,
				x: 0,
				y: 0,
				width: scene.width * zoom,
				height: scene.height * zoom
			});
		});
		return () => onReadyExport(null);
	});

	onMount(() => {
		mounted = true;
		if ('fonts' in document) {
			void document.fonts.ready.then(() => {
				designLayerRef?.node.batchDraw();
			});
		}
	});

	function handleDragEnd(layer: StudioLayer, node: Konva.Node) {
		if (!editable || layer.locked || !onUpdateLayer) return;
		onUpdateLayer(layer.id, {
			x: clamp(Math.round(node.x()), STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord),
			y: clamp(Math.round(node.y()), STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord)
		});
	}

	function handleTransformEnd(layer: StudioLayer, node: Konva.Node) {
		if (!editable || layer.locked || !onUpdateLayer) return;
		const sx = node.scaleX();
		const sy = node.scaleY();
		node.scaleX(1);
		node.scaleY(1);
		onUpdateLayer(layer.id, {
			x: clamp(Math.round(node.x()), STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord),
			y: clamp(Math.round(node.y()), STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord),
			width: clamp(
				Math.round(layer.width * sx),
				STUDIO_LIMITS.minLayerSize,
				STUDIO_LIMITS.maxLayerSize
			),
			height: clamp(
				Math.round(layer.height * sy),
				STUDIO_LIMITS.minLayerSize,
				STUDIO_LIMITS.maxLayerSize
			),
			rotation: clamp(Math.round(node.rotation()), -360, 360)
		});
	}
</script>

{#if mounted}
	<div
		class="relative inline-block overflow-hidden rounded-lg border bg-background shadow-sm"
		style:width={`${Math.round(scene.width * zoom)}px`}
		style:height={`${Math.round(scene.height * zoom)}px`}
	>
		<Stage
			width={Math.round(scene.width * zoom)}
			height={Math.round(scene.height * zoom)}
			scaleX={zoom}
			scaleY={zoom}
		>
			<Layer bind:this={designLayerRef}>
				<Rect
					x={0}
					y={0}
					width={scene.width}
					height={scene.height}
					fill={scene.background.color}
					onclick={() => editable && onSelect?.(null)}
					ontap={() => editable && onSelect?.(null)}
				/>

				{#each scene.layers as layer (layer.id)}
					{#if layer.visible}
						{#if layer.type === 'shape'}
							{@const spec = computeShapeSpec(layer)}
							{@const labelSpec = computeShapeLabel(layer)}
							<Group
								bind:this={componentRefs[layer.id]}
								x={layer.x}
								y={layer.y}
								width={layer.width}
								height={layer.height}
								rotation={layer.rotation}
								opacity={layer.opacity}
								draggable={editable && !layer.locked}
								onclick={() => editable && onSelect?.(layer.id)}
								ontap={() => editable && onSelect?.(layer.id)}
								ondblclick={() => void startInlineEdit(layer)}
								ondbltap={() => void startInlineEdit(layer)}
								ondragend={(e) => handleDragEnd(layer, e.target)}
								ontransformend={(e) => handleTransformEnd(layer, e.target)}
							>
								{#if spec.kind === 'rect'}
									<Rect
										x={0}
										y={0}
										width={spec.width}
										height={spec.height}
										fill={spec.fill}
										stroke={spec.stroke}
										strokeWidth={spec.strokeWidth}
										cornerRadius={spec.cornerRadius}
									/>
								{:else if spec.kind === 'ellipse'}
									<Ellipse
										x={spec.x}
										y={spec.y}
										radiusX={spec.radiusX}
										radiusY={spec.radiusY}
										fill={spec.fill}
										stroke={spec.stroke}
										strokeWidth={spec.strokeWidth}
									/>
								{:else if spec.kind === 'line'}
									<Line
										points={spec.points}
										stroke={spec.stroke}
										strokeWidth={spec.strokeWidth}
										lineCap="round"
									/>
								{:else if spec.kind === 'polygon'}
									<RegularPolygon
										x={spec.x}
										y={spec.y}
										sides={spec.sides}
										radius={spec.radius}
										fill={spec.fill}
										stroke={spec.stroke}
										strokeWidth={spec.strokeWidth}
									/>
								{:else if spec.kind === 'star'}
									<Star
										x={spec.x}
										y={spec.y}
										numPoints={5}
										innerRadius={spec.innerRadius}
										outerRadius={spec.outerRadius}
										fill={spec.fill}
										stroke={spec.stroke}
										strokeWidth={spec.strokeWidth}
									/>
								{:else if spec.kind === 'path'}
									<Path
										x={0}
										y={0}
										data={spec.data}
										scaleX={spec.scaleX}
										scaleY={spec.scaleY}
										fill={spec.fill}
										stroke={spec.stroke}
										strokeWidth={spec.strokeWidth}
									/>
								{/if}
								{#if labelSpec && editingId !== layer.id}
									<KonvaText {...labelSpec} listening={false} />
								{/if}
							</Group>
						{:else if layer.type === 'image'}
							{@const img = loadedImages.get(layer.fileId)}
							<Group
								bind:this={componentRefs[layer.id]}
								x={layer.x}
								y={layer.y}
								width={layer.width}
								height={layer.height}
								rotation={layer.rotation}
								opacity={layer.opacity}
								draggable={editable && !layer.locked}
								clipFunc={(ctx) =>
									clipRoundedRect(
										ctx,
										layer.width,
										layer.height,
										Math.min(layer.cornerRadius, layer.width / 2, layer.height / 2)
									)}
								onclick={() => editable && onSelect?.(layer.id)}
								ontap={() => editable && onSelect?.(layer.id)}
								ondragend={(e) => handleDragEnd(layer, e.target)}
								ontransformend={(e) => handleTransformEnd(layer, e.target)}
							>
								{#if img}
									{@const box = computeImageBox(
										layer,
										img.naturalWidth || 1,
										img.naturalHeight || 1
									)}
									<KonvaImage
										image={img}
										x={box.offsetX}
										y={box.offsetY}
										width={box.drawWidth}
										height={box.drawHeight}
									/>
								{:else}
									<Rect
										x={0}
										y={0}
										width={layer.width}
										height={layer.height}
										fill="rgba(128,128,128,0.2)"
									/>
								{/if}
							</Group>
						{:else if layer.type === 'text'}
							{@const cfg = computeTextConfig(layer)}
							<KonvaText
								bind:this={componentRefs[layer.id]}
								{...cfg}
								visible={layer.visible && editingId !== layer.id}
								draggable={editable && !layer.locked}
								onclick={() => editable && onSelect?.(layer.id)}
								ontap={() => editable && onSelect?.(layer.id)}
								ondblclick={() => void startInlineEdit(layer)}
								ondbltap={() => void startInlineEdit(layer)}
								ondragend={(e) => handleDragEnd(layer, e.target)}
								ontransformend={(e) => handleTransformEnd(layer, e.target)}
							/>
						{/if}
					{/if}
				{/each}
			</Layer>

			{#if editable}
				<Layer>
					<Transformer bind:this={transformerRef} rotateEnabled={true} keepRatio={false} />
				</Layer>
			{/if}
		</Stage>

		{#if editingLayer && (editingLayer.type === 'text' || editingLayer.type === 'shape')}
			{@const isText = editingLayer.type === 'text'}
			{@const shapeLabel = !isText ? computeShapeLabel(editingLayer) : null}
			{@const rawFontSize = isText
				? editingLayer.fontSize
				: (shapeLabel?.fontSize ??
					editingLayer.labelFontSize ??
					Math.max(
						12,
						Math.min(
							72,
							Math.round(Math.min(editingLayer.width * 0.22, editingLayer.height * 0.36))
						)
					))}
			{@const fontFamily = isText
				? editingLayer.fontFamily
				: (shapeLabel?.fontFamily ?? editingLayer.labelFontFamily ?? 'Plus Jakarta Sans')}
			{@const color = isText
				? editingLayer.fill
				: (shapeLabel?.fill ?? editingLayer.labelColor ?? '#FFFFFF')}
			{@const fontWeight = isText ? editingLayer.fontWeight : 700}
			{@const textAlign = isText ? editingLayer.align : 'center'}
			{@const lineHeight = isText ? editingLayer.lineHeight : 1.2}
			<textarea
				bind:this={overlayRef}
				aria-label={isText ? 'Edit teks langsung di kanvas' : 'Edit label bentuk di kanvas'}
				maxlength={STUDIO_LIMITS.maxTextLength}
				value={editingDraft}
				oninput={handleOverlayInput}
				onkeydown={handleOverlayKeydown}
				onblur={commitInlineEdit}
				class="absolute z-20 m-0 resize-none overflow-hidden rounded border border-dashed border-primary bg-transparent p-0 outline-none"
				style:left={`${editingLayer.x * zoom}px`}
				style:top={`${editingLayer.y * zoom}px`}
				style:width={`${Math.max(40, editingLayer.width * zoom)}px`}
				style:height={`${Math.max(28, editingLayer.height * zoom)}px`}
				style:transform={editingLayer.rotation ? `rotate(${editingLayer.rotation}deg)` : undefined}
				style:transform-origin="top left"
				style:font-family={`"${fontFamily}", sans-serif`}
				style:font-size={`${Math.max(8, rawFontSize * zoom)}px`}
				style:font-weight={String(fontWeight)}
				style:color
				style:text-align={textAlign}
				style:line-height={String(lineHeight)}></textarea>
		{/if}
	</div>
{/if}
