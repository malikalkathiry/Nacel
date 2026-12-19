import { createServer } from 'node:http';

const webUrl = process.env.NACEL_WEB_URL ?? 'http://localhost:5199';
const toolKey = process.env.AGENT_TOOL_KEY ?? 'dev-only-tool-key';
const port = Number(process.env.PORT ?? 8643);

async function tool(token: string, name: string, body: object) {
	const response = await fetch(`${webUrl}/api/agent/tools/${name}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${token}`,
			'X-Nacel-Tool-Key': toolKey
		},
		body: JSON.stringify(body)
	});
	return (await response.json()) as { ok: boolean; data?: unknown; error?: string };
}

createServer((request, response) => {
	const token = String(request.headers['x-hermes-session-id'] ?? '');
	request.resume();
	request.on('end', () => {
		void (async () => {
			response.writeHead(200, { 'Content-Type': 'text/event-stream' });
			const say = (text: string) =>
				response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
			const products = await tool(token, 'list_products', {});
			const first = (products.data as { id: string; name: string }[] | undefined)?.[0];
			if (!first) {
				say(products.ok ? 'Belum ada produk di usaha ini.' : `Tool gagal: ${products.error}`);
			} else {
				const proposal = await tool(token, 'submit_proposal', {
					actionType: 'stock.adjust',
					params: { productId: first.id, qtyDelta: '5', reason: 'penyesuaian' }
				});
				say(
					proposal.ok
						? `Saya mengusulkan menambah stok ${first.name} sebanyak 5. Usulan menunggu persetujuanmu.`
						: `Usulan ditolak: ${proposal.error}`
				);
			}
			response.write('data: [DONE]\n\n');
			response.end();
		})();
	});
}).listen(port, '127.0.0.1', () => console.log(`Hermes pengganti lokal di port ${port}`));
