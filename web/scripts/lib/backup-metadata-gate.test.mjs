// node --test web/scripts/lib/backup-metadata-gate.test.mjs  (no deps; runs in CI Guards)
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	SKIP_RECORD_KIND,
	backupSourceProvenance,
	buildSkipRecord,
	evaluateBackupMetadata,
	parseSkipBackupArg,
	partitionRollbackRecords,
	pickPromoteBackup,
} from "./backup-metadata-gate.mjs";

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

describe("gate does not misfire", () => {
	it("refuses a D1 record whose verification failed", () => {
		const r = evaluateBackupMetadata(
			{ createdAtUtc: fresh, resolveSource: "wrangler.jsonc env.production FT_CONTENT_BACKEND=d1", verification: { pass: false } },
			{ nowMs: NOW },
		);
		assert.equal(r.pass, false);
		assert.deepEqual(r.failures, ["verification.pass is not true"]);
	});
	it("refuses a record dated in the future (clock skew) but allows a few minutes", () => {
		const base = { ...ok, resolveSource: "TURSO_PRODUCTION_EMDASH_DB_URL", liveProvenanceCheck: "match" };
		const far = evaluateBackupMetadata({ ...base, createdAtUtc: "2026-12-15T22:00:00Z" }, { nowMs: NOW });
		assert.equal(far.pass, false);
		assert.match(far.failures.join(" "), /future/);
		assert.equal(evaluateBackupMetadata({ ...base, createdAtUtc: "2026-12-14T22:02:00Z" }, { nowMs: NOW }).pass, true);
	});
	it("fresh-but-unproven newest plus stale proven: nothing found, the fresh one is named", () => {
		const r = pickPromoteBackup(
			[
				{ file: "stale-proven.json", mtimeMs: 1, meta: { ...ok, createdAtUtc: "2026-12-12T10:00:00Z", resolveSource: "wrangler-getPlatformProxy-production" } },
				{ file: "fresh-unproven.json", mtimeMs: 2, meta: { ...ok, createdAtUtc: fresh, resolveSource: "TURSO_PRODUCTION_EMDASH_DB_URL", liveProvenanceCheck: "skipped" } },
			],
			{ nowMs: NOW },
		);
		assert.equal(r.found, null);
		assert.equal(r.rejected?.file, "fresh-unproven.json");
	});
	it("verify reports are not backup records; skip records are listed apart", () => {
		const { backups, skips } = partitionRollbackRecords([
			{ file: "20261214-200000-verify.json", mtimeMs: 3, meta: { pass: true, verifiedAtUtc: fresh } },
			{ file: "20261214-200000-prod-rollback-20261214-200000.json", mtimeMs: 2, meta: { kind: "production-emdash-content-backup", createdAtUtc: fresh } },
			{ file: "20261214-210000-SKIPPED.json", mtimeMs: 4, meta: buildSkipRecord({ collection: "posts", slug: "x", reason: "backup cannot run today", draftOnly: true }) },
			{ file: "junk.json", mtimeMs: 1, meta: null },
		]);
		assert.deepEqual(backups.map((b) => b.file), ["20261214-200000-prod-rollback-20261214-200000.json"]);
		assert.deepEqual(skips.map((b) => b.file), ["20261214-210000-SKIPPED.json"]);
	});
});

describe("--skip-backup-verify needs a reason and leaves a record", () => {
	it("absent flag: no skip", () => {
		assert.deepEqual(parseSkipBackupArg(["posts", "x"], {}), { skip: false, reason: null, error: null, consumed: [] });
	});
	it("refuses a bare flag or a short reason", () => {
		assert.match(parseSkipBackupArg(["--skip-backup-verify"], {}).error, /without a reason/);
		assert.match(parseSkipBackupArg(["--skip-backup-verify=oops"], {}).error, /without a reason/);
	});
	it("accepts an inline reason or FT_SKIP_BACKUP_REASON", () => {
		const a = parseSkipBackupArg(["--skip-backup-verify=turso CLI login expired on the box"], {});
		assert.equal(a.error, null);
		assert.equal(a.reason, "turso CLI login expired on the box");
		const b = parseSkipBackupArg(["--skip-backup-verify"], { FT_SKIP_BACKUP_REASON: "site down, provenance endpoint 503" });
		assert.equal(b.error, null);
		assert.deepEqual(b.consumed, ["--skip-backup-verify"]);
	});
	it("refuses on GitHub Actions even with a reason", () => {
		assert.match(parseSkipBackupArg(["--skip-backup-verify=a perfectly good reason"], { GITHUB_ACTIONS: "true" }).error, /GitHub Actions/);
	});
	it("the record names slug, reason and time", () => {
		const rec = buildSkipRecord({ collection: "posts", slug: "s", reason: "why it was skipped", draftOnly: false, now: new Date(NOW) });
		assert.equal(rec.kind, SKIP_RECORD_KIND);
		assert.equal(rec.createdAtUtc, "2026-12-14T22:00:00.000Z");
		assert.equal(rec.slug, "s");
		assert.equal(rec.reason, "why it was skipped");
	});
});
