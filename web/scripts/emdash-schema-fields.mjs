/**
 * Deploy step: add EmDash collection fields that are declared in source and missing from the
 * content database (#392). Add-only.
 *
 * Reads `.emdash/schema-migrations/*.json`. Only files with `"applyOnDeploy": true` are applied;
 * the others stay manual (EmDash MCP, AGENTS.md §3). For each declared field:
 *   - missing                      -> added with EmDash's SchemaRegistry.createField (metadata + column);
 *   - present with the same type   -> skipped;
 *   - present with another type    -> the deploy fails.
 * Nothing is ever updated, renamed or removed, and no collection is created. Every opted-in file is
 * checked before the first write (slugs, keys, types, collections, type conflicts), so those
 * refusals add nothing. A database error during a write can leave earlier fields added; a re-run
 * skips them.
 *
 * Target protection matches scripts/emdash-core-migrate.mjs: TURSO_DATABASE_URL +
 * TURSO_AUTH_TOKEN, no build placeholder, and in CI / for production-looking hosts a pinned
 * EMDASH_TARGET_FINGERPRINT that must equal EmDash's fingerprint of the URL being written to.
 *
 * Called by scripts/Deploy-EnvironmentCommon.ps1 after the backup and `emdash migrate`.
 */
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { FIELD_TYPE_TO_COLUMN, RESERVED_FIELD_SLUGS, SchemaRegistry } from "emdash";
import { createDialect } from "emdash/db/libsql";
import { createMigrationExecutor } from "emdash/internal/db/libsql-migrations";
import { Kysely } from "kysely";

const PLACEHOLDER_HOST = "unused-at-build.invalid";
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;
// EmDash's field slug rule (its schema/slug.ts, not exported): checked here so nothing is added first.
const SLUG_RE = /^[a-z][a-z0-9_]{0,62}$/;
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_SCHEMA_DIR = join(webRoot, ".emdash/schema-migrations");

// Keys passed through to createField. An unknown key is a typo or something this step cannot do.
const FIELD_KEYS = new Set([
	"slug",
	"label",
	"type",
	"required",
	"unique",
	"defaultValue",
	"validation",
	"widget",
	"options",
	"searchable",
	"translatable",
]);

/** Opted-in declarations, validated. Files without `applyOnDeploy: true` are only named. */
export function loadSchemaDeclarations(dir) {
	const fields = [];
	const optedIn = [];
	const manual = [];
	const seen = new Map();
	for (const name of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
		let file;
		try {
			file = JSON.parse(readFileSync(join(dir, name), "utf8"));
		} catch (error) {
			throw new Error(`${name}: not valid JSON (${error.message}).`);
		}
		const flag = file?.applyOnDeploy;
		if (flag === undefined || flag === false) {
			manual.push(name);
			continue;
		}
		if (flag !== true) {
			throw new Error(`${name}: applyOnDeploy must be true or false (got ${JSON.stringify(flag)}).`);
		}
		if (typeof file.collection !== "string" || !file.collection) {
			throw new Error(`${name}: missing "collection".`);
		}
		if (!Array.isArray(file.fields) || file.fields.length === 0) {
			throw new Error(`${name}: "fields" must be a non-empty array.`);
		}
		optedIn.push(name);
		for (const field of file.fields) {
			const where = `${name}: ${file.collection}.${field?.slug}`;
			for (const key of ["slug", "label", "type"]) {
				if (typeof field?.[key] !== "string" || !field[key]) {
					throw new Error(`${where}: missing "${key}".`);
				}
			}
			if (!SLUG_RE.test(field.slug) || RESERVED_FIELD_SLUGS.includes(field.slug)) {
				throw new Error(`${where}: invalid or reserved field slug.`);
			}
			const unknown = Object.keys(field).filter((key) => !FIELD_KEYS.has(key));
			if (unknown.length > 0) {
				throw new Error(`${where}: unsupported key(s) ${unknown.join(", ")}.`);
			}
			// reference and blocks fields need relation / block type definitions; those stay manual.
			if (!Object.hasOwn(FIELD_TYPE_TO_COLUMN, field.type) || ["reference", "blocks"].includes(field.type)) {
				throw new Error(`${where}: unsupported field type "${field.type}".`);
			}
			const id = `${file.collection}.${field.slug}`;
			const earlier = seen.get(id);
			if (earlier) {
				if (earlier.field.type !== field.type) {
					throw new Error(
						`${where}: declared as "${field.type}" here and "${earlier.field.type}" in ${earlier.file}.`,
					);
				}
				continue;
			}
			const declaration = { file: name, collection: file.collection, field };
			seen.set(id, declaration);
			fields.push(declaration);
		}
	}
	return { fields, optedIn, manual };
}

