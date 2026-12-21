const ALARM_NAME = 'nacel-companion-poll';

const LOGIN_URLS = {
	instagram: 'https://www.instagram.com/accounts/login/',
	facebook: 'https://www.facebook.com/login/',
	threads: 'https://www.threads.net/login',
	tiktok: 'https://www.tiktok.com/login'
};

async function getConfig() {
	const { companionConfig } = await chrome.storage.local.get('companionConfig');
	return companionConfig ?? null;
}

async function setStatus(patch) {
	const { companionStatus } = await chrome.storage.local.get('companionStatus');
	await chrome.storage.local.set({
		companionStatus: {
			...(companionStatus ?? {}),
			...patch,
			updatedAt: new Date().toISOString()
		}
	});
}

function waitForTabLoad(tabId, timeoutMs = 25000) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			chrome.tabs.onUpdated.removeListener(onUpdated);
			reject(new Error('Waktu muat halaman habis.'));
		}, timeoutMs);

		function onUpdated(id, info) {
			if (id === tabId && info.status === 'complete') {
				clearTimeout(timer);
				chrome.tabs.onUpdated.removeListener(onUpdated);
				resolve();
			}
		}

		chrome.tabs.onUpdated.addListener(onUpdated);
	});
}

function probeDomInPage() {
	const parseIntAttr = (value) => {
		if (!value) return null;
		const n = Number(value.replace(/[^\d]/g, ''));
		return Number.isInteger(n) && n >= 0 ? n : null;
	};

	const currentUrl = location.href.toLowerCase();
	const checkpointEl = document.querySelector(
		'[data-checkpoint], #checkpoint_challenge, input[name="verification_code"], iframe[src*="captcha"]'
	);
	if (
		checkpointEl ||
		currentUrl.includes('/challenge') ||
		currentUrl.includes('/checkpoint')
	) {
		return {
			outcome: 'checkpoint',
			reason: (
				checkpointEl?.getAttribute('data-checkpoint-reason') ??
				'Platform meminta verifikasi atau checkpoint keamanan. Buka tab platform untuk verifikasi.'
			).slice(0, 300)
		};
	}

	const loginForm = document.querySelector('form[action*="login"], input[name="password"]');
	if (loginForm || currentUrl.includes('/accounts/login') || currentUrl.endsWith('/login')) {
		return {
			outcome: 'login_required',
			reason: 'Belum login di browser ini. Klik "Buka Halaman Login" lalu masuk ke akun Anda.'
		};
	}

	const profileEl = document.querySelector('[data-profile-handle]');
	const followersEl = document.querySelector('[data-followers]');
	const postsEl = document.querySelector('[data-posts]');
	const commentEls = [...document.querySelectorAll('[data-browser-comment]')].slice(0, 20);
	const mentionEls = [...document.querySelectorAll('[data-browser-mention]')].slice(0, 20);

	return {
		outcome: 'ok',
		snapshot: {
			capturedAt: new Date().toISOString(),
			source: 'browser_eksperimen',
			profileHandle: profileEl?.getAttribute('data-profile-handle')?.slice(0, 120) ?? null,
			followerCount: parseIntAttr(followersEl?.getAttribute('data-followers') ?? null),
			postCount: parseIntAttr(postsEl?.getAttribute('data-posts') ?? null),
			comments: commentEls.map((el) => ({
				author: (el.getAttribute('data-author') ?? 'anonim').slice(0, 120),
				text: (el.textContent ?? '').trim().slice(0, 500)
			})),
			mentions: mentionEls.map((el) => ({
				author: (el.getAttribute('data-author') ?? 'anonim').slice(0, 120),
				text: (el.textContent ?? '').trim().slice(0, 500)
			}))
		}
	};
}

async function runSyncOnce() {
	const cfg = await getConfig();
	if (!cfg?.url || !cfg?.token) {
		await setStatus({ state: 'idle', message: 'Belum terhubung.' });
		return { ok: false, error: 'Belum terhubung.' };
	}

	try {
		const taskRes = await fetch(`${cfg.url}/api/pendamping/tugas`, {
			headers: { Authorization: `Bearer ${cfg.token}` }
		});
		const taskJson = await taskRes.json().catch(() => ({}));
		if (!taskRes.ok || !taskJson.ok) {
			const msg = taskJson.error || `Gagal cek tugas (${taskRes.status})`;
			await setStatus({ state: 'error', message: msg });
			return { ok: false, error: msg };
		}

		if (!taskJson.due || !taskJson.task?.targetUrl) {
			await setStatus({
				state: 'ok',
				message: 'Terhubung · belum ada jadwal baca baru.'
			});
			return { ok: true, due: false };
		}

		const tab = await chrome.tabs.create({ url: taskJson.task.targetUrl, active: false });
		let observation;
		try {
			await waitForTabLoad(tab.id);
			await new Promise((r) => setTimeout(r, 1500));
			const [{ result }] = await chrome.scripting.executeScript({
				target: { tabId: tab.id },
				func: probeDomInPage
			});
			observation = result;
		} finally {
			if (tab.id) {
				chrome.tabs.remove(tab.id).catch(() => {});
			}
		}

		const body = {
			channelId: taskJson.task.channelId,
			outcome: observation.outcome,
			...(observation.outcome === 'ok'
				? { snapshot: observation.snapshot }
				: { reason: observation.reason })
		};

		const postRes = await fetch(`${cfg.url}/api/pendamping/hasil`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${cfg.token}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify(body)
		});
		const postJson = await postRes.json().catch(() => ({}));
		if (!postRes.ok || !postJson.ok) {
			const msg = postJson.error || `Gagal kirim hasil (${postRes.status})`;
			await setStatus({ state: 'error', message: msg });
			return { ok: false, error: msg };
		}

		const statusMsg =
			observation.outcome === 'ok'
				? 'Sinkronisasi berhasil.'
				: observation.reason || `Status: ${observation.outcome}`;
		await setStatus({
			state: observation.outcome === 'ok' ? 'ok' : 'warn',
			message: statusMsg
		});
		return { ok: true, outcome: observation.outcome };
	} catch (err) {
		const msg = err instanceof Error ? err.message : 'Gagal sinkronisasi.';
		await setStatus({ state: 'error', message: msg });
		return { ok: false, error: msg };
	}
}

chrome.runtime.onInstalled.addListener(() => {
	chrome.alarms.create(ALARM_NAME, { periodInMinutes: 2 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
	if (alarm.name === ALARM_NAME) {
		void runSyncOnce();
	}
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
	if (msg?.type === 'SYNC_NOW') {
		runSyncOnce().then(sendResponse);
		return true;
	}
	if (msg?.type === 'OPEN_LOGIN' && msg.platform && LOGIN_URLS[msg.platform]) {
		chrome.tabs.create({ url: LOGIN_URLS[msg.platform], active: true }).then(() => {
			sendResponse({ ok: true });
		});
		return true;
	}
});
