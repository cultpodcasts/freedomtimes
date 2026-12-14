/**
 * Promote backup gate: is a .release/rollback-branches/*.json backup record good enough
 * to promote on? Pure functions (no deps) so CI Guards can test them without web deps.
 *
 * A record passes when all hold:
 * - verification.pass === true (the backup was checked against the live inventory)
 * - createdAtUtc (or verification.verifiedAtUtc) is within maxAgeHours
 * - its source is PROVEN to be the database the live production Worker reads, by one of:
 *     worker-proxy           resolveSource "wrangler-getPlatformProxy-production" (production
 *                            wrangler remote bindings; Jon's machine)
 *     live-provenance-match  liveProvenanceCheck "match": sha256 of the backed-up Turso host
 *                            equals tursoHostSha256 from the public
 *                            https://freedomtimes.news/api/deploy-provenance.json (#148).
 *                            This is the no-wrangler path for agents:
 *                            backup-production-emdash.ps1 -AllowProduction -NoWorkerProxy
 *                              -UseNativeTurso -SkipFileExport
 *     d1-wrangler-config     a D1 export record (production FT_CONTENT_BACKEND=d1)
 *   An env-fallback source with liveProvenanceCheck "skipped" or "bootstrap" is NOT proven:
 *   that is how a stale named DB got backed up on 7 Sep 2026.
 */

export const WORKER_PROXY_RESOLVE_SOURCE_PREFIX = "wrangler-getPlatformProxy";
/** A backup record dated more than this far in the future (clock skew) is refused. */
export const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** kind of the record promote writes when --skip-backup-verify is used. */
export const SKIP_RECORD_KIND = "promote-backup-skip";

/**
 * @param {Record<string, any> | null | undefined} meta
 * @returns {{ proven: boolean, how: string | null, reason: string | null }}
 */
export function backupSourceProvenance(meta) {
	const source = typeof meta?.resolveSource === "string" ? meta.resolveSource : "";
	const live = typeof meta?.liveProvenanceCheck === "string" ? meta.liveProvenanceCheck : "";
	if (source.startsWith(WORKER_PROXY_RESOLVE_SOURCE_PREFIX)) {
		return { proven: true, how: "worker-proxy", reason: null };
	}
	if (live === "match") {
		return { proven: true, how: "live-provenance-match", reason: null };
	}
	if (/FT_CONTENT_BACKEND=d1/.test(source)) {
		return { proven: true, how: "d1-wrangler-config", reason: null };
	}
	return {
		proven: false,
		how: null,
		reason:
			"backup source not proven to be the live Worker's database " +
			"(resolveSource=" + (source || "unset") + ", liveProvenanceCheck=" + (live || "unset") + "). " +
			"Re-run the backup without -SkipLiveProvenanceCheck so the live provenance hash matches.",
	};
}

/**
 * @param {Record<string, any> | null | undefined} meta
 * @param {{ maxAgeHours?: number, nowMs?: number }} [opts]
 * @returns {{ pass: boolean, failures: string[], createdMs: number | null, provenance: ReturnType<typeof backupSourceProvenance> }}
 */
export function evaluateBackupMetadata(meta, opts = {}) {
	const maxAgeHours = opts.maxAgeHours ?? 24;
	const nowMs = opts.nowMs ?? Date.now();
	const failures = [];
	const created = Date.parse(meta?.createdAtUtc || meta?.verification?.verifiedAtUtc || "");
	const createdMs = Number.isFinite(created) ? created : null;
	if (meta?.verification?.pass !== true) failures.push("verification.pass is not true");
	if (createdMs === null) failures.push("createdAtUtc missing or unparseable");
	else if (nowMs - createdMs > maxAgeHours * 3600 * 1000) failures.push("metadata older than " + maxAgeHours + "h");
	else if (createdMs - nowMs > MAX_FUTURE_SKEW_MS) failures.push("createdAtUtc is in the future (clock skew)");
	const provenance = backupSourceProvenance(meta);
	if (!provenance.proven && provenance.reason) failures.push(provenance.reason);
	return { pass: failures.length === 0, failures, createdMs, provenance };
}

/**
 * Newest passing record among candidates (each { file, meta, mtimeMs }), else the newest
 * fresh-but-failing one with its failures (so the refusal says why).
 * @param {{ file: string, meta: Record<string, any>, mtimeMs: number }[]} candidates
 * @param {{ maxAgeHours?: number, nowMs?: number }} [opts]
 */
export function pickPromoteBackup(candidates, opts = {}) {
	const sorted = [...candidates].sort((a, b) => b.mtimeMs - a.mtimeMs);
	let firstRejected = null;
	for (const c of sorted) {
		const result = evaluateBackupMetadata(c.meta, opts);
		if (result.pass) return { found: { ...c, result }, rejected: firstRejected };
		const tooOld = result.failures.some((f) => f.startsWith("metadata older than") || f.startsWith("createdAtUtc"));
		if (!firstRejected && !tooOld) firstRejected = { ...c, result };
	}
	return { found: null, rejected: firstRejected };
}

/**
 * Which files in .release/rollback-branches are backup records. Skips verify reports
 * (`<stamp>-verify.json`: no kind, no createdAtUtc) and promote skip records, which are
 * returned separately so the gate can mention them.
 * @param {{ file: string, meta: any, mtimeMs: number }[]} files
 */
export function partitionRollbackRecords(files) {
	const backups = [];
	const skips = [];
	for (const f of files) {
		const m = f.meta;
		if (!m || typeof m !== "object") continue;
		if (m.kind === SKIP_RECORD_KIND) skips.push(f);
		else if (m.kind || m.createdAtUtc) backups.push(f);
	}
	return { backups, skips };
}

/**
 * `--skip-backup-verify=<reason>` (or bare flag + FT_SKIP_BACKUP_REASON). A reason is required,
 * and the skip is refused on GitHub Actions.
 * @param {string[]} rawArgs
 * @param {Record<string, string | undefined>} env
 * @returns {{ skip: boolean, reason: string | null, error: string | null, consumed: string[] }}
 */
export function parseSkipBackupArg(rawArgs, env = {}) {
	const consumed = rawArgs.filter((a) => a === "--skip-backup-verify" || a.startsWith("--skip-backup-verify="));
	if (consumed.length === 0) return { skip: false, reason: null, error: null, consumed };
	const inline = consumed.map((a) => (a.includes("=") ? a.slice(a.indexOf("=") + 1) : "")).find((v) => v.trim());
	const reason = (inline || env.FT_SKIP_BACKUP_REASON || "").trim();
	if (env.GITHUB_ACTIONS === "true") {
		return { skip: true, reason: reason || null, error: "Refusing --skip-backup-verify on GitHub Actions.", consumed };
	}
	if (reason.length < 10) {
		return {
			skip: true,
			reason: reason || null,
			error:
				"Refusing --skip-backup-verify without a reason (at least 10 characters): " +
				'--skip-backup-verify="<why the backup cannot run>" or FT_SKIP_BACKUP_REASON.',
			consumed,
		};
	}
	return { skip: true, reason, error: null, consumed };
}

/**
 * The record promote writes to .release/rollback-branches when the backup check is skipped.
 * @param {{ collection: string, slug: string, reason: string, draftOnly: boolean, now?: Date }} input
 */
export function buildSkipRecord({ collection, slug, reason, draftOnly, now = new Date() }) {
	return {
		kind: SKIP_RECORD_KIND,
		createdAtUtc: now.toISOString(),
		collection,
		slug,
		draftOnly,
		reason,
		note: "Promote ran with --skip-backup-verify: no verified production backup was checked before this write.",
	};
}
