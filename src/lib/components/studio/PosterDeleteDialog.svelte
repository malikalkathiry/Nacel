<script lang="ts">
	import { deserialize } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { posterStatusLabels } from '#lib/format.js';

	type DeleteTarget = {
		id: string;
		title: string;
		status: string;
		version: number;
	};

	let {
		target = null,
		open = $bindable(false),
		action,
		onDeleted
	}: {
		target: DeleteTarget | null;
		open?: boolean;
		action: string;
		onDeleted: (deletedId: string) => Promise<void> | void;
	} = $props();

	let deleting = $state(false);
	let errorMsg = $state('');

	$effect(() => {
		if (!open) errorMsg = '';
	});

	async function submitDelete(event: SubmitEvent) {
		event.preventDefault();
		if (!target || deleting) return;
		deleting = true;
		errorMsg = '';
		try {
			const fd = new FormData();
			fd.set('idempotencyKey', crypto.randomUUID());
			fd.set('posterId', target.id);
			fd.set('expectedVersion', String(target.version));
			const res = await fetch(action, { method: 'POST', body: fd });
			const result = deserialize(await res.text());
			if (result.type === 'failure') {
				const data = result.data as { message?: string } | undefined;
				errorMsg = data?.message ?? 'Poster gagal dihapus.';
				return;
			}
			if (result.type === 'error') {
				errorMsg = 'Terjadi kesalahan saat menghapus poster.';
				return;
			}
			if (result.type === 'success') {
				const deletedId = target.id;
				open = false;
				await onDeleted(deletedId);
			}
		} finally {
			deleting = false;
		}
	}
</script>

{#if target}
	<Dialog.Root bind:open>
		<Dialog.Content>
			<Dialog.Header class="px-5 pt-5 pr-14">
				<Dialog.Title>Hapus &ldquo;{target.title}&rdquo;?</Dialog.Title>
				<Dialog.Description>
					Status saat ini: {posterStatusLabels[target.status] ?? target.status}. Tidak bisa
					dibatalkan.
				</Dialog.Description>
			</Dialog.Header>
			<form class="flex flex-col gap-4 px-5 pb-5" onsubmit={submitDelete}>
				<div
					class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
				>
					Desain poster dan berkas hasil render akan dihapus permanen.
					{#if target.status === 'disetujui'}
						Poster ini sudah berstatus disetujui dan penautan posting terkait akan dilepas.
					{/if}
				</div>
				{#if errorMsg}
					<p
						class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
						role="alert"
					>
						{errorMsg}
					</p>
				{/if}
				<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
					<Button
						type="button"
						variant="outline"
						class="h-11"
						disabled={deleting}
						onclick={() => {
							open = false;
						}}
					>
						Batal
					</Button>
					<Button type="submit" variant="destructive" class="h-11" disabled={deleting}>
						{deleting ? 'Menghapus…' : 'Hapus desain'}
					</Button>
				</div>
			</form>
		</Dialog.Content>
	</Dialog.Root>
{/if}
