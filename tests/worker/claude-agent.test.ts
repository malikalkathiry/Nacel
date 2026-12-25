import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../../claude-agent');
const skillNames = readdirSync(join(root, 'skills'));

describe('plugin agen Claude', () => {
	it('memakai Sonnet 5.5 dengan effort medium dan menutup alat bawaan', () => {
		const settings = JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')) as {
			model: string;
			effortLevel: string;
			env: Record<string, string>;
			permissions: { allow: string[]; deny: string[] };
		};
		expect(settings.model).toBe('claude-sonnet-5-5');
		expect(settings.effortLevel).toBe('medium');
		expect(settings.permissions.allow).toEqual(['Skill', 'mcp__nacel__*']);
		expect(settings.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
		expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Bash', 'Read', 'Write']));
	});

	it.each(skillNames)('skill %s punya frontmatter yang cocok dengan nama folder', (name) => {
		const text = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8');
		const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text);
		expect(front?.[1]).toBe(name);
		expect(front?.[2].length).toBeGreaterThan(40);
	});

	it('menyediakan skill otomasi dan desain', () => {
		expect(skillNames).toEqual(expect.arrayContaining(['nacel-automation', 'nacel-design']));
	});
});
