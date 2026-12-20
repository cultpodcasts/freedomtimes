/**
 * EmDash 1.6.0–1.7.1 loaded FTS column order with
 * `json_group_array(name ORDER BY cid)`. Turso's parser rejects that
 * (`SQL string could not be parsed: near ORDER, "None"`), so /search returned
 * 500. Freedom Times patched that SQL in the installed dist.
 *
 * EmDash 1.8.0 (upstream PR #5434) replaced the ordered aggregate with a
 * derived table:
 *
 *   SELECT json_group_array(name) FROM (
 *     SELECT name FROM pragma_table_info(...)
 *     WHERE cid >= 2
 *     ORDER BY cid
 *   )
 *
 * That shape is accepted by Turso and keeps physical FTS column order for
 * positional bm25 weights. This script is therefore a no-op on 1.8.0.
 *
 * Runs before `astro build` (and `astro dev`). Exits 1 when the installed
 * emdash no longer matches the 1.8.0 SQL, and especially when the old
 * ordered-aggregate SQL returns, so a regression cannot silently ship.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BROKEN_ORDERED_AGGREGATE_SQL = "json_group_array(name ORDER BY cid)";
export const UPSTREAM_FIXED_SQL =
	"SELECT json_group_array(name) FROM (\n\t\t\t\t\t\tSELECT name FROM pragma_table_info(";
const UPSTREAM_ORDER_BY_CID = "ORDER BY cid";
const STRING_ARRAY_READER =
	'if (!Array.isArray(searchableFields) || !searchableFields.every((field) => typeof field === "string")) throw new Error("Invalid FTS field metadata")';

/**
 * @param {string} source
 * @returns {{ status: "upstream" | "regressed" | "absent" | "mismatch", source: string }}
 */
export function inspectTursoSearchSql(source) {
	const broken = source.includes(BROKEN_ORDERED_AGGREGATE_SQL);
	const upstream =
		source.includes("json_group_array(name) FROM (") &&
		source.includes("pragma_table_info(") &&
		source.includes(UPSTREAM_ORDER_BY_CID) &&
		source.includes(STRING_ARRAY_READER);
	if (broken) return { status: "regressed", source };
	if (upstream) return { status: "upstream", source };
	if (
		source.includes("json_group_array(name)") ||
		source.includes("searchable_fields") ||
		source.includes("Invalid FTS field metadata")
	) {
		return { status: "mismatch", source };
	}
	return { status: "absent", source };
}

/** @deprecated Use inspectTursoSearchSql. Kept so older tests can migrate. */
export function patchTursoSearchSql(source) {
	return inspectTursoSearchSql(source);
}

function distDir() {
	return join(fileURLToPath(new URL("..", import.meta.url)), "node_modules", "emdash", "dist");
}

export function patchInstalledEmdash() {
	const dir = distDir();
	let upstream = 0;
	const regressions = [];
	const mismatches = [];
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".mjs")) continue;
		const path = join(dir, name);
		const original = readFileSync(path, "utf8");
		const result = inspectTursoSearchSql(original);
		if (result.status === "absent") continue;
		if (result.status === "regressed") {
			regressions.push(name);
			continue;
		}
		if (result.status === "mismatch") {
			mismatches.push(name);
			continue;
		}
		upstream += 1;
	}
	if (regressions.length > 0) {
		throw new Error(
			`[patch-emdash-turso-search-sql] ${regressions.join(", ")} still has json_group_array(name ORDER BY cid). EmDash 1.8.0 fixed this upstream; refusing to ship the Turso-broken SQL.`,
		);
	}
	if (mismatches.length > 0) {
		throw new Error(
			`[patch-emdash-turso-search-sql] ${mismatches.join(", ")} has an unrecognised FTS metadata SQL shape. Update this guard for the installed emdash version.`,
		);
	}
	if (upstream === 0) {
		throw new Error(
			"[patch-emdash-turso-search-sql] EmDash dist has neither the 1.8.0 Turso-safe FTS subquery nor the old ordered aggregate. Update this guard for the installed emdash version.",
		);
	}
	console.log("[patch-emdash-turso-search-sql] EmDash 1.8.0 FTS SQL is already Turso-safe (no-op)");
	return { patched: 0, already: upstream };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
	try {
		patchInstalledEmdash();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
}
