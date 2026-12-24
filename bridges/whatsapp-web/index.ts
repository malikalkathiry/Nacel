import { simulatedMessages, toInbound, type InboundPayload, type WaMessage } from './map.ts';

const baseUrl = (process.env.NACEL_URL ?? '').replace(/\/$/, '');
const key = process.env.CRM_INBOUND_KEY ?? '';
const workspaceId = process.env.NACEL_WORKSPACE_ID ?? '';
const live = process.argv.includes('--live');

if (!baseUrl || !key || !workspaceId) {
	console.error('Isi NACEL_URL, CRM_INBOUND_KEY, dan NACEL_WORKSPACE_ID dulu.');
	process.exit(1);
}

async function send(payload: InboundPayload) {
	const res = await fetch(`${baseUrl}/api/crm/inbound`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', 'x-nacel-crm-key': key },
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(20_000)
	});
	console.log(`${payload.peer} -> ${res.status}`);
}

async function simulate() {
	const run = Date.now();
	for (const [index, sample] of simulatedMessages.entries()) {
		const message: WaMessage = {
			id: `simulasi-${run}-${index}`,
			from: sample.from,
			name: sample.name,
			body: sample.body,
			timestamp: Math.floor(Date.now() / 1000)
		};
		const payload = toInbound(workspaceId, message);
		if (payload) await send(payload);
	}
}

type WaClient = {
	on(event: string, handler: (...args: never[]) => void): void;
	initialize(): Promise<void>;
};
type WaModule = {
	Client: new (options: unknown) => WaClient;
	LocalAuth: new (options: unknown) => unknown;
};

async function connectLive() {
	const moduleName = 'whatsapp-web.js';
	const { default: wa } = (await import(moduleName)) as { default: WaModule };
	const client = new wa.Client({
		authStrategy: new wa.LocalAuth({
			dataPath: new URL('./.wwebjs_auth', import.meta.url).pathname
		})
	});
	client.on('qr', (qr: string) => console.log('Pindai kode QR ini dari WhatsApp:', qr));
	client.on('ready', () => console.log('Tersambung ke WhatsApp.'));
	client.on(
		'message',
		(message: {
			id: { _serialized: string };
			from: string;
			body: string;
			timestamp: number;
			fromMe: boolean;
			_data?: { notifyName?: string };
		}) => {
			const payload = toInbound(workspaceId, {
				id: message.id._serialized,
				from: message.from,
				body: message.body,
				timestamp: message.timestamp,
				fromMe: message.fromMe,
				name: message._data?.notifyName
			});
			if (payload) void send(payload).catch((error: unknown) => console.error(error));
		}
	);
	await client.initialize();
}

if (live) await connectLive();
else await simulate();
