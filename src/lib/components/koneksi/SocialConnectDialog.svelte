<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import {
		socialOAuthPlatforms,
		socialPlatformLabels,
		type SocialChannelStatus,
		type SocialOAuthPlatform,
		type SocialPlatform
	} from '#lib/medsos/posts.js';

	type OAuthProvider = {
		platform: SocialPlatform;
		label: string;
		oauthSupported: boolean;
		configured: boolean;
		sandbox: boolean;
		backend: 'langsung' | 'composio' | 'zernio' | null;
	};

	type ChannelStatusSummary = {
		platform: SocialPlatform;
		status: SocialChannelStatus;
	};

	let {
		open = $bindable(false),
		selectedPlatform = $bindable<SocialPlatform>('instagram'),
		providers,
		channels = [],
		errorMessage = null
	}: {
		open?: boolean;
		selectedPlatform?: SocialPlatform;
		providers: OAuthProvider[];
		channels?: ChannelStatusSummary[];
		errorMessage?: string | null;
	} = $props();

	const dialogPlatforms: SocialOAuthPlatform[] = ['instagram', 'threads', 'facebook', 'tiktok'];

	const platformRequirements: Record<SocialOAuthPlatform, string> = {
		instagram:
			'Wajib akun Instagram Kreator atau Bisnis (akun profesional, bukan akun pribadi). Tidak memerlukan Facebook Page.',
		threads: 'Masuk dengan akun Threads-mu.',
		facebook: 'Masuk memakai akun Facebook yang menjadi pengelola (admin) Facebook Page tokomu.',
		tiktok:
			'Masuk memakai akun TikTok Bisnis atau Kreator yang ingin kamu pakai untuk jadwal posting.'
	};

	const activePlatform = $derived<SocialOAuthPlatform>(
		(socialOAuthPlatforms as readonly string[]).includes(selectedPlatform)
			? selectedPlatform
			: 'instagram'
	);

	const activeProvider = $derived(
		providers.find((p) => p.platform === activePlatform) ?? {
			platform: activePlatform,
			label: socialPlatformLabels[activePlatform],
			oauthSupported: true,
			configured: false,
			sandbox: true,
			backend: null
		}
	);

	const connectionNote = $derived(
		activeProvider.backend === 'composio'
			? 'Login lewat Composio · token akses dipegang Composio, Nacel hanya menyimpan referensi akun'
			: activeProvider.backend === 'zernio'
				? 'Login lewat Zernio · token akses dipegang Zernio, Nacel hanya menyimpan referensi akun'
				: activePlatform === 'instagram'
					? 'Otorisasi resmi Business Login for Instagram (OAuth 2.0) · token tersimpan terenkripsi di brankas'
					: activePlatform === 'threads'
						? 'Otorisasi resmi Threads API (OAuth 2.0) · token tersimpan terenkripsi di brankas'
						: 'Otorisasi resmi OAuth 2.0 + PKCE · token tersimpan terenkripsi di brankas'
	);

	const platformChannels = $derived(channels.filter((c) => c.platform === activePlatform));
	const activeCount = $derived(platformChannels.filter((c) => c.status === 'aktif').length);
	const reconnectCount = $derived(
		platformChannels.filter((c) => c.status === 'perlu_sambung_ulang').length
	);
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="md:max-w-xl">
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title>Sambungkan media sosial</Dialog.Title>
			<Dialog.Description>
				Login dilakukan di halaman resmi platform. Kata sandi tidak pernah disimpan di Nacel.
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
				<div
					class="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
					role="group"
					aria-label="Pilih platform"
				>
					{#each dialogPlatforms as p (p)}
						<Button
							type="button"
							size="sm"
							variant={activePlatform === p ? 'default' : 'outline'}
							class="h-11"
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
							<span class="font-medium">{activeProvider.label}</span>
							<span class="text-xs text-muted-foreground">
								{connectionNote}
							</span>
						</div>
						{#if activeCount > 0}
							<span
								class="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
							>
								Aktif ({activeCount})
							</span>
						{:else if reconnectCount > 0}
							<span
								class="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200"
							>
								Perlu sambung ulang
							</span>
						{:else}
							<span
								class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
							>
								Siap disambungkan
							</span>
						{/if}
					</div>

					<div
						class="rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground"
					>
						<p class="font-medium text-foreground">Syarat akun {activeProvider.label}:</p>
						<p class="mt-1">{platformRequirements[activePlatform]}</p>
						<p class="mt-2">
							Kata sandi media sosial tidak disimpan di Nacel. Penjadwalan dan penerbitan posting
							selalu menunggu persetujuanmu. Daftar izin yang diminta tampil di halaman login
							sebelum kamu menyetujuinya.
						</p>
					</div>

					{#if !activeProvider.configured}
						<p class="text-xs text-muted-foreground">
							Belum disiapkan: sambungan {activeProvider.label} belum diatur di server.
						</p>
						<Button type="button" variant="outline" class="h-11 w-full" disabled>
							Sambungkan {activeProvider.label}
						</Button>
					{:else}
						<form
							method="POST"
							action="?/startOAuth"
							use:enhance={() => {
								return async ({ result, update }) => {
									if (result.type === 'success' && typeof result.data?.authUrl === 'string') {
										window.location.assign(result.data.authUrl);
										return;
									}
									await update();
								};
							}}
						>
							<input type="hidden" name="platform" value={activeProvider.platform} />
							<Button type="submit" class="h-11 w-full">
								{reconnectCount > 0 && activeCount === 0
									? `Sambung ulang ${activeProvider.label}`
									: `Sambungkan ${activeProvider.label}`}
							</Button>
						</form>
					{/if}
				</div>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
