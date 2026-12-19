<script lang="ts">
	import Banknote from '@lucide/svelte/icons/banknote';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
</script>

<ModulePage
	title="Kas & pembukuan"
	description="Saldo kas dan bank, uang masuk, dan uang keluar."
	emptyTitle="Belum ada transaksi"
	emptyDescription="Transaksi kas akan tampil di sini setelah dicatat atau diimpor."
	icon={Banknote}
/>
