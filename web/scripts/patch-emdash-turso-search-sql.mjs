/**
 * EmDash 1.6.0 and 1.7.0 load FTS column order with
 * `json_group_array(name ORDER BY cid)`. Turso's parser rejects that
 * (`SQL string could not be parsed: near ORDER, "None"`), so /search returns
 * 500. D1 is SQLite and accepts the ordered aggregate; Turso does not.
 * The replacement is one statement both engines accept. It returns each
 * column with its cid. bm25 weights are positional, so this reader sorts
 * by cid. A JSON value may arrive as an object (subtype kept) or as a
 * string (subtype dropped).
 *
 * Runs before `astro build` (and `astro dev`). No-op when the dist file is
 * already patched. Exits 1 when the installed emdash no longer matches either
 * shape, so an upgrade cannot silently ship the broken SQL again.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OLD_SQL = "json_group_array(name ORDER BY cid)";
const NEW_SQL = "json_group_array(json_object('cid', cid, 'name', name))";
const OLD_JS_RE =
	/const searchableFields = JSON\.parse\(row\.searchable_fields\);\s*if \(!Array\.isArray\(searchableFields\) \|\| !searchableFields\.every\(\(field\) => typeof field === "string"\)\) throw new Error\("Invalid FTS field metadata"\);/;
const NEW_JS = `const searchableFields = readTursoSearchableFields(row.searchable_fields);
			if (!searchableFields) throw new Error("Invalid FTS field metadata");`;
const READER_MARK = "function readTursoSearchableFields";

/** @param {unknown} raw */
export function readTursoSearchableFields(raw) {
	let parsed;
	try {
		parsed = JSON.parse(/** @type {string} */ (raw));
	} catch {
		return null;
	}
	if (!Array.isArray(parsed)) return null;
	const fields = [];
	for (const item of parsed) {
		let field = item;
		if (typeof field === "string") {
			try {
				field = JSON.parse(field);
			} catch {
				return null;
			}
		}
		if (!field || typeof field !== "object") return null;
		const cid = /** @type {{ cid?: unknown, name?: unknown }} */ (field).cid;
		const name = /** @type {{ cid?: unknown, name?: unknown }} */ (field).name;
		if (!Number.isInteger(cid) || typeof name !== "string" || !/^[a-z][a-z0-9_]*$/.test(name)) return null;
		fields.push({ cid, name });
	}
	fields.sort((a, b) => a.cid - b.cid);
	return fields.map((field) => field.name);
}

/**
 * @param {string} source
 * @returns {{ status: "patched" | "already" | "absent" | "mismatch", source: string }}
 */
export function patchTursoSearchSql(source) {
	const oldSql = source.includes(OLD_SQL);
	const newSql = source.includes(NEW_SQL);
	const oldJs = OLD_JS_RE.test(source);
	const newJs = source.includes(READER_MARK);
	if (!oldSql && !oldJs && !newSql && !newJs) return { status: "absent", source };
	if (!(oldSql && oldJs) && !(newSql && newJs)) return { status: "mismatch", source };
	let next = source;
	if (oldSql) next = next.replaceAll(OLD_SQL, NEW_SQL);
	if (oldJs) next = next.replace(OLD_JS_RE, NEW_JS);
	next = ensureReader(next);
	return { status: oldSql || oldJs ? "patched" : "already", source: next };
}

function ensureReader(source) {
	const fn = readTursoSearchableFields.toString();
	if (source.includes(READER_MARK)) {
		return source.replace(
			/function readTursoSearchableFields\b[\s\S]*?return fields\.map\(\(field\) => field\.name\);\s*\}/,
			fn,
		);
	}
	const block = `\n${fn}\n`;
	const mapAt = source.lastIndexOf("//# sourceMappingURL=");
	return mapAt >= 0 ? source.slice(0, mapAt) + block + source.slice(mapAt) : source + block;
}

function distDir() {
	return join(fileURLToPath(new URL("..", import.meta.url)), "node_modules", "emdash", "dist");
}

export function patchInstalledEmdash() {
	const dir = distDir();
	let patched = 0;
	let already = 0;
	const mismatches = [];
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".mjs")) continue;
		const path = join(dir, name);
		const original = readFileSync(path, "utf8");
		const result = patchTursoSearchSql(original);
		if (result.status === "absent") continue;
		if (result.status === "mismatch") {
			mismatches.push(name);
			continue;
		}
		if (result.source !== original) {
			writeFileSync(path, result.source);
			patched += 1;
			console.log(`[patch-emdash-turso-search-sql] patched ${name}`);
		} else {
			already += 1;
		}
	}
	if (mismatches.length > 0) {
		throw new Error(
			`[patch-emdash-turso-search-sql] ${mismatches.join(", ")} has only half of the EmDash 1.6.0 search SQL. Refusing to leave a partial patch.`,
		);
	}
	if (patched + already === 0) {
		throw new Error(
			"[patch-emdash-turso-search-sql] EmDash dist has neither the broken json_group_array ORDER BY nor the Turso-safe replacement. Update this patch for the installed emdash version.",
		);
	}
	if (patched === 0) console.log("[patch-emdash-turso-search-sql] already patched");
	return { patched, already };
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
