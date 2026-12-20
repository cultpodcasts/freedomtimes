import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
	BROKEN_ORDERED_AGGREGATE_SQL,
	UPSTREAM_FIXED_SQL,
	inspectTursoSearchSql,
} from "./patch-emdash-turso-search-sql.mjs";

const OLD_FIXTURE = `
sql\`(
					SELECT json_group_array(name ORDER BY cid)
					FROM pragma_table_info(\${"_emdash_fts_"} || c.slug)
					WHERE cid >= 2
				)\`.as("searchable_fields"),
			const searchableFields = JSON.parse(row.searchable_fields);
			if (!Array.isArray(searchableFields) || !searchableFields.every((field) => typeof field === "string")) throw new Error("Invalid FTS field metadata");
`;

const UPSTREAM_FIXTURE = `
sql\`(
					SELECT json_group_array(name) FROM (
						SELECT name FROM pragma_table_info(\${"_emdash_fts_"} || c.slug)
						WHERE cid >= 2
						ORDER BY cid
					)
				)\`.as("searchable_fields"),
			const searchableFields = JSON.parse(row.searchable_fields);
			if (!Array.isArray(searchableFields) || !searchableFields.every((field) => typeof field === "string")) throw new Error("Invalid FTS field metadata");
`;

describe("Turso search SQL guard", () => {
	it("treats EmDash 1.8.0 ordered-subquery SQL as a no-op", () => {
		const result = inspectTursoSearchSql(UPSTREAM_FIXTURE);
		assert.equal(result.status, "upstream");
		assert.equal(result.source, UPSTREAM_FIXTURE);
		assert.equal(result.source.includes(BROKEN_ORDERED_AGGREGATE_SQL), false); // pragma: allowlist secret
	});

	it("flags the pre-1.8.0 ordered aggregate as a regression", () => {
		const result = inspectTursoSearchSql(OLD_FIXTURE);
		assert.equal(result.status, "regressed");
		assert.equal(result.source.includes(BROKEN_ORDERED_AGGREGATE_SQL), true); // pragma: allowlist secret
	});

	it("reads 1.8.0 FTS columns in cid order", () => {
		const db = new DatabaseSync(":memory:");
		db.exec(`CREATE TABLE "_emdash_fts_posts" (id TEXT, locale TEXT, excerpt TEXT, title TEXT, content TEXT)`);
		const row = db
			.prepare(
				`SELECT json_group_array(name) AS fields FROM (
					SELECT name FROM pragma_table_info('_emdash_fts_posts')
					WHERE cid >= 2
					ORDER BY cid
				)`,
			)
			.get() as { fields: string };
		assert.deepEqual(JSON.parse(row.fields), ["excerpt", "title", "content"]);
	});

	it("matches the installed emdash dist", () => {
		const dir = join(fileURLToPath(new URL("..", import.meta.url)), "node_modules", "emdash", "dist");
		const hits = readdirSync(dir)
			.filter((name) => name.endsWith(".mjs"))
			.map((name) => inspectTursoSearchSql(readFileSync(join(dir, name), "utf8")))
			.filter((result) => result.status !== "absent");
		assert.equal(hits.length, 1);
		assert.equal(hits[0].status, "upstream");
		assert.equal(hits[0].source.includes(BROKEN_ORDERED_AGGREGATE_SQL), false); // pragma: allowlist secret
		assert.equal(hits[0].source.includes(UPSTREAM_FIXED_SQL), true); // pragma: allowlist secret
	});
});
