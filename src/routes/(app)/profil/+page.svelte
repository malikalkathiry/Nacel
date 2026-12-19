<script lang="ts">
	import User from '@lucide/svelte/icons/user';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
</script>

<ModulePage
	title="Profil"
	description="Akun dan pengaturan pribadi."
	emptyTitle="Pengaturan akun belum tersedia"
	emptyDescription="Pengaturan akun muncul setelah fitur masuk akun tersedia."
	icon={User}
/>
