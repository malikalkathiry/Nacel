<script lang="ts">
	import { resolve } from '$app/paths';
	import Download from '@lucide/svelte/icons/download';
	import { Button } from '#lib/components/ui/button/index.js';
	import { csvTemplates } from '#lib/csv-templates.js';
	import { csvAgentItems, faqSections, type FaqItem } from '#lib/faq.js';
</script>

<svelte:head>
	<title>FAQ · Nacel</title>
</svelte:head>

{#snippet items(list: FaqItem[])}
	<div class="flex flex-col divide-y rounded-xl border bg-card">
		{#each list as item (item.q)}
			<details class="group px-4">
				<summary
					class="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden"
				>
					{item.q}
					<span
						class="shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-45"
						aria-hidden="true"
					>
						+
					</span>
				</summary>
				<p class="pb-4 text-sm leading-relaxed text-muted-foreground">{item.a}</p>
			</details>
		{/each}
	</div>
{/snippet}

<div class="mx-auto flex w-full max-w-3xl flex-col gap-8 p-4 md:p-8">
	<header class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold">FAQ</h1>
		<p class="text-sm text-muted-foreground">
			Penjelasan setiap fitur, apa yang bisa dikerjakan agen, dan template CSV untuk impor data.
		</p>
	</header>

	{#each faqSections as section (section.title)}
		<section class="flex flex-col gap-3" aria-labelledby={`faq-${section.title}`}>
			<h2 id={`faq-${section.title}`} class="text-base font-semibold">{section.title}</h2>
			{@render items(section.items)}
		</section>
	{/each}

	<section class="flex flex-col gap-3" aria-labelledby="faq-template-csv">
		<h2 id="faq-template-csv" class="text-base font-semibold">Template CSV</h2>
		<p class="text-sm text-muted-foreground">
			Unduh template, isi sesuai kolomnya, lalu unggah di menu yang tertulis. Template yang sama
			dipakai agen sebagai acuan untuk merapikan CSV yang berantakan.
		</p>
		<ul class="grid gap-3 sm:grid-cols-2">
			{#each csvTemplates as template (template.key)}
				<li class="flex flex-col gap-2 rounded-xl border bg-card p-4">
					<div class="flex flex-col gap-0.5">
						<span class="text-sm font-medium">{template.title}</span>
						<span class="text-xs text-muted-foreground">Menu {template.menu}</span>
					</div>
					<p class="text-xs text-muted-foreground">{template.note}</p>
					<Button
						variant="outline"
						class="mt-auto h-11 w-fit"
						href={resolve('/(app)/faq/template/[nama]', { nama: template.key })}
						download={template.fileName}
					>
						<Download class="size-4" /> Unduh template
					</Button>
				</li>
			{/each}
		</ul>
		{@render items(csvAgentItems)}
	</section>
</div>
