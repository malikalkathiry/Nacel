<script lang="ts">
	import { enhance } from '$app/forms';
	import Logo from '#lib/components/brand/Logo.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
	let pending = $state(false);
</script>

<svelte:head>
	<title>Masuk · Nacel</title>
</svelte:head>

<main class="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-6">
	<div class="flex items-center gap-3">
		<Logo size={36} />
		<h1 class="text-xl font-semibold">Masuk ke Nacel</h1>
	</div>

	<form
		method="POST"
		class="flex flex-col gap-4"
		use:enhance={() => {
			pending = true;
			return async ({ update }) => {
				await update();
				pending = false;
			};
		}}
	>
		<label class="flex flex-col gap-1.5 text-sm font-medium">
			Email
			<input
				name="email"
				type="email"
				autocomplete="username"
				required
				class="h-11 rounded-md border bg-card px-3 text-base"
			/>
		</label>
		<label class="flex flex-col gap-1.5 text-sm font-medium">
			Kata sandi
			<input
				name="password"
				type="password"
				autocomplete="current-password"
				required
				class="h-11 rounded-md border bg-card px-3 text-base"
			/>
		</label>
		{#if form?.message}
			<p class="text-sm text-destructive" role="alert">{form.message}</p>
		{/if}
		<Button type="submit" class="h-11" disabled={pending}>Masuk</Button>
	</form>

	<p class="text-sm text-muted-foreground">
		Juri atau pemilih demo: pindai kode QR demo, atau pakai email dan kata sandi demo di README.
	</p>
</main>