/** Add what is missing. Reads every declared field before the first write. */
export async function applySchemaFields(db, fields, log = console.log) {
	const registry = new SchemaRegistry(db);
	const missing = [];
	const skipped = [];
	const problems = [];
	for (const declaration of fields) {
		const { collection, field, file } = declaration;
		const id = `${collection}.${field.slug}`;
		if (!(await registry.getCollection(collection))) {
			problems.push(`${id} (${file}): collection "${collection}" does not exist.`);
			continue;
		}
		const existing = await registry.getField(collection, field.slug);
		if (!existing) {
			missing.push(declaration);
		} else if (existing.type !== field.type) {
			problems.push(
				`${id} (${file}): the database has type "${existing.type}", the file declares "${field.type}".`,
			);
		} else {
			skipped.push(id);
			log(`skipped ${id}: already exists (${existing.type})`);
		}
	}
	if (problems.length > 0) {
		throw new Error(`Schema fields not applied; nothing was changed.\n${problems.join("\n")}`);
	}

	const added = [];
	for (const { collection, field, file } of missing) {
		await registry.createField(collection, field);
		added.push(`${collection}.${field.slug}`);
		log(`added ${collection}.${field.slug} (${field.type}) from ${file}`);
	}
	return { added, skipped };
}

/** Same refusals as emdash-core-migrate.mjs, against the URL this step writes to. */
export async function resolveTarget(env) {
	const url = (env.TURSO_DATABASE_URL || "").trim();
	const authToken = (env.TURSO_AUTH_TOKEN || "").trim();
	const isFile = url.startsWith("file:");
	if (!url || (!authToken && !isFile)) {
		throw new Error("Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN for EmDash schema fields.");
	}
	if (url.includes(PLACEHOLDER_HOST)) {
		throw new Error(
			`Refusing EmDash schema fields: TURSO_DATABASE_URL is the build placeholder (${PLACEHOLDER_HOST}).`,
		);
	}
	const pinned = (env.EMDASH_TARGET_FINGERPRINT || "").trim();
	if (pinned && !FINGERPRINT_RE.test(pinned)) {
		throw new Error("EMDASH_TARGET_FINGERPRINT must be a 64-character SHA-256 hex digest.");
	}
	if (!pinned && (env.GITHUB_ACTIONS || /emdash-production/i.test(url))) {
		throw new Error(
			"Refusing EmDash schema fields without EMDASH_TARGET_FINGERPRINT (required in CI and for production-looking Turso hosts).",
		);
	}
	// EmDash's own fingerprint, so it is the value `emdash migrate --status` reports for this URL.
	const executor = await createMigrationExecutor(
		{ url, authTokenEnv: "TURSO_AUTH_TOKEN" },
		{ projectRoot: webRoot, env },
	);
	const { fingerprint, label } = executor.target;
	await executor.dispose?.();
	if (pinned && pinned !== fingerprint) {
		throw new Error(
			"EMDASH_TARGET_FINGERPRINT does not match this TURSO_DATABASE_URL. Wrong host or stale pin.",
		);
	}
	return { url, authToken, label };
}

export async function run({ env, dir = DEFAULT_SCHEMA_DIR, log = console.log }) {
	const { fields, optedIn, manual } = loadSchemaDeclarations(dir);
	for (const name of manual) {
		log(`not opted in, left alone: ${name}`);
	}
	if (fields.length === 0) {
		log("No schema files with applyOnDeploy: true.");
		return { added: [], skipped: [] };
	}
	const { url, authToken, label } = await resolveTarget(env);
	// Host only: never the token.
	log(`EmDash schema fields target: ${URL.canParse(label) ? new URL(label).host || "local file" : "?"}`);
	log(`opted in: ${optedIn.join(", ")}`);
	const db = new Kysely({ dialect: createDialect({ url, authToken: authToken || undefined }) });
	try {
		return await applySchemaFields(db, fields, log);
	} finally {
		await db.destroy();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	try {
		const { added, skipped } = await run({ env: process.env });
		const summary = `EmDash schema fields: added ${added.join(", ") || "none"}; already present ${skipped.join(", ") || "none"}.`;
		console.log(summary);
		if (process.env.GITHUB_STEP_SUMMARY) {
			appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${summary}\n`);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
