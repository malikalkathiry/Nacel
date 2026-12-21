const pairView = document.getElementById('pairView');
const connectedView = document.getElementById('connectedView');
const serverUrlInput = document.getElementById('serverUrl');
const pairCodeInput = document.getElementById('pairCode');
const pairBtn = document.getElementById('pairBtn');
const pairError = document.getElementById('pairError');
const channelTitle = document.getElementById('channelTitle');
const channelMeta = document.getElementById('channelMeta');
const syncStatus = document.getElementById('syncStatus');
const loginBtn = document.getElementById('loginBtn');
const syncBtn = document.getElementById('syncBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const connError = document.getElementById('connError');

function showError(el, msg) {
	if (!msg) {
		el.hidden = true;
		el.textContent = '';
	} else {
		el.hidden = false;
		el.textContent = msg;
	}
}

async function render() {
	const { companionConfig, companionStatus } = await chrome.storage.local.get([
		'companionConfig',
		'companionStatus'
	]);
	if (!companionConfig?.token) {
		pairView.hidden = false;
		connectedView.hidden = true;
		if (companionConfig?.url) serverUrlInput.value = companionConfig.url;
		return;
	}

	pairView.hidden = true;
	connectedView.hidden = false;
	channelTitle.textContent = `${companionConfig.platform.toUpperCase()} · ${companionConfig.handle}`;
	channelMeta.textContent = companionConfig.url;
	syncStatus.textContent = companionStatus?.message
		? `${companionStatus.message} (${new Date(companionStatus.updatedAt).toLocaleTimeString('id-ID')})`
		: 'Terhubung · sinkronisasi otomatis setiap 2 menit.';
}

pairBtn.addEventListener('click', async () => {
	showError(pairError, '');
	const url = serverUrlInput.value.trim().replace(/\/+$/, '');
	const code = pairCodeInput.value.trim();
	if (!url || !code) {
		showError(pairError, 'Alamat server dan kode pairing wajib diisi.');
		return;
	}

	pairBtn.disabled = true;
	pairBtn.textContent = 'Menghubungkan...';
	try {
		const res = await fetch(`${url}/api/pendamping/pairing`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${code}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({ label: 'Ekstensi Browser Chrome/Brave' })
		});
		const json = await res.json().catch(() => ({}));
		if (!res.ok || !json.ok) {
			showError(pairError, json.error || `Gagal pairing (${res.status}).`);
			return;
		}
		await chrome.storage.local.set({
			companionConfig: {
				url,
				token: json.token,
				channelId: json.channelId,
				platform: json.platform,
				handle: json.handle
			},
			companionStatus: {
				state: 'ok',
				message: 'Berhasil terhubung.',
				updatedAt: new Date().toISOString()
			}
		});
		pairCodeInput.value = '';
		await render();
	} catch (err) {
		showError(pairError, err instanceof Error ? err.message : 'Gagal menghubungi server.');
	} finally {
		pairBtn.disabled = false;
		pairBtn.textContent = 'Hubungkan Browser';
	}
});

loginBtn.addEventListener('click', async () => {
	const { companionConfig } = await chrome.storage.local.get('companionConfig');
	if (!companionConfig?.platform) return;
	await chrome.runtime.sendMessage({ type: 'OPEN_LOGIN', platform: companionConfig.platform });
});

syncBtn.addEventListener('click', async () => {
	showError(connError, '');
	syncBtn.disabled = true;
	syncBtn.textContent = 'Menyinkronkan...';
	try {
		const res = await chrome.runtime.sendMessage({ type: 'SYNC_NOW' });
		if (res && !res.ok && res.error) showError(connError, res.error);
		await render();
	} finally {
		syncBtn.disabled = false;
		syncBtn.textContent = 'Sinkronkan Sekarang';
	}
});

disconnectBtn.addEventListener('click', async () => {
	await chrome.storage.local.remove(['companionConfig', 'companionStatus']);
	showError(connError, '');
	await render();
});

void render();
