// node --test scripts/resolve-production-worker-turso.test.mjs   (from web/; needs web deps)
// --no-worker-proxy never loads wrangler, fails closed without the env pair, and refuses an explicit
// database name that is not the one the host names. No network: nothing here asks for --inventory.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "resolve-production-worker-turso.mjs");

// Loader hook: importing "wrangler" throws WRANGLER_IMPORTED.
const hooks =
	"export async function resolve(spec, ctx, next) {" +
	" if (spec === 'wrangler' || spec.startsWith('wrangler/')) throw new Error('WRANGLER_IMPORTED');" +
	" return next(spec, ctx); }";
const registerHooks =
	"import { register } from 'node:module';" +
	"register('data:text/javascript,' + encodeURIComponent(" + JSON.stringify(hooks) + "));";
const IMPORT_FLAG = ["--import", "data:text/javascript," + encodeURIComponent(registerHooks)];

const HOST_URL = "libsql://freedomtimes-emdash-production-acme.aws-eu-west-1.turso.io";

function run(args, extraEnv = {}) {
	const env = { PATH: process.env.PATH, HOME: "/nonexistent-ft-test", ...extraEnv };
	const r = spawnSync(process.execPath, [...IMPORT_FLAG, script, ...args], { encoding: "utf8", env });
	return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

describe("resolve-production-worker-turso --no-worker-proxy", () => {
	it("control: the default path does try to import wrangler (the stub works)", () => {
		const r = run([]);
		assert.equal(r.status, 2);
		assert.match(r.out, /WRANGLER_IMPORTED/);
	});

	it("exits 2 without the env pair and never imports wrangler", () => {
		for (const args of [["--no-worker-proxy"], []]) {
			const env = args.length ? {} : { FT_RESOLVE_NO_WORKER_PROXY: "1" };
			const r = run(args, env);
			assert.equal(r.status, 2, r.out);
			assert.match(r.out, /resolve_failed/);
			assert.doesNotMatch(r.out, /WRANGLER_IMPORTED/);
		}
	});

	it("refuses an explicit database name that is not the one the host names", () => {
		const r = run(["--no-worker-proxy"], {
			TURSO_PRODUCTION_EMDASH_DB_URL: HOST_URL,
			TURSO_PRODUCTION_EMDASH_DB_TOKEN: "fake-token-never-used",
			TF_VAR_TURSO_ORGANIZATION: "acme",
			TURSO_PRODUCTION_EMDASH_DB_NAME: "prod-rollback-20261214-000000",
		});
		assert.equal(r.status, 2, r.out);
		assert.match(r.out, /database_name_mismatch/);
		assert.doesNotMatch(r.out, /fake-token-never-used/);
		assert.doesNotMatch(r.out, /WRANGLER_IMPORTED/);
	});

	it("refuses a guessed host parse: no organisation means no name check (7 Sep shape)", () => {
		const r = run(["--no-worker-proxy"], {
			TURSO_PRODUCTION_EMDASH_DB_URL: "libsql://freedomtimes-emdash-production-work-embeds-acme.aws-eu-west-1.turso.io",
			TURSO_PRODUCTION_EMDASH_DB_TOKEN: "fake-token-never-used",
		});
		assert.equal(r.status, 2, r.out);
		assert.match(r.out, /organization_required/);
		assert.match(r.out, /TF_VAR_TURSO_ORGANIZATION/);
		assert.doesNotMatch(r.out, /fake-token-never-used|WRANGLER_IMPORTED/);
	});

	it("resolves from env when the names agree, reporting hostDatabaseName", () => {
		const r = run(["--no-worker-proxy"], {
			TURSO_PRODUCTION_EMDASH_DB_URL: HOST_URL,
			TURSO_PRODUCTION_EMDASH_DB_TOKEN: "fake-token-never-used",
			TF_VAR_TURSO_ORGANIZATION: "acme",
		});
		assert.equal(r.status, 0, r.out);
		const json = JSON.parse(r.out.slice(r.out.indexOf("{")));
		assert.equal(json.ok, true);
		assert.equal(json.resolveMode, "env-no-worker-proxy");
		assert.equal(json.hostDatabaseName, "freedomtimes-emdash-production");
		assert.equal(json.hostDatabaseNameVia, "organization");
		assert.equal(json.databaseName, "freedomtimes-emdash-production");
		assert.doesNotMatch(r.out, /fake-token-never-used|WRANGLER_IMPORTED/);
	});
});
