<script lang="ts">
	import { resolve } from '$app/paths';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import {
		channelMonitoringCapabilities,
		socialChannelStatusClasses,
		socialChannelStatusLabels,
		socialPlatformLabels,
		type SocialChannelStatus,
		type SocialPlatform
	} from '#lib/medsos/posts.js';

	type ChannelMonitoringItem = {
		id: string;
		platform: SocialPlatform;
		displayName: string;
		handle: string;
		status: SocialChannelStatus;
		connectionMode?: 'oauth' | 'browser_eksperimen';
		oauthScopes: string | null;
		hasOAuthToken: boolean;
		hasBrowserSession?: boolean;
		hasCompanionToken?: boolean;
		monitorComments: boolean;
		monitorMentions: boolean;
		monitorWeeklyInsights: boolean;
		allowSchedulePosts: boolean;
	};

	type OAuthProvider = {
		platform: SocialPlatform;
		label: string;
		oauthSupported: boolean;
		configured: boolean;
		sandbox: boolean;
	};

	let {
		channel,
		providers,
		action = '?/updateMonitoring',
		onReconnect
	}: {
		channel: ChannelMonitoringItem;
		providers: OAuthProvider[];
		action?: string;
		onReconnect?: (platform: SocialPlatform) => void;
	} = $props();

	let open = $state(false);

	const caps = $derived(channelMonitoringCapabilities(channel));
	const provider = $derived(
		providers.find((p) => p.platform === channel.platform) ?? {
			platform: channel.platform,
			label: socialPlatformLabels[channel.platform],
			oauthSupported: false,
			configured: false,
			sandbox: true
		}
	);
	const isBrowserMode = $derived(channel.connectionMode === 'browser_eksperimen');
	const canStartOAuth = $derived(!isBrowserMode && provider.oauthSupported && provider.configured);

	const monitoringItems = $derived([
		{
			key: 'monitorComments' as const,
			label: 'Pantau komentar baru',
			checked: channel.monitorComments,
			cap: caps.comments
		},
		{
			key: 'monitorMentions' as const,
			label: 'Pantau mention',
			checked: channel.monitorMentions,
			cap: caps.mentions
		},
		{
			key: 'monitorWeeklyInsights' as const,
			label: 'Pantau insight mingguan',
			checked: channel.monitorWeeklyInsights,
			cap: caps.weeklyInsights
		}
	]);

	const availableMonitoring = $derived(monitoringItems.filter((item) => item.cap.available));
	const unavailableMonitoring = $derived(monitoringItems.filter((item) => !item.cap.available));
</script>

<Button
	type="button"
	size="sm"
	variant="outline"
	class="h-9"
	onclick={() => {
		open = true;
	}}
>
	<SlidersHorizontal class="size-3.5" /> Atur pantauan
</Button>

<Dialog.Root bind:open>
	<Dialog.Content class="md:max-w-lg">
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title>Atur pantauan · {channel.displayName}</Dialog.Title>
			<Dialog.Description>
				{socialPlatformLabels[channel.platform]} · {channel.handle}
			</Dialog.Description>
		</Dialog.Header>

		<div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-5">
			<div
				class="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 p-3 text-xs"
			>
				<span class="text-muted-foreground">
					{#if isBrowserMode}
						Mode eksperimen browser ·
						<span class="font-medium text-foreground">
							{channel.hasCompanionToken
								? 'pendamping lokal terhubung (belum terbukti terhadap Instagram sungguhan)'
								: channel.hasBrowserSession
									? 'sesi terenkripsi tersimpan (belum terbukti terhadap Instagram sungguhan)'
									: 'belum ada pendamping atau sesi tersimpan'}
						</span>
					{:else}
						Izin OAuth tercatat:
						<span class="font-medium text-foreground">
							{channel.oauthScopes ? channel.oauthScopes : 'Belum ada izin OAuth'}
						</span>
					{/if}
				</span>
				<span
					class="rounded-full px-2 py-0.5 font-medium {socialChannelStatusClasses[channel.status]}"
				>
					{socialChannelStatusLabels[channel.status]}
				</span>
			</div>

			<ActionForm
				{action}
				submitLabel="Simpan pengaturan"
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
					<input type="hidden" name="channelId" value={channel.id} />

					{#if availableMonitoring.length > 0}
						<fieldset class="flex flex-col gap-2">
							<legend class="text-xs font-medium text-muted-foreground">
								Pantauan tersedia untuk izin kanal ini
							</legend>
							{#each availableMonitoring as item (item.key)}
								<label
									class="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 text-sm"
								>
									<span>{item.label}</span>
									<input
										type="checkbox"
										name={item.key}
										value="true"
										checked={item.checked}
										class="size-4"
									/>
								</label>
							{/each}
						</fieldset>
					{/if}

					<label
						class="flex min-h-11 cursor-pointer items-start justify-between gap-3 rounded-lg border p-3 text-sm"
					>
						<span class="flex flex-col gap-0.5">
							<span class="font-medium">Izinkan penjadwalan posting</span>
							<span class="text-xs text-muted-foreground">
								Setiap penjadwalan ke luar tetap selalu melewati persetujuan Anda.
							</span>
						</span>
						<input
							type="checkbox"
							name="allowSchedulePosts"
							value="true"
							checked={channel.allowSchedulePosts}
							class="mt-0.5 size-4 shrink-0"
						/>
					</label>
				{/snippet}
			</ActionForm>

			{#if unavailableMonitoring.length > 0}
				<div class="flex flex-col gap-2 border-t pt-3">
					<span class="text-xs font-medium text-muted-foreground">
						Pantauan belum aktif (butuh izin tambahan)
					</span>
					<ul class="flex flex-col gap-2">
						{#each unavailableMonitoring as item (item.key)}
							<li
								class="flex flex-col gap-2 rounded-lg border border-dashed bg-muted/20 p-3 text-xs opacity-85"
							>
								<div class="flex items-center justify-between gap-2">
									<span class="font-medium text-foreground">{item.label}</span>
									<span class="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
										Butuh izin tambahan
									</span>
								</div>
								<p class="text-muted-foreground">
									{item.cap.reason ?? 'Butuh izin tambahan'}
								</p>
							</li>
						{/each}
					</ul>

					{#if isBrowserMode}
						<Button
							href={`${resolve('/(app)/koneksi')}#medsos-eksperimen`}
							variant="outline"
							size="sm"
							class="h-11 w-full"
						>
							Sambungkan ulang di Koneksi (Eksperimen)
						</Button>
					{:else if canStartOAuth}
						<form method="POST" action={`${resolve('/(app)/koneksi')}?/startOAuth`}>
							<input type="hidden" name="platform" value={channel.platform} />
							<input type="hidden" name="channelId" value={channel.id} />
							<input type="hidden" name="scopePreset" value="monitoring" />
							<Button type="submit" variant="outline" size="sm" class="h-11 w-full">
								Sambung ulang untuk izin ini
							</Button>
						</form>
					{:else if onReconnect}
						<Button
							type="button"
							variant="outline"
							size="sm"
							class="h-11 w-full"
							onclick={() => {
								open = false;
								onReconnect(channel.platform);
							}}
						>
							Sambung ulang untuk izin ini
						</Button>
					{:else}
						<Button
							href={`${resolve('/(app)/koneksi')}#media-sosial`}
							variant="outline"
							size="sm"
							class="h-11 w-full"
						>
							Sambung ulang untuk izin ini
						</Button>
					{/if}
				</div>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
