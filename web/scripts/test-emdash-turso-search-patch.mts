import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { patchTursoSearchSql, readTursoSearchableFields } from "./patch-emdash-turso-search-sql.mjs";

const FIXTURE = `
sql\`(
					SELECT json_group_array(name ORDER BY cid)
					FROM pragma_table_info(\${"_emdash_fts_"} || c.slug)
					WHERE cid >= 2
				)\`.as("searchable_fields"),
			const searchableFields = JSON.parse(row.searchable_fields);
			if (!Array.isArray(searchableFields) || !searchableFields.every((field) => typeof field === "string")) throw new Error("Invalid FTS field metadata");
`;

describe("Turso search SQL patch", () => {
	it("sorts FTS columns by cid so bm25 weights stay positional", () => {
		assert.deepEqual(
			readTursoSearchableFields(
				'[{"cid":5,"name":"subjects"},{"cid":3,"name":"content"},{"cid":2,"name":"title"},{"cid":4,"name":"excerpt"}]',
			),
			["title", "content", "excerpt", "subjects"],
		);
	});

	it("accepts columns when the engine stores each object as a JSON string", () => {
		assert.deepEqual(
			readTursoSearchableFields('["{\\"cid\\":4,\\"name\\":\\"excerpt\\"}","{\\"cid\\":2,\\"name\\":\\"title\\"}"]'),
			["title", "excerpt"],
		);
	});

	it("rejects a bare name array and a non-identifier", () => {
		assert.equal(readTursoSearchableFields('["title","content"]'), null);
		assert.equal(readTursoSearchableFields('[{"cid":2,"name":"Title"}]'), null);
		assert.equal(readTursoSearchableFields("not json"), null);
	});

	it("replaces the ordered aggregate and is idempotent", () => {
		const patched = patchTursoSearchSql(FIXTURE);
		assert.equal(patched.status, "patched");
		assert.equal(patched.source.includes("json_group_array(name ORDER BY cid)"), false);
		assert.equal(patched.source.includes("json_group_array(json_object('cid', cid, 'name', name))"), true);
		assert.equal(patched.source.includes("function readTursoSearchableFields"), true);
		assert.equal(patchTursoSearchSql(patched.source).status, "already");
		const withMap = patchTursoSearchSql(`${FIXTURE}\n//# sourceMappingURL=fts-manager.mjs.map\n`);
		assert.equal(withMap.source.trimEnd().endsWith("//# sourceMappingURL=fts-manager.mjs.map"), true);
		assert.ok(withMap.source.indexOf("function readTursoSearchableFields") < withMap.source.indexOf("//# sourceMappingURL="));
	});

	it("reads columns from the replacement query in cid order", () => {
		const db = new DatabaseSync(":memory:");
		db.exec(`CREATE TABLE "_emdash_fts_posts" (id TEXT, locale TEXT, excerpt TEXT, title TEXT, content TEXT)`);
		const row = db
			.prepare(
				`SELECT json_group_array(json_object('cid', cid, 'name', name)) AS fields
				 FROM pragma_table_info('_emdash_fts_posts')
				 WHERE cid >= 2`,
			)
			.get() as { fields: string };
		assert.deepEqual(readTursoSearchableFields(row.fields), ["excerpt", "title", "content"]);
	});

	it("matches the installed emdash dist, patched or not", () => {
		const dir = join(fileURLToPath(new URL("..", import.meta.url)), "node_modules", "emdash", "dist");
		const hits = readdirSync(dir)
			.filter((name) => name.endsWith(".mjs"))
			.map((name) => patchTursoSearchSql(readFileSync(join(dir, name), "utf8")))
			.filter((result) => result.status !== "absent");
		assert.equal(hits.length, 1);
		assert.notEqual(hits[0].status, "mismatch");
		assert.equal(hits[0].source.includes("json_group_array(name ORDER BY cid)"), false);
		assert.equal(hits[0].source.includes("function readTursoSearchableFields"), true);
	});
});
