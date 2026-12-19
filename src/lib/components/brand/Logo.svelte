<script lang="ts">
	let { size = 32 }: { size?: number } = $props();
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	viewBox="0 0 120 120"
	width={size}
	height={size}
	role="img"
	aria-label="Nacel"
>
	<rect x="4" y="4" width="112" height="112" rx="24" fill="var(--primary)" />
	<rect
		x="11"
		y="11"
		width="98"
		height="98"
		rx="18"
		fill="none"
		stroke="var(--primary-foreground)"
		stroke-width="2.5"
	/>
	<path
		d="M28 74 V30 L36 22 H46 L74 51 V22 H92 V66 L84 74 H74 L46 45 V74 Z"
		fill="var(--primary-foreground)"
	/>
</svg>
