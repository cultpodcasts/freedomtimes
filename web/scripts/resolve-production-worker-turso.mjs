#!/usr/bin/env node
/**
 * Resolve the Turso database the **production Worker actually uses**.
 *
 * Preferred: wrangler getPlatformProxy (remote bindings) → TURSO_DATABASE_URL hostname → db name.
 * Fallback: TURSO_PRODUCTION_EMDASH_DB_URL + TURSO_PRODUCTION_EMDASH_DB_TOKEN (or TURSO_DATABASE_URL
 * when that URL is production EmDash), with an explicit warning that Worker resolve failed.
 *
 * No-wrangler mode (--no-worker-proxy, or env FT_RESOLVE_NO_WORKER_PROXY=1): skip
 * getPlatformProxy entirely and use the env pair above. For agents, which must not run
 * production wrangler. The env source is unproven on its own: backup-production-emdash.ps1
 * -NoWorkerProxy then REQUIRES the live provenance hash match (#148) before any branch, and the
 * promote gate only accepts such a backup when liveProvenanceCheck is "match".
 *
 * NEVER silently assume freedomtimes-emdash-production — that named DB can be a stale thin corpus
 * while the Worker points at a working branch (incident 2026-09-07).
 *
 * Usage (from repo root or web/):
 *   node web/scripts/resolve-production-worker-turso.mjs
 *   node web/scripts/resolve-production-worker-turso.mjs --json
 *   node web/scripts/resolve-production-worker-turso.mjs --inventory
 *
 * Prints JSON to stdout. Does not print token values.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	NAMED_PRODUCTION_DB_DEFAULT,
	libsqlHostname,
	parseTursoHostname,
	resolveTursoOrganization,
	countPostInventory,
	listProtectedPosts,
	openLibsql,
	weeklySlugsSample,
	inventoryHash,
} from "./lib/production-emdash-inventory.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..");

function parseArgs(argv) {
	const out = {
		json: true,
		inventory: false,
		outPath: "",
		databaseName: "",
		organization: resolveTursoOrganization(),
		allowEnvFallback: true,
		noWorkerProxy: process.env.FT_RESOLVE_NO_WORKER_PROXY === "1",
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--json") out.json = true;
		else if (a === "--inventory") out.inventory = true;
		else if (a === "--no-env-fallback") out.allowEnvFallback = false;
		else if (a === "--no-worker-proxy") out.noWorkerProxy = true;
		else if (a === "--out" && argv[i + 1]) out.outPath = argv[++i];
		else if (a === "--database-name" && argv[i + 1]) out.databaseName = argv[++i];
		else if (a === "--organization" && argv[i + 1]) out.organization = argv[++i];
		else if (a === "--help" || a === "-h") {
			console.log(`Usage: node resolve-production-worker-turso.mjs [--inventory] [--out path] [--database-name name]
  --no-env-fallback   Fail if Worker proxy resolve fails (do not use .env / process TURSO_*)
  --no-worker-proxy   Never run production wrangler; use TURSO_PRODUCTION_EMDASH_DB_URL/TOKEN
                      (also FT_RESOLVE_NO_WORKER_PROXY=1). Prove it with the live provenance check.`);
			process.exit(0);
		}
	}
	return out;
}

function looksProductionEmdashUrl(url) {
	const h = libsqlHostname(url);
	return Boolean(h) && (
		h.includes("-emdash-production") ||
		h.includes("prod-work-") ||
		h.includes("prod-backup-") ||
		h.includes("prod-rollback-")
	);
}

async function resolveFromWorkerProxy() {
	const configPath = path.join(webDir, "wrangler.jsonc");
	// Imported here so --no-worker-proxy never loads wrangler at all.
	const { getPlatformProxy } = await import("wrangler");
	const { env, dispose } = await getPlatformProxy({
		configPath,
		environment: "production",
		remoteBindings: true,
	});
	try {
		const url = String(env.TURSO_DATABASE_URL || "").trim();
		const token = String(env.TURSO_AUTH_TOKEN || "").trim();
		if (!url || !token) {
			throw new Error("Worker remote bindings missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN");
		}
		return { url, token, source: "wrangler-getPlatformProxy-production" };
	} finally {
		await dispose();
	}
}

function resolveFromEnv() {
	const candidates = [
		{
			url: process.env.TURSO_PRODUCTION_EMDASH_DB_URL?.trim(),
			token: process.env.TURSO_PRODUCTION_EMDASH_DB_TOKEN?.trim(),
			source: "TURSO_PRODUCTION_EMDASH_DB_URL",
		},
		{
			url: process.env.TURSO_DATABASE_URL?.trim(),
			token: process.env.TURSO_AUTH_TOKEN?.trim(),
			source: "TURSO_DATABASE_URL",
		},
	];
	for (const c of candidates) {
		if (c.url && c.token && looksProductionEmdashUrl(c.url)) {
			return c;
		}
	}
	return null;
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	let resolved;
	let warnings = [];

	if (args.noWorkerProxy) {
		if (!args.allowEnvFallback) {
			console.error(JSON.stringify({ ok: false, error: "usage", message: "--no-worker-proxy and --no-env-fallback leave nothing to resolve from." }));
			process.exit(2);
		}
		resolved = resolveFromEnv();
		if (!resolved) {
			console.error(
				JSON.stringify({
					ok: false,
					error: "resolve_failed",
					message: "No-wrangler mode: TURSO_PRODUCTION_EMDASH_DB_URL + TURSO_PRODUCTION_EMDASH_DB_TOKEN are not set (or do not name a production EmDash DB).",
					hint: "Fill them from .env.dev (backup-production-emdash.ps1 does this), then prove the host with the live provenance check.",
				}),
			);
			process.exit(2);
		}
		warnings.push(
			`No-wrangler mode: using ${resolved.source} without asking the Worker. Only trust this backup source after the live provenance hash matches (#148).`,
		);
	} else try {
		resolved = await resolveFromWorkerProxy();
	} catch (e) {
		const msg = String(e?.message ?? e);
		warnings.push(`Worker proxy resolve failed: ${msg}`);
		if (!args.allowEnvFallback) {
			console.error(
				JSON.stringify({
					ok: false,
					error: "worker_resolve_failed",
					message: msg,
					hint: "Ensure Cloudflare auth for wrangler, or pass env TURSO_PRODUCTION_EMDASH_DB_URL + TOKEN matching the live Worker (not a stale named DB).",
				}),
			);
			process.exit(2);
		}
		resolved = resolveFromEnv();
		if (!resolved) {
			console.error(
				JSON.stringify({
					ok: false,
					error: "resolve_failed",
					message: msg,
					hint: "Set TURSO_PRODUCTION_EMDASH_DB_URL + TURSO_PRODUCTION_EMDASH_DB_TOKEN to the Worker-resolved DB, or fix wrangler auth.",
				}),
			);
			process.exit(2);
		}
		warnings.push(
			`Using env fallback ${resolved.source}. Confirm hostname matches the live Worker before backup/promote.`,
		);
	}

	const host = libsqlHostname(resolved.url);
	// Explicit name wins (--database-name, else TURSO_PRODUCTION_EMDASH_DB_NAME); otherwise
	// derive from the host and strip `-<org>`. Refuse a derived name whose org suffix
	// could not be stripped (it would not exist in Turso).
	const explicitName = args.databaseName.trim() || String(process.env.TURSO_PRODUCTION_EMDASH_DB_NAME || "").trim();
	const parsed = parseTursoHostname(host, { organization: args.organization });
	if (!explicitName && !parsed.orgStripped) {
		console.log(
			JSON.stringify({
				ok: false,
				error: "org_suffix_unresolved",
				message: `Could not strip the Turso org suffix from '${host}' (organization '${args.organization || "unset"}' does not match).`,
				hint: "Set TF_VAR_TURSO_ORGANIZATION / TURSO_ORGANIZATION to the real Turso org, or pass --database-name / TURSO_PRODUCTION_EMDASH_DB_NAME.",
			}),
		);
		process.exit(2);
	}
	const hostDatabaseName = parsed.orgStripped ? parsed.databaseName : null;
	// No-wrangler mode: the host -> name parse must use the real organisation, not the
	// known-name guess (freedomtimes-emdash-production-<anything> would read as the named DB
	// even for a working branch whose name starts with it: the 7 Sep 2026 shape).
	if (args.noWorkerProxy && parsed.via !== "organization") {
		console.log(
			JSON.stringify({
				ok: false,
				error: "organization_required",
				message: "No-wrangler mode: the database name must be parsed from the host with the Turso organisation, not guessed (parse: " + parsed.via + ").",
				hint: "Set TF_VAR_TURSO_ORGANIZATION (or TURSO_ORGANIZATION) to the real Turso org; backup-production-emdash.ps1 fills it from .env.dev.",
			}),
		);
		process.exit(2);
	}
	// No-wrangler mode: the live provenance check proves only the host, so an explicit name
	// (--database-name or TURSO_PRODUCTION_EMDASH_DB_NAME) must be the one the host names.
	if (args.noWorkerProxy && explicitName && explicitName !== hostDatabaseName) {
		console.log(
			JSON.stringify({
				ok: false,
				error: "database_name_mismatch",
				message: hostDatabaseName
					? "No-wrangler mode: explicit database name '" + explicitName + "' is not '" + hostDatabaseName + "', the database the host names."
					: "No-wrangler mode: an explicit database name was given but none can be derived from the host to check it against.",
				hint: "Drop the override (and TURSO_PRODUCTION_EMDASH_DB_NAME), or set TF_VAR_TURSO_ORGANIZATION so the host name can be parsed.",
			}),
		);
		process.exit(2);
	}
	const databaseName = explicitName || parsed.databaseName;
	if (!args.organization && parsed.organization) args.organization = parsed.organization;

	if (databaseName === NAMED_PRODUCTION_DB_DEFAULT) {
		warnings.push(
			`Resolved database name is '${NAMED_PRODUCTION_DB_DEFAULT}'. That named DB has been stale/thin while the Worker used a different branch — double-check Worker host before trusting this backup source.`,
		);
	}

	/** @type {Record<string, unknown>} */
	const result = {
		ok: true,
		source: resolved.source,
		resolveMode: args.noWorkerProxy ? "env-no-worker-proxy" : resolved.source.startsWith("wrangler-") ? "worker-proxy" : "env-fallback",
		workerTursoHost: host,
		databaseName,
		hostDatabaseName,
		hostDatabaseNameVia: parsed.via,
		organization: args.organization,
		namedProductionDefault: NAMED_PRODUCTION_DB_DEFAULT,
		tokenPresent: Boolean(resolved.token),
		urlPresent: Boolean(resolved.url),
		warnings,
		// Never echo secrets
		hasCredentials: Boolean(resolved.url && resolved.token),
	};

	if (args.inventory) {
		const client = openLibsql(resolved.url, resolved.token);
		try {
			const posts = await listProtectedPosts(client);
			const inventory = await countPostInventory(client);
			result.postCount = posts.length;
			result.posts = inventory;
			result.publishedSlugs = posts.map((p) => p.slug);
			result.weeklySlugsSample = weeklySlugsSample(posts);
			result.inventoryHash = inventoryHash(posts);
		} finally {
			client.close?.();
		}
	}

	// Expose credentials only via env file side-channel for sibling scripts (not in JSON stdout by default).
	// Sibling PowerShell sets process env from a private sidecar when --emit-env-file is used.
	const emitEnv = process.argv.includes("--emit-env-file");
	if (emitEnv) {
		const envPath = path.join(repoRoot, ".release", "backups", "_tmp-worker-turso.env");
		writeFileSync(
			envPath,
			[
				`TURSO_DATABASE_URL=${resolved.url}`,
				`TURSO_AUTH_TOKEN=${resolved.token}`,
				`TURSO_PRODUCTION_EMDASH_DB_URL=${resolved.url}`,
				`TURSO_PRODUCTION_EMDASH_DB_TOKEN=${resolved.token}`,
				`FT_WORKER_TURSO_HOST=${host}`,
				`FT_WORKER_TURSO_DB_NAME=${databaseName}`,
				"",
			].join("\n"),
			{ encoding: "utf8", mode: 0o600 },
		);
		result.emitEnvFile = envPath;
	}

	const text = JSON.stringify(result, null, 2);
	if (args.outPath) {
		writeFileSync(args.outPath, `${text}\n`, "utf8");
	}
	console.log(text);

	// Soft-signal: still exit 0 when ok; callers read warnings.
	if (!result.ok) process.exit(1);
}

main().catch((e) => {
	console.error(JSON.stringify({ ok: false, error: String(e?.message ?? e) }));
	process.exit(1);
});
