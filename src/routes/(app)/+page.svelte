<script lang="ts">
	import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
</script>

<ModulePage
	title="Dashboard"
	description="Ringkasan keadaan usaha dan hal yang menunggu persetujuanmu."
	emptyTitle="Belum ada data"
	emptyDescription="Setelah ada pesanan, stok, dan persetujuan, ringkasannya tampil di sini."
	agentRequest={{ label: 'Minta agen mencatat produk pertama', prompt: 'Catat produk baru: ' }}
	icon={LayoutDashboard}
/>
