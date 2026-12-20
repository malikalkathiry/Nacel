import type { chatState } from '#lib/server/agent/read.js';

export type ChatData = Awaited<ReturnType<typeof chatState>>;
