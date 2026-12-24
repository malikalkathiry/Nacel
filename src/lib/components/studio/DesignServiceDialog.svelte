<script lang="ts">
	import { enhance } from '$app/forms';
	import DesignServiceIcon from '#lib/components/koneksi/DesignServiceIcon.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';

	let { service, open = $bindable(false) }: { service: 'canva' | 'figma'; open?: boolean } =
		$props();

	const canva = $derived(service === 'canva');
	let busy = $state(false);
	let errorMsg = $state('');

	$effect(() => {
		if (!open) errorMsg = '';
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content>
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title class="flex items-center gap-2">
				<DesignServiceIcon {service} class={canva ? 'size-5' : 'h-5 w-3.5'} />
				{canva ? 'Buat desain di Canva' : 'Impor frame dari Figma'}
			</Dialog.Title>
			<Dialog.Description>
				{canva
					? 'Nacel membuat desain kosong di akun Canva-mu. Isi desainnya di Canva, lalu ambil gambarnya ke Studio.'
					: 'Nacel mengunduh satu frame dari Figma sebagai PNG dan menyimpannya jadi poster. Figma hanya dibaca, tidak diubah.'}
			</Dialog.Description>
		</Dialog.Header>
		<form
			method="POST"
			action={canva ? '?/buatCanva' : '?/imporFigma'}
			class="flex flex-col gap-4 px-5 pb-5"
			use:enhance={({ formData }) => {
				formData.set('idempotencyKey', crypto.randomUUID());
				busy = true;
				errorMsg = '';
				return async ({ result, update }) => {
					busy = false;
					if (result.type === 'failure') {
						errorMsg =
							(result.data as { message?: string } | undefined)?.message ?? 'Gagal diproses.';
						return;
					}
					await update();
				};
			}}
		>
			<Field label="Nama poster" id={`${service}-judul`}>
				<Input
					id={`${service}-judul`}
					name="title"
					required
					maxlength={120}
					class="h-11"
					placeholder={canva ? 'Promo akhir tahun' : 'Poster promo dari Figma'}
				/>
			</Field>
			{#if !canva}
				<Field
					label="Tautan frame Figma"
					id="figma-tautan"
					hint="Di Figma, klik kanan frame lalu pilih Copy link to selection."
				>
					<Input
						id="figma-tautan"
						name="url"
						type="url"
						required
						class="h-11"
						placeholder="https://www.figma.com/design/…?node-id=1-2"
						aria-describedby="figma-tautan-hint"
					/>
				</Field>
			{/if}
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
					disabled={busy}
					onclick={() => {
						open = false;
					}}
				>
					Batal
				</Button>
				<Button type="submit" class="h-11" disabled={busy}>
					{busy
						? canva
							? 'Membuat di Canva…'
							: 'Mengimpor dari Figma…'
						: canva
							? 'Buat di Canva'
							: 'Impor dari Figma'}
				</Button>
			</div>
		</form>
	</Dialog.Content>
</Dialog.Root>
