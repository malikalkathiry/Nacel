import { getPool } from '../db/index.js';
import { callTool } from './tool-call.js';

export const agentTools = {
	call: (input: Parameters<typeof callTool>[1]) => callTool(getPool(), input)
};
