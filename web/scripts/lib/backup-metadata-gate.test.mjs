// node --test web/scripts/lib/backup-metadata-gate.test.mjs  (no deps; runs in CI Guards)
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { backupSourceProvenance, evaluateBackupMetadata, pickPromoteBackup } from "./backup-metadata-gate.mjs";

const NOW = Date.parse("2026-12-14T22:00:00Z");
const fresh = "2026-12-14T20:00:00Z";
const ok = { verification: { pass: true } };

describe("backupSourceProvenance", () => {
	it("accepts the Worker proxy, a live provenance match, and D1 records", () => {
		assert.equal(backupSourceProvenance({ resolveSource: "wrangler-getPlatformProxy-production", liveProvenanceCheck: "skipped" }).how, "worker-proxy");
		assert.equal(backupSourceProvenance({ resolveSource: "TURSO_PRODUCTION_EMDASH_DB_URL", liveProvenanceCheck: "match" }).how, "live-provenance-match");
		assert.equal(backupSourceProvenance({ resolveSource: "wrangler.jsonc env.production FT_CONTENT_BACKEND=d1" }).how, "d1-wrangler-config");
	});
	it("rejects an env-fallback source the live Worker did not confirm", () => {
		for (const live of ["skipped", "bootstrap", undefined]) {
			const p = backupSourceProvenance({ resolveSource: "TURSO_PRODUCTION_EMDASH_DB_URL", liveProvenanceCheck: live });
			assert.equal(p.proven, false);
			assert.match(p.reason, /not proven/);
		}
		assert.equal(backupSourceProvenance(null).proven, false);
	});
});

describe("evaluateBackupMetadata", () => {
	it("passes a fresh, verified, provenance-matched no-wrangler backup", () => {
		const r = evaluateBackupMetadata({ ...ok, createdAtUtc: fresh, resolveSource: "TURSO_PRODUCTION_EMDASH_DB_URL", liveProvenanceCheck: "match" }, { nowMs: NOW });
		assert.equal(r.pass, true, r.failures.join("; "));
	});
	it("fails stale, unverified or unproven records with reasons", () => {
		const base = { createdAtUtc: fresh, resolveSource: "TURSO_PRODUCTION_EMDASH_DB_URL", liveProvenanceCheck: "match" };
		assert.deepEqual(evaluateBackupMetadata({ ...base, verification: { pass: false } }, { nowMs: NOW }).failures, ["verification.pass is not true"]);
		assert.deepEqual(evaluateBackupMetadata({ ...base, ...ok, createdAtUtc: "2026-12-13T21:00:00Z" }, { nowMs: NOW }).failures, ["metadata older than 24h"]);
		assert.equal(evaluateBackupMetadata({ ...base, ...ok, liveProvenanceCheck: "skipped" }, { nowMs: NOW }).pass, false);
	});
});

describe("pickPromoteBackup", () => {
	it("skips a newer unproven record for an older proven one, and reports the rejected one", () => {
		const r = pickPromoteBackup(
			[
				{ file: "old.json", mtimeMs: 1, meta: { ...ok, createdAtUtc: fresh, resolveSource: "wrangler-getPlatformProxy-production" } },
				{ file: "new.json", mtimeMs: 2, meta: { ...ok, createdAtUtc: fresh, resolveSource: "TURSO_PRODUCTION_EMDASH_DB_URL", liveProvenanceCheck: "skipped" } },
			],
			{ nowMs: NOW },
		);
		assert.equal(r.found?.file, "old.json");
		assert.equal(r.rejected?.file, "new.json");
	});
	it("returns nothing found when every record fails", () => {
		const r = pickPromoteBackup([{ file: "a.json", mtimeMs: 1, meta: { ...ok, createdAtUtc: fresh, resolveSource: "TURSO_DATABASE_URL", liveProvenanceCheck: "bootstrap" } }], { nowMs: NOW });
		assert.equal(r.found, null);
		assert.match(r.rejected.result.failures.join(" "), /not proven/);
	});
});
