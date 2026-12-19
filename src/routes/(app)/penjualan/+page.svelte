<script lang="ts">
	import ShoppingCart from '@lucide/svelte/icons/shopping-cart';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
</script>

<ModulePage
	title="Penjualan & pesanan"
	description="Pesanan dari marketplace, WhatsApp, dan toko."
	emptyTitle="Belum ada pesanan"
	emptyDescription="Pesanan yang masuk atau kamu catat akan tampil di sini."
	icon={ShoppingCart}
/>
