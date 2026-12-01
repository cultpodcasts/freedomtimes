// node --test web/scripts/lib/emdash-mcp-auth.test.mjs
// No network. Uses a temp HOME so a missing or present auth.json cannot see the operator's file.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

import {
	PROD_DEFAULT,
	STAGING_DEFAULT,
	resolveEmDashBearer,
} from "./emdash-mcp-auth.mjs";

const KEYS = [
	"EMDASH_MCP_TOKEN",
	"EMDASH_STAGING_PAT",
	"EMDASH_STAGING_TOKEN",
	"EMDASH_PRODUCTION_PAT",
	"EMDASH_PRODUCTION_TOKEN",
	"FREEDOMTIMES_PRODUCTION_EMDASH_PAT",
	"HOME",
	"USERPROFILE",
];

const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let home;

function clearTokens() {
	for (const k of KEYS) {
		if (k === "HOME" || k === "USERPROFILE") continue;
		delete process.env[k];
	}
}

function setHome(dir) {
	process.env.HOME = dir;
	process.env.USERPROFILE = dir;
}

beforeEach(() => {
	if (home) rmSync(home, { recursive: true, force: true });
	home = mkdtempSync(join(tmpdir(), "ft-emdash-auth-"));
	clearTokens();
	setHome(home);
});

after(() => {
	for (const [k, v] of Object.entries(saved)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	if (home) rmSync(home, { recursive: true, force: true });
});

describe("resolveEmDashBearer", () => {
	it("uses EMDASH_PRODUCTION_PAT when ~/.config/emdash/auth.json is absent", () => {
		process.env.EMDASH_PRODUCTION_PAT = "ec_pat_from_env";
		const r = resolveEmDashBearer(PROD_DEFAULT);
		assert.equal(r.token, "ec_pat_from_env");
		assert.equal(r.source, "EMDASH_PRODUCTION_PAT");
	});

	it("accepts FREEDOMTIMES_PRODUCTION_EMDASH_PAT as a documented production alias", () => {
		process.env.FREEDOMTIMES_PRODUCTION_EMDASH_PAT = "ec_pat_alias";
		const r = resolveEmDashBearer(PROD_DEFAULT);
		assert.equal(r.token, "ec_pat_alias");
		assert.equal(r.source, "FREEDOMTIMES_PRODUCTION_EMDASH_PAT");
	});

	it("uses EMDASH_STAGING_PAT when auth.json is absent", () => {
		process.env.EMDASH_STAGING_PAT = "ec_pat_staging";
		const r = resolveEmDashBearer(STAGING_DEFAULT);
		assert.equal(r.token, "ec_pat_staging");
		assert.equal(r.source, "EMDASH_STAGING_PAT");
	});

	it("prefers an env PAT over a token in auth.json", () => {
		const authDir = join(home, ".config", "emdash");
		mkdirSync(authDir, { recursive: true });
		writeFileSync(
			join(authDir, "auth.json"),
			JSON.stringify({ [PROD_DEFAULT]: { accessToken: "from-auth-json" } }),
		);
		process.env.EMDASH_PRODUCTION_PAT = "ec_pat_wins";
		const r = resolveEmDashBearer(PROD_DEFAULT);
		assert.equal(r.token, "ec_pat_wins");
		assert.equal(r.source, "EMDASH_PRODUCTION_PAT");
	});

	it("falls back to auth.json only when that file exists and has a token", () => {
		const authDir = join(home, ".config", "emdash");
		mkdirSync(authDir, { recursive: true });
		writeFileSync(
			join(authDir, "auth.json"),
			JSON.stringify({ [PROD_DEFAULT]: { accessToken: "from-auth-json" } }),
		);
		const r = resolveEmDashBearer(PROD_DEFAULT);
		assert.equal(r.token, "from-auth-json");
		assert.equal(r.source, "auth.json");
	});

	it("fails with a clear error listing env vars and emdash login when nothing is set and auth.json is absent", () => {
		assert.throws(
			() => resolveEmDashBearer(PROD_DEFAULT),
			(err) => {
				assert.match(String(err.message), /No EmDash bearer for https:\/\/freedomtimes\.news/);
				assert.match(err.message, /EMDASH_PRODUCTION_PAT/);
				assert.match(err.message, /FREEDOMTIMES_PRODUCTION_EMDASH_PAT/);
				assert.match(err.message, /npx emdash login/);
				assert.doesNotMatch(err.message, /ENOENT/);
				return true;
			},
		);
	});
});
