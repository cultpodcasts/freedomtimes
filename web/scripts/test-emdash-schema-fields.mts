/**
 * #392: the deploy step that adds opted-in EmDash collection fields, against a local scratch
 * database (libSQL file). Never reads process.env, so a deploy build cannot point it at a real DB.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { SchemaRegistry } from 'emdash';
import { runMigrations } from 'emdash/db';
import { createDialect } from 'emdash/db/libsql';
import { createMigrationExecutor } from 'emdash/internal/db/libsql-migrations';
import { Kysely, sql } from 'kysely';

import { DEFAULT_SCHEMA_DIR, loadSchemaDeclarations, resolveTarget, run } from './emdash-schema-fields.mjs';

const root = mkdtempSync(join(tmpdir(), 'ft-schema-fields-'));
const url = pathToFileURL(join(root, 'scratch.db')).href;
const env = { TURSO_DATABASE_URL: url };
const log = () => {};
let db: Kysely<any>;
let dirs = 0;

function schemaDir(files: Record<string, unknown>): string {
	const dir = join(root, `schema-${++dirs}`);
	mkdirSync(dir);
	for (const [name, body] of Object.entries(files)) {
		writeFileSync(join(dir, name), JSON.stringify(body));
	}
	return dir;
}

const file = (fields: unknown[], applyOnDeploy: unknown = true) => ({ collection: 'posts', applyOnDeploy, fields });
const explicit = { slug: 'explicit', label: 'Explicit', type: 'boolean' };

async function columns(): Promise<string[]> {
	const { rows } = await sql<{ name: string }>`select name from pragma_table_info('ec_posts')`.execute(db);
	return rows.map((row) => row.name);
}

describe('emdash schema fields deploy step (#392)', () => {
	before(async () => {
		db = new Kysely({ dialect: createDialect({ url }) });
		await runMigrations(db as never);
		await new SchemaRegistry(db as never).createCollection({ slug: 'posts', label: 'Posts' });
	});

	after(async () => {
		await db?.destroy();
		try {
			rmSync(root, { recursive: true, force: true });
		} catch {
			// Windows can keep the database file locked until the process exits.
		}
	});

	it('adds a missing field with its column, then skips it', async () => {
		const dir = schemaDir({ 'a.json': file([explicit]) });
		assert.deepEqual(await run({ env, dir, log }), { added: ['posts.explicit'], skipped: [] });
		assert.equal((await new SchemaRegistry(db as never).getField('posts', 'explicit'))?.type, 'boolean');
		assert.ok((await columns()).includes('explicit'));
		assert.deepEqual(await run({ env, dir, log }), { added: [], skipped: ['posts.explicit'] });
	});

	it('fails on a different type and adds nothing from any file', async () => {
		const dir = schemaDir({
			'a.json': file([{ slug: 'untouched', label: 'U', type: 'string' }]),
			'b.json': file([{ ...explicit, type: 'string' }]),
		});
		await assert.rejects(run({ env, dir, log }), /database has type "boolean", the file declares "string"/);
		assert.ok(!(await columns()).includes('untouched'));
		assert.equal((await new SchemaRegistry(db as never).getField('posts', 'explicit'))?.type, 'boolean');
	});

	it('leaves files without applyOnDeploy alone', async () => {
		const field = { slug: 'manual_only', label: 'M', type: 'string' };
		const dir = schemaDir({
			'a.json': { collection: 'posts', fields: [field] },
			'b.json': file([field], false),
		});
		assert.deepEqual(await run({ env: {}, dir, log }), { added: [], skipped: [] });
		assert.ok(!(await columns()).includes('manual_only'));
	});

	it('rejects a mistyped opt-in, unknown keys and a missing collection', async () => {
		assert.throws(() => loadSchemaDeclarations(schemaDir({ 'a.json': file([explicit], 'true') })), /true or false/);
		assert.throws(
			() => loadSchemaDeclarations(schemaDir({ 'a.json': file([{ ...explicit, remove: true }]) })),
			/unsupported key/,
		);
		const dir = schemaDir({ 'a.json': { ...file([explicit]), collection: 'nope' } });
		await assert.rejects(run({ env, dir, log }), /collection "nope" does not exist/);
	});

	it('adds nothing when a later field has a bad slug or an unsupported key', async () => {
		const first = { slug: 'first_ok', label: 'F', type: 'string' };
		for (const bad of [{ slug: 'Bad-Slug' }, { slug: 'status' }, { slug: 'a'.repeat(64) }, { indexed: true }]) {
			const dir = schemaDir({ 'a.json': file([first, { ...explicit, slug: 'second', ...bad }]) });
			await assert.rejects(run({ env, dir, log }), /slug|unsupported key/);
		}
		assert.ok(!(await columns()).includes('first_ok'));
	});

	it('pins the target like emdash migrate', async () => {
		const production = { TURSO_DATABASE_URL: 'libsql://x-emdash-production-y.turso.io', TURSO_AUTH_TOKEN: 't' };
		await assert.rejects(resolveTarget(production), /without EMDASH_TARGET_FINGERPRINT/);
		await assert.rejects(resolveTarget({ ...env, GITHUB_ACTIONS: 'true' }), /without EMDASH_TARGET_FINGERPRINT/);
		await assert.rejects(resolveTarget({ ...env, EMDASH_TARGET_FINGERPRINT: '0'.repeat(64) }), /does not match/);
		await assert.rejects(
			resolveTarget({ TURSO_DATABASE_URL: 'libsql://unused-at-build.invalid', TURSO_AUTH_TOKEN: 't' }),
			/build placeholder/,
		);
		await assert.rejects(resolveTarget({ TURSO_DATABASE_URL: 'libsql://x.turso.io' }), /Missing TURSO_/);
		const executor = await createMigrationExecutor(
			{ url, authTokenEnv: 'TURSO_AUTH_TOKEN' },
			{ projectRoot: root, env: {} },
		);
		await resolveTarget({ ...env, GITHUB_ACTIONS: 'true', EMDASH_TARGET_FINGERPRINT: executor.target.fingerprint });
	});

	it('only 2027-01-02-posts-explicit.json is opted in', () => {
		const { optedIn } = loadSchemaDeclarations(DEFAULT_SCHEMA_DIR);
		assert.deepEqual(optedIn, ['2027-01-02-posts-explicit.json']);
		const body = JSON.parse(readFileSync(join(DEFAULT_SCHEMA_DIR, optedIn[0]), 'utf8'));
		assert.deepEqual(body.fields.map((f: { slug: string; type: string }) => `${f.slug}:${f.type}`), ['explicit:boolean']);
	});
});
