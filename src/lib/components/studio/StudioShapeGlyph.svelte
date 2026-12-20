<script lang="ts">
	import type { StudioShapeType } from '#lib/studio/scene.js';

	let { shape }: { shape: StudioShapeType } = $props();
</script>

<svg viewBox="0 0 24 24" class="size-4 shrink-0" fill="none" aria-hidden="true">
	{#if shape === 'rect'}
		<rect x="4" y="5" width="16" height="14" rx="2" stroke="currentColor" stroke-width="1.8" />
	{:else if shape === 'ellipse'}
		<ellipse cx="12" cy="12" rx="8" ry="6" stroke="currentColor" stroke-width="1.8" />
	{:else if shape === 'line'}
		<line
			x1="3"
			y1="12"
			x2="21"
			y2="12"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
		/>
	{:else if shape === 'polygon'}
		<polygon points="12,3 20,8 20,16 12,21 4,16 4,8" stroke="currentColor" stroke-width="1.8" />
	{:else if shape === 'arrow_right'}
		<path
			d="M3 10h11V6l7 6-7 6v-4H3z"
			stroke="currentColor"
			stroke-width="1.7"
			stroke-linejoin="round"
		/>
	{:else if shape === 'star'}
		<polygon
			points="12,3 14.8,8.7 21,9.6 16.5,14 17.6,20.2 12,17.2 6.4,20.2 7.5,14 3,9.6 9.2,8.7"
			stroke="currentColor"
			stroke-width="1.7"
			stroke-linejoin="round"
		/>
	{:else if shape === 'price_box'}
		<rect x="3" y="6" width="18" height="12" rx="3" stroke="currentColor" stroke-width="1.8" />
		<line x1="7" y1="12" x2="17" y2="12" stroke="currentColor" stroke-width="1.8" />
	{:else}
		<rect x="2.5" y="7" width="19" height="10" rx="5" fill="currentColor" fill-opacity="0.18" />
		<rect x="2.5" y="7" width="19" height="10" rx="5" stroke="currentColor" stroke-width="1.6" />
	{/if}
</svg>
