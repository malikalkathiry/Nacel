<script lang="ts">
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { BROWSER_EXPERIMENT_WARNING } from '#lib/medsos/browser.js';
	import { COMPANION_EXPERIMENT_WARNING } from '#lib/medsos/companion.js';
	import {
		socialOAuthPlatforms,
		socialPlatformLabels,
		type SocialOAuthPlatform,
		type SocialPlatform
	} from '#lib/medsos/posts.js';

	let {
		open = $bindable(false),
		selectedPlatform = $bindable<SocialPlatform>('instagram'),
		channelId = $bindable<string | null>(null),
		handleValue = $bindable(''),
		displayNameValue = $bindable(''),
		enabled = true
	}: {
		open?: boolean;
		selectedPlatform?: SocialPlatform;
		channelId?: string | null;
		handleValue?: string;
		displayNameValue?: string;
		enabled?: boolean;
	} = $props();

	let uploadToServer = $state(false);
	const platforms: SocialOAuthPlatform[] = ['instagram', 'facebook', 'tiktok'];
	const activePlatform = $derived<SocialOAuthPlatform>(
		(socialOAuthPlatforms as readonly string[]).includes(selectedPlatform)
			? (selectedPlatform as SocialOAuthPlatform)
			: 'instagram'
	);
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="md:max-w-lg">
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title>Sambung pendamping lokal (Eksperimen)</Dialog.Title>
			<Dialog.Description>
				Login dilakukan langsung di browser profil khusus Nacel pada komputer Anda (terpisah dari
				Chrome harian). Sesi tetap tersimpan di komputer Anda tanpa mengirim cookie atau kata sandi
				ke server.
			</Dialog.Description>
		</Dialog.Header>

		<div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-5">
			<div
				class="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-relaxed text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
				role="note"
			>
				<p class="font-semibold">Peringatan Eksperimen</p>
				<p class="mt-1">
					{uploadToServer ? BROWSER_EXPERIMENT_WARNING : COMPANION_EXPERIMENT_WARNING}
				</p>
			</div>

			{#if !enabled}
				<p class="rounded-lg border px-3 py-2 text-xs text-muted-foreground">
					Fitur eksperimen browser sedang dimatikan oleh server (`MEDSOS_BROWSER_ENABLED=false`).
				</p>
				<div class="flex justify-end">
					<Button
						type="button"
						variant="outline"
						onclick={() => {
							open = false;
						}}
					>
						Tutup
					</Button>
				</div>
			{:else}
				<ActionForm
					action="?/startBrowserConnect"
					submitLabel="Buat kode sambung sekali pakai"
					oncancel={() => {
						open = false;
					}}
					onsuccess={() => {
						open = false;
					}}
					footerClass="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"
					class="flex flex-col gap-3"
				>
					{#snippet fields()}
						<input
							type="hidden"
							name="connectMode"
							value={uploadToServer ? 'upload' : 'companion'}
						/>
						{#if channelId}
							<input type="hidden" name="channelId" value={channelId} />
							<input type="hidden" name="platform" value={activePlatform} />
						{/if}
						<Field label="Platform" id="browser-platform">
							<Select
								id="browser-platform"
								name={channelId ? 'platformDisplay' : 'platform'}
								value={activePlatform}
								disabled={Boolean(channelId)}
							>
								{#each platforms as p (p)}
									<option value={p}>{socialPlatformLabels[p]}</option>
								{/each}
							</Select>
						</Field>
						<Field
							label="Username / handle akun"
							id="browser-handle"
							hint="Contoh: @toko.kopi (tanpa memasukkan kata sandi di sini)."
						>
							<Input
								id="browser-handle"
								name="handle"
								value={handleValue}
								required
								maxlength={120}
								placeholder="@toko.anda"
							/>
						</Field>
						<Field label="Nama tampilan (opsional)" id="browser-display-name">
							<Input
								id="browser-display-name"
								name="displayName"
								value={displayNameValue}
								maxlength={80}
								placeholder="Toko Kopi Utama"
							/>
						</Field>
						<label
							class="flex cursor-pointer items-start gap-2.5 rounded-lg border border-dashed p-3 text-xs text-muted-foreground"
						>
							<input type="checkbox" bind:checked={uploadToServer} class="mt-0.5 size-4 shrink-0" />
							<span>
								Mode lanjutan F: unggah cookie sesi terenkripsi ke server (tidak disarankan bila
								server memblokir Chromium atau IP datacenter).
							</span>
						</label>
					{/snippet}
				</ActionForm>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
