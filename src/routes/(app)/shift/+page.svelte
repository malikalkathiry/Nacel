<script lang="ts">
	import CalendarClock from '@lucide/svelte/icons/calendar-clock';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
</script>

<ModulePage
	title="Staf & shift"
	description="Data staf, jenis shift, dan roster."
	emptyTitle="Belum ada staf"
	emptyDescription="Staf yang ditambahkan akan tampil di sini."
	icon={CalendarClock}
/>
