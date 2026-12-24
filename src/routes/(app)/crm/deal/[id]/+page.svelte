<script lang="ts">
	import CrmDetail from '#lib/components/crm/CrmDetail.svelte';
	import { dealStageLabels, type DealStage } from '#lib/crm/deals.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<CrmDetail
	kind="deal"
	ownerId={data.deal.id}
	title={data.deal.title}
	meta={[
		data.deal.contactName,
		dealStageLabels[data.deal.stage as DealStage],
		data.deal.valueIdr === null ? null : formatRupiah(data.deal.valueIdr),
		data.deal.expectedCloseDate ? `Tutup ${data.deal.expectedCloseDate}` : null,
		data.deal.lostReason ? `Alasan: ${data.deal.lostReason}` : null
	]
		.filter(Boolean)
		.join(' · ')}
	tasks={data.tasks}
	timeline={data.timeline}
	done={form?.done}
/>
