/**
 * Invoke any EmDash MCP tool via HTTP JSON-RPC `tools/call` (same endpoint as
 * `.cursor/mcp.json`). Use this for **schema** and **content** reads/writes instead of
 * `npx emdash schema` / `npx emdash content` when you need true stored JSON (**AGENTS.md**).
 *
 * **Operators:** run manually from a terminal when you choose.
 * **AI agents:** Cursor MCP only — **Primary guardrails §1** in **AGENTS.md** — do NOT use this script when MCP tools fail in the session.
 *
 * Usage (from repo root):
 *   node web/scripts/emdash-mcp-tools-call.mjs [--url <origin>] <toolName> [argumentsJson]
 *   node web/scripts/emdash-mcp-tools-call.mjs [--url <origin>] <toolName> --args-file path.json
 *
 * Token resolution (same as emdash-mcp-cursor-bridge.mjs):
 *   EMDASH_MCP_TOKEN → EMDASH_STAGING_PAT / EMDASH_PRODUCTION_PAT →
 *   EMDASH_STAGING_TOKEN / EMDASH_PRODUCTION_TOKEN → ~/.config/emdash/auth.json
 *   (process env, then Windows User env on win32)
 */
import { readFileSync } from 'node:fs';
import { emdashMcpToolsCall } from './emdash-mcp-client.mjs';
import {
	resolveBaseUrl,
	resolveEmDashBearer,
} from './lib/emdash-mcp-auth.mjs';
import { checkPublishSocialImages } from './lib/publish-social-image-gate.mjs';

function parseArgs(argv) {
	let url = resolveBaseUrl(argv);
	let argsFile = '';
	const rest = [];
	for (let i = 2; i < argv.length; i++) {
		if (argv[i] === '--url' && argv[i + 1]) {
			url = argv[++i].replace(/\/$/, '');
			continue;
		}
		if (argv[i] === '--args-file' && argv[i + 1]) {
			argsFile = argv[++i];
			continue;
		}
		rest.push(argv[i]);
	}
	const toolName = rest[0];
	const argsJson = rest[1] ?? '{}';
	return { url, toolName, argsJson, argsFile };
}

async function main() {
	const { url, toolName, argsJson, argsFile } = parseArgs(process.argv);
	if (!toolName) {
		console.error(
			'Usage: node web/scripts/emdash-mcp-tools-call.mjs [--url <origin>] <toolName> [argumentsJson | --args-file path.json]',
		);
		process.exit(1);
	}
	let toolArgs;
	try {
		const raw = argsFile ? readFileSync(argsFile, 'utf8') : argsJson;
		toolArgs = JSON.parse(raw);
	} catch (e) {
		console.error('Invalid JSON arguments:', e.message);
		process.exit(1);
	}
	const { token, source } = resolveEmDashBearer(url);
	if (process.env.EMDASH_MCP_AUTH_DEBUG === '1') {
		console.error(`Using token from ${source} for ${url}`);
	}
	await checkPublishSocialImages(url, token, toolName, toolArgs);
	const out = await emdashMcpToolsCall(url, token, toolName, toolArgs);
	console.log(JSON.stringify(out, null, 2));
}

await main();
