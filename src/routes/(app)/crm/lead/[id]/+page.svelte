<script lang="ts">
	import CrmDetail from '#lib/components/crm/CrmDetail.svelte';
	import { sourceLabel } from '#lib/contact-channels.js';
	import { leadStatusLabels, type LeadStatus } from '#lib/crm/leads.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<CrmDetail
	kind="lead"
	ownerId={data.lead.id}
	title={data.lead.name}
	meta={[
		leadStatusLabels[data.lead.status as LeadStatus],
		data.lead.businessName,
		data.lead.email,
		sourceLabel(data.lead.source),
		data.lead.convertedContactId ? 'Sudah dikonversi menjadi kontak' : null
	]
		.filter(Boolean)
		.join(' · ')}
	tags={data.tags}
	channels={data.lead.channels}
	tasks={data.tasks}
	timeline={data.timeline}
	done={form?.done}
/>
