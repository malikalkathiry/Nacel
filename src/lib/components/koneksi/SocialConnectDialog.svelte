<script lang="ts">
	import { enhance } from '$app/forms';
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import Globe from '@lucide/svelte/icons/globe';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import Terminal from '@lucide/svelte/icons/terminal';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatDateTime } from '#lib/format.js';
	import { socialPlatformLabels, socialPlatforms, type SocialPlatform } from '#lib/medsos/posts.js';

	type OAuthProvider = {
		platform: SocialPlatform;
		label: string;
		oauthSupported: boolean;
		configured: boolean;
		sandbox: boolean;
	};

	type McpTokenSummary = {
		id: string;
		label: string;
		scope: string;
		tokenPrefix: string;
		lastUsedAt: Date | string | null;
		revokedAt: Date | string | null;
		expiresAt: Date | string;
		createdAt: Date | string;
	};

	let {
		open = $bindable(false),
		selectedPlatform = $bindable<SocialPlatform>('instagram'),
		selectedMode = $bindable<'oauth' | 'mcp'>('oauth'),
		providers,
		mcpTokens,
		createdToken = null,
		createdTokenLabel = null,
		createdTokenScope = null,
		errorMessage = null
	}: {
		open?: boolean;
		selectedPlatform?: SocialPlatform;
		selectedMode?: 'oauth' | 'mcp';
		providers: OAuthProvider[];
		mcpTokens: McpTokenSummary[];
		createdToken?: string | null;
		createdTokenLabel?: string | null;
		createdTokenScope?: string | null;
		errorMessage?: string | null;
	} = $props();

	let copied = $state(false);
	let mcpLabel = $state('');
	let mcpScope = $state<'read' | 'propose'>('read');
	let submittingMcp = $state(false);

	const activeProvider = $derived(
		providers.find((p) => p.platform === selectedPlatform) ?? {
			platform: selectedPlatform,
			label: socialPlatformLabels[selectedPlatform],
			oauthSupported: false,
			configured: false,
			sandbox: true
		}
	);
	const activeTokens = $derived(mcpTokens.filter((t) => !t.revokedAt));

	$effect(() => {
		if (createdToken) {
			selectedMode = 'mcp';
		}
	});

	async function copyToken() {
		if (!createdToken) return;
		try {
			await navigator.clipboard.writeText(createdToken);
			copied = true;
			setTimeout(() => {
				copied = false;
			}, 2000);
		} catch {
			copied = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="md:max-w-xl">
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title>Cara menyambungkan</Dialog.Title>
			<Dialog.Description>
				Pilih jalur resmi platform (OAuth 2.0 + PKCE) atau hubungkan klien MCP eksternal ke
				workspace ini.
			</Dialog.Description>
		</Dialog.Header>

		<div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-5">
			<div class="grid grid-cols-2 gap-2 rounded-lg bg-muted p-1" role="tablist">
				<button
					type="button"
					role="tab"
					aria-selected={selectedMode === 'oauth'}
					class={[
						'flex min-h-10 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium',
						selectedMode === 'oauth' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground'
					]}
					onclick={() => {
						selectedMode = 'oauth';
					}}
				>
					<Globe class="size-3.5" /> API resmi (OAuth)
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={selectedMode === 'mcp'}
					class={[
						'flex min-h-10 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium',
						selectedMode === 'mcp' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground'
					]}
					onclick={() => {
						selectedMode = 'mcp';
					}}
				>
					<Terminal class="size-3.5" /> MCP ke webapp ({activeTokens.length})
				</button>
			</div>

			{#if errorMessage}
				<p
					class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
					role="alert"
				>
					{errorMessage}
				</p>
			{/if}

			{#if selectedMode === 'oauth'}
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
									Tanpa input nama/token manual. Token disimpan terenkripsi di brankas.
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
								Integrasi OAuth {activeProvider.label} belum dibuka. Gunakan Facebook, Instagram, atau
								TikTok.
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
			{:else}
				<div class="flex flex-col gap-3">
					<div class="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
						<p class="font-medium text-foreground">Endpoint MCP: POST /api/mcp (Bearer token)</p>
						<p class="mt-1">
							Token hanya untuk workspace ini. Scope <span class="font-medium">propose</span> tetap mengirim
							perubahan berdampak (R2) ke Persetujuan.
						</p>
					</div>

					{#if createdToken}
						<div
							class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
							role="status"
						>
							<div class="flex items-center gap-1.5 font-medium">
								<KeyRound class="size-4 shrink-0" />
								<span>
									Token "{createdTokenLabel}" ({createdTokenScope}) — salin sekarang, hanya tampil
									sekali
								</span>
							</div>
							<div class="flex items-center gap-2">
								<code
									class="min-w-0 flex-1 overflow-x-auto rounded border bg-background px-2 py-1.5 font-mono text-xs text-foreground"
								>
									{createdToken}
								</code>
								<Button type="button" size="sm" variant="outline" class="h-9" onclick={copyToken}>
									{#if copied}
										<Check class="size-3.5" /> Tersalin
									{:else}
										<Copy class="size-3.5" /> Salin
									{/if}
								</Button>
							</div>
						</div>
					{/if}

					<form
						method="POST"
						action="?/createMcpToken"
						class="flex flex-col gap-3 rounded-xl border bg-card p-4"
						use:enhance={() => {
							submittingMcp = true;
							return async ({ update }) => {
								submittingMcp = false;
								await update();
								mcpLabel = '';
							};
						}}
					>
						<Field label="Nama klien / perangkat" id="mcp-label">
							<Input
								id="mcp-label"
								name="label"
								bind:value={mcpLabel}
								maxlength={80}
								required
								placeholder="Claude Desktop Toko"
								class="h-11 text-base md:text-sm"
							/>
						</Field>
						<Field label="Cakupan izin" id="mcp-scope">
							<Select id="mcp-scope" name="scope" bind:value={mcpScope}>
								<option value="read">Hanya baca (read)</option>
								<option value="propose">Baca + ajukan usulan (propose · tetap lewat R2)</option>
							</Select>
						</Field>
						<div class="flex items-start gap-2 text-xs text-muted-foreground">
							<ShieldAlert class="mt-0.5 size-4 shrink-0" />
							<span>
								Pembuatan token dicatat di Audit. Hanya hash SHA-256 yang disimpan di server.
							</span>
						</div>
						<Button type="submit" class="h-11 w-full" disabled={submittingMcp}>
							{submittingMcp ? 'Membuat token…' : 'Buat token MCP'}
						</Button>
					</form>

					{#if mcpTokens.length > 0}
						<div class="flex flex-col gap-2">
							<span class="text-xs font-medium text-muted-foreground">Token MCP workspace</span>
							<ul class="flex flex-col gap-2">
								{#each mcpTokens as tok (tok.id)}
									<li
										class="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs"
									>
										<div class="min-w-0 flex-1">
											<p class="truncate font-medium">
												{tok.label} · <code>{tok.tokenPrefix}…</code>
											</p>
											<p class="text-muted-foreground">
												{tok.scope} ·
												{tok.revokedAt
													? `Dicabut ${formatDateTime(tok.revokedAt)}`
													: `Berlaku s.d. ${formatDateTime(tok.expiresAt)}`}
											</p>
										</div>
										{#if !tok.revokedAt}
											<form method="POST" action="?/revokeMcpToken" use:enhance>
												<input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} />
												<input type="hidden" name="tokenId" value={tok.id} />
												<Button type="submit" size="sm" variant="destructive" class="h-9">
													Cabut
												</Button>
											</form>
										{/if}
									</li>
								{/each}
							</ul>
						</div>
					{/if}
				</div>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
