/**
 * Merge `item.data` from MCP `content_get` with a local JSON patch, then
 * MCP `content_update` + `content_publish` on staging (Portable Text-safe).
 *
 * Patch file: `{ "data": { ...fields to overlay } }` or `{ "slug", "data" }`.
 * Shallow-merge at the `data` level: patch keys override live keys.
 *
 * Usage (from repo root):
 *   node web/scripts/merge-staging-post-from-patch.mjs posts <slug> [path/to/patch.json]
 *
 * Default patch path: `web/.emdash/article-patches/<slug>.json`
 * Default base URL: https://staging.freedomtimes.news
 *
 * Requires ~/.config/emdash/auth.json with accessToken for that URL, or set
 * `EMDASH_STAGING_TOKEN` (when `EMDASH_STAGING_URL` / default is staging) to override.
 * Updates and publish use MCP (`content_update`, `content_publish`), not the CLI.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { emdashMcpContentGet, emdashMcpToolsCall } from "./emdash-mcp-client.mjs";
import { resolvePublishRev } from "./lib/promote-content-helpers.mjs";
import { checkSocialImages, emdashImageReader } from "../src/lib/social-image-size.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webDir = join(__dirname, "..");
const STAGING_DEFAULT = "https://staging.freedomtimes.news";

function loadAuth() {
	const p = join(homedir(), ".config", "emdash", "auth.json");
	return JSON.parse(readFileSync(p, "utf8"));
}

function tokenFor(auth, baseUrl) {
	const t = auth[baseUrl]?.accessToken;
	if (!t) throw new Error(`No accessToken in auth.json for ${baseUrl}`);
	return t;
}

function apiUrl(base, path) {
	return `${base.replace(/\/$/, "")}/_emdash/api${path}`;
}

async function apiGetJson(url, token) {
	const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
	const txt = await r.text();
	const j = JSON.parse(txt);
	if (!r.ok) throw new Error(`${r.status} GET ${url}: ${j?.error?.message ?? txt}`);
	return j;
}

async function main() {
	const collection = process.argv[2] || "posts";
	const slug = process.argv[3];
	if (!slug) {
		console.error("Usage: node web/scripts/merge-staging-post-from-patch.mjs <collection> <slug> [patch.json]");
		process.exit(1);
	}
	const baseUrl = process.env.EMDASH_STAGING_URL || STAGING_DEFAULT;
	const patchPath =
		process.argv[4] || join(webDir, ".emdash", "article-patches", `${slug}.json`);

	const auth = loadAuth();
	const token =
		(baseUrl.replace(/\/$/, "") === STAGING_DEFAULT.replace(/\/$/, "") &&
			process.env.EMDASH_STAGING_TOKEN?.trim()) ||
		tokenFor(auth, baseUrl);

	let item;
	let rev;
	try {
		const out = await emdashMcpContentGet(baseUrl, token, { collection, id: slug });
		item = out.item;
		rev = out._rev;
	} catch (mcpErr) {
		console.warn(`MCP content_get skipped (${mcpErr?.message ?? mcpErr}); using REST GET for current item.`);
		const g = await apiGetJson(apiUrl(baseUrl, `/content/${collection}/${encodeURIComponent(slug)}`), token);
		if (!g?.data || typeof g.data !== "object") {
			throw new Error("REST content GET returned no data object");
		}
		item = { data: g.data };
		rev = g.data._rev;
	}
	if (rev == null || rev === "") {
		const g = await apiGetJson(apiUrl(baseUrl, `/content/${collection}/${encodeURIComponent(slug)}`), token);
		rev = g.data?._rev;
	}
	if (!rev) throw new Error("Could not resolve _rev for content update");

	const patchRoot = JSON.parse(readFileSync(patchPath, "utf8"));
	const overlay = patchRoot.data ?? patchRoot;
	if (!overlay || typeof overlay !== "object") {
		throw new Error("Patch must contain a `data` object or be a data-shaped object");
	}

	const mergedData = { ...item.data, ...overlay };
	delete mergedData._rev;

	if (
		Array.isArray(overlay.content) &&
		Array.isArray(item.data.content) &&
		overlay.content.length < item.data.content.length &&
		process.env.MERGE_STAGING_ALLOW_CONTENT_SHRINK !== "1"
	) {
		console.error(
			`Refusing merge: patch \`data.content\` has ${overlay.content.length} blocks but live has ${item.data.content.length}. ` +
				`Your patch may be an old export—re-export the full post (MCP \`content_get\`) then edit, or set MERGE_STAGING_ALLOW_CONTENT_SHRINK=1 to override.`,
		);
		process.exit(1);
	}

	// #258: this script publishes, so stop before writing if a share image is too big or unreadable.
	await checkSocialImages({ data: mergedData, seo: item.seo }, emdashImageReader(baseUrl, token));

	const tmpDir = join(webDir, ".tmp");
	if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true });
	const tmpFile = join(tmpDir, `merge-push-${collection}-${slug}-data.json`);
	writeFileSync(tmpFile, JSON.stringify(mergedData), "utf8");

	const updated = await emdashMcpToolsCall(baseUrl, token, "content_update", {
		collection,
		id: slug,
		data: mergedData,
		_rev: String(rev),
	});
	// content_publish requires the _rev content_update returned; fall back to a fresh content_get.
	const publishRev = await resolvePublishRev(updated, () =>
		emdashMcpContentGet(baseUrl, token, { collection, id: slug }),
	);
	const { item: pending } = await emdashMcpContentGet(baseUrl, token, { collection, id: slug });
	await checkSocialImages(pending, emdashImageReader(baseUrl, token)).catch((e) => {
		throw new Error(`${e.message}\n${collection}/${slug} was updated on staging but NOT published.`);
	});
	await emdashMcpToolsCall(baseUrl, token, "content_publish", {
		collection,
		id: slug,
		_rev: publishRev,
	});

	console.log(JSON.stringify({ ok: true, baseUrl, collection, slug, patchPath }, null, 2));
}

main().catch((e) => {
	console.error(e?.message ?? e);
	process.exit(1);
});
