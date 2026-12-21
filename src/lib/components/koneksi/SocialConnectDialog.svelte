<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { socialPlatformLabels, socialPlatforms, type SocialPlatform } from '#lib/medsos/posts.js';

	type OAuthProvider = {
		platform: SocialPlatform;
		label: string;
		oauthSupported: boolean;
		configured: boolean;
		sandbox: boolean;
	};

	let {
		open = $bindable(false),
		selectedPlatform = $bindable<SocialPlatform>('instagram'),
		providers,
		errorMessage = null
	}: {
		open?: boolean;
		selectedPlatform?: SocialPlatform;
		providers: OAuthProvider[];
		errorMessage?: string | null;
	} = $props();

	const activeProvider = $derived(
		providers.find((p) => p.platform === selectedPlatform) ?? {
			platform: selectedPlatform,
			label: socialPlatformLabels[selectedPlatform],
			oauthSupported: false,
			configured: false,
			sandbox: true
		}
	);
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="md:max-w-xl">
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title>Sambungkan media sosial</Dialog.Title>
			<Dialog.Description>
				Otorisasi langsung lewat halaman resmi Meta atau TikTok (OAuth 2.0 + PKCE). Kata sandi tidak
				pernah disimpan di Nacel.
			</Dialog.Description>
		</Dialog.Header>

		<div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-5">
			{#if errorMessage}
				<p
					class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
					role="alert"
				>
					{errorMessage}
				</p>
			{/if}

			<div class="flex flex-col gap-3">
				<div class="flex flex-wrap gap-1.5" role="group" aria-label="Pilih platform">
					{#each socialPlatforms as p (p)}
						<Button
							type="button"
							size="sm"
							variant={selectedPlatform === p ? 'default' : 'outline'}
							class="h-9"
							onclick={() => {
								selectedPlatform = p;
							}}
						>
							{socialPlatformLabels[p]}
						</Button>
					{/each}
				</div>

				<div class="flex flex-col gap-3 rounded-xl border bg-card p-4">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col">
							<span class="font-medium">{activeProvider.label} · OAuth 2.0 + PKCE</span>
							<span class="text-xs text-muted-foreground">
								Tanpa input nama atau token manual. Token disimpan terenkripsi di brankas.
							</span>
						</div>
						{#if !activeProvider.oauthSupported}
							<span
								class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
							>
								Belum tersedia
							</span>
						{:else if activeProvider.sandbox}
							<span
								class="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200"
							>
								Sandbox · Draf-saja
							</span>
						{:else}
							<span
								class="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
							>
								Siap · Hanya draf
							</span>
						{/if}
					</div>

					<div class="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
						Hanya membaca profil atau daftar Page dan mengaktifkan kanal untuk jadwal internal.
						Tidak menerbitkan posting keluar otomatis tanpa persetujuan R2.
					</div>

					{#if !activeProvider.oauthSupported}
						<p class="text-xs text-muted-foreground">
							Integrasi OAuth {activeProvider.label} belum dibuka. Gunakan Facebook, Instagram, atau TikTok.
						</p>
					{:else if !activeProvider.configured}
						<p class="text-xs text-muted-foreground">
							Mode Sandbox aktif: kredensial OAuth server untuk {activeProvider.label} belum diisi di
							lingkungan deploy.
						</p>
						<Button type="button" variant="outline" class="h-11 w-full" disabled>
							Sambungkan {activeProvider.label} via OAuth
						</Button>
					{:else}
						<form method="POST" action="?/startOAuth">
							<input type="hidden" name="platform" value={activeProvider.platform} />
							<Button type="submit" class="h-11 w-full">
								Lanjutkan otorisasi {activeProvider.label}
							</Button>
						</form>
					{/if}
				</div>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
