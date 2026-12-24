<script lang="ts">
	import CrmDetail from '#lib/components/crm/CrmDetail.svelte';
	import { sourceLabel } from '#lib/contact-channels.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<CrmDetail
	kind="kontak"
	ownerId={data.contact.id}
	title={data.contact.name}
	meta={[
		data.contact.businessName,
		data.contact.phoneE164,
		data.contact.email,
		sourceLabel(data.contact.source),
		data.contact.archivedAt ? 'Diarsipkan' : null
	]
		.filter(Boolean)
		.join(' · ')}
	tags={data.tags}
	channels={data.contact.channels}
	tasks={data.tasks}
	timeline={data.timeline}
	done={form?.done}
/>
