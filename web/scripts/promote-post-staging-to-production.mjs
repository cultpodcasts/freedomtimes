/**
 * Promote a single published EmDash entry from staging to production:
 * - Staging snapshot: **MCP `content_get` only** so `data.content` stays Portable Text arrays
 *   (never `npx emdash content get`, which can stringify PT in JSON).
 * - Production: **MCP** `content_create` / `content_update` / `content_publish` (not CLI).
 * - **Same slug on staging and production** — this script never renames; `<slug>` must match staging.
 * - **Weekly slug guard:** refuses to CREATE a production post at a weekly edition id
 *   (`weekly-summary-…`). Rename staging to the public slug `<groups>-cult-news-{d}-{month}-{yyyy}`
 *   first. Updating a production post that already lives at an edition-id slug is allowed.
 * - featured_image / social_image: if production lacks staging media id, download from
 *   staging public file URL, upload to production, patch `data`.
 * - Inline Portable Text media paths (images, embed video/audio, captions VTT, PDF/mp3
 *   hrefs): upload staging `/_emdash/api/media/file/<key>` blobs to production and rewrite
 *   paths. Large files (>~50MB) may be slow via multipart — R2 put with the same key is OK.
 * - bylines: staging `primaryBylineId` → MCP `content_update` with `bylines: [{ bylineId }]`.
 *
 * SAFETY: production `content_publish` sends push notifications to subscribers.
 * Requires `--i-understand-production` — pass only when the operator explicitly requested
 * production content write in the current session.
 * Optional `--draft-only`: write create/update (+ bylines) but **skip** `content_publish`
 * (operator asked to hold off publishing).
 *
 * After a successful **publish**, complete go-live: request Google indexing for
 * https://freedomtimes.news/posts/<slug> (GSC MCP submit_url / submit_batch).
 * See web/CONTENT_PROMOTION_RUNBOOK.md §7 Request indexing. Skip indexing for `--draft-only`.
 *
 * Usage (from repo root):
 *   node web/scripts/promote-post-staging-to-production.mjs posts <slug> --i-understand-production
 *   node web/scripts/promote-post-staging-to-production.mjs posts <slug> --i-understand-production --draft-only
 *
 * Backup gate (Step 0): refuses unless `.release/rollback-branches/*.json` has
 * verification.pass=true, is newer than 24h, and its source is proven to be the live Worker's DB
 * (production wrangler, or the live provenance hash match; web/scripts/lib/backup-metadata-gate.mjs).
 * Refresh without production wrangler (agents):
 *   pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction -NoWorkerProxy -UseNativeTurso -SkipFileExport
 * or with production wrangler (Jon's machine):
 *   pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction
 * or the wrapper (add -NoWorkerProxy for the no-wrangler path):
 *   pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug <slug> -AllowProduction
 * Emergency only: --skip-backup-verify="<reason>" (or FT_SKIP_BACKUP_REASON); refused without a reason
 * and on GitHub Actions; prints a loud banner before and after the write and writes
 * .release/rollback-branches/<stamp>-SKIPPED-<collection>-<slug>.json, which the gate output lists.
 * Slug guard only (read-only): node web/scripts/promote-post-staging-to-production.mjs posts <slug> --slug-guard-only
 *   Exit 0 pass, 3 slug guard refusal (any mode), 1 error (missing token, network, 5xx).
 *
 * Credentials (env first; ~/.config/emdash/auth.json only if that file exists):
 *   production: EMDASH_PRODUCTION_PAT, EMDASH_PRODUCTION_TOKEN, or
 *               FREEDOMTIMES_PRODUCTION_EMDASH_PAT
 *   staging:    EMDASH_STAGING_PAT or EMDASH_STAGING_TOKEN
 * Missing auth.json is not an error when the env PATs are set. If neither source
 * has a token, the script exits with a clear error naming the variables and
 * `npx emdash login`. See freedomtimes-agents COMMANDS.md §11.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { emdashMcpContentGet, emdashMcpToolsCall } from "./emdash-mcp-client.mjs";
import { resolveEmDashBearer } from "./lib/emdash-mcp-auth.mjs";
import {
	planSquareCardPromotion,
	remapSeoImageSquare,
	SEO_IMAGE_SQUARE_FIELD,
	storageKeyFromMediaPath,
	weeklySlugCreateRefusal,
} from "./lib/promote-content-helpers.mjs";
import { checkSocialImages, emdashImageReader } from "../src/lib/social-image-size.mjs";
import { buildSkipRecord, parseSkipBackupArg } from "./lib/backup-metadata-gate.mjs";
import { weeklyEditionIdForPublicSlug } from "../../shared/weekly-slug.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

const STAGING_DEFAULT = "https://staging.freedomtimes.news";
const PROD_DEFAULT = "https://freedomtimes.news";
const PRODUCTION_FLAG = "--i-understand-production";
const SKIP_BACKUP_VERIFY_FLAG = "--skip-backup-verify";
const DRAFT_ONLY_FLAG = "--draft-only";
/** Run only the weekly slug guard (read-only on production) and exit; the wrapper runs it before any backup. */
const SLUG_GUARD_ONLY_FLAG = "--slug-guard-only";
/** Exit code for a weekly slug guard refusal (errors such as a missing token or a 5xx exit 1). */
const SLUG_GUARD_REFUSED_EXIT = 3;
const SKIP_BACKUP_BANNER = [
	"",
	"!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
	"!!  EMERGENCY: --skip-backup-verify. NO verified production backup is    !!",
	"!!  checked before this production write. If it goes wrong there may be  !!",
	"!!  no rollback point. Use only when the backup itself cannot run, and   !!",
	"!!  tell Jon it was skipped. Normal path, no production wrangler:        !!",
	"!!  backup-production-emdash.ps1 -AllowProduction -NoWorkerProxy         !!",
	"!!    -UseNativeTurso -SkipFileExport                                    !!",
	"!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
	"",
].join("\n");

function apiUrl(base, path) {
	return `${base.replace(/\/$/, "")}/_emdash/api${path}`;
}

async function apiGetJson(url, token) {
	const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
	const txt = await r.text();
	let j;
	try {
		j = JSON.parse(txt);
	} catch {
		throw new Error(`Non-JSON ${r.status} ${url}: ${txt.slice(0, 200)}`);
	}
	if (!r.ok) {
		const msg = j?.error?.message ?? txt;
		throw new Error(`${r.status} GET ${url}: ${msg}`);
	}
	return j;
}

async function mediaExists(baseUrl, token, id) {
	const r = await fetch(apiUrl(baseUrl, `/media/${encodeURIComponent(id)}`), {
		headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
	});
	return r.ok;
}

/** Build featured_image object shape expected in content `data` from upload API item */
function featuredFromUploadItem(item, prev) {
	return {
		id: item.id,
		provider: "local",
		filename: item.filename,
		mimeType: item.mimeType,
		width: prev?.width ?? item.width ?? null,
		height: prev?.height ?? item.height ?? null,
		alt: prev?.alt ?? item.alt ?? "",
		meta: {
			storageKey: item.storageKey,
			caption:
				(prev?.meta && typeof prev.meta === "object" ? prev.meta.caption : null)
				?? item.caption
				?? null,
			blurhash: item.blurhash ?? prev?.meta?.blurhash ?? null,
			dominantColor: item.dominantColor ?? prev?.meta?.dominantColor ?? null,
		},
	};
}

async function downloadStagingMediaFile(stagingBase, storageKey) {
	const u = `${stagingBase.replace(/\/$/, "")}/_emdash/api/media/file/${encodeURIComponent(storageKey)}`;
	const r = await fetch(u);
	if (!r.ok) throw new Error(`Failed to download staging media file ${u} (${r.status})`);
	return Buffer.from(await r.arrayBuffer());
}

function guessMediaMime(filename) {
	const lower = filename.toLowerCase();
	if (lower.endsWith(".png")) return "image/png";
	if (lower.endsWith(".webp")) return "image/webp";
	if (lower.endsWith(".gif")) return "image/gif";
	if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
	if (lower.endsWith(".mp4")) return "video/mp4";
	if (lower.endsWith(".webm")) return "video/webm";
	if (lower.endsWith(".mp3")) return "audio/mpeg";
	if (lower.endsWith(".m4a")) return "audio/mp4";
	if (lower.endsWith(".wav")) return "audio/wav";
	if (lower.endsWith(".vtt")) return "text/vtt";
	if (lower.endsWith(".pdf")) return "application/pdf";
	return "application/octet-stream";
}

async function uploadMediaProd(prodBase, prodToken, buf, filename, alt) {
	const form = new FormData();
	const mime = guessMediaMime(filename);
	form.append("file", new Blob([buf], { type: mime }), filename);
	if (alt !== undefined && alt !== null) form.append("alt", alt);
	const url = apiUrl(prodBase, "/media");
	const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${prodToken}` }, body: form });
	const txt = await r.text();
	const j = JSON.parse(txt);
	if (!r.ok) throw new Error(`${r.status} POST media: ${j?.error?.message ?? txt}`);
	return j.data.item;
}

async function prodEntryExists(prodUrl, prodToken, collection, slug) {
	try {
		await apiGetJson(apiUrl(prodUrl, `/content/${collection}/${encodeURIComponent(slug)}`), prodToken);
		return true;
	} catch (e) {
		const msg = String(e?.message ?? e);
		if (/\b404\b/.test(msg)) return false;
		throw e;
	}
}

/** `_rev` for optimistic concurrency (MCP root or REST `data._rev`). */
async function prodContentRev(prodUrl, prodToken, collection, slug) {
	try {
		const o = await emdashMcpContentGet(prodUrl, prodToken, { collection, id: slug });
		if (o._rev) return o._rev;
	} catch {
		/* fall through */
	}
	const g = await apiGetJson(apiUrl(prodUrl, `/content/${collection}/${encodeURIComponent(slug)}`), prodToken);
	const r = g.data?._rev;
	if (!r) throw new Error("Could not resolve production _rev");
	return r;
}

function defaultSeoPayload() {
	return { title: null, description: null, image: null, canonical: null, noIndex: false };
}

/** Minimal document shape from MCP `content_get` item. */
function stagingDocFromMcpItem(collection, item) {
	return {
		id: item.id,
		type: item.type ?? collection,
		slug: item.slug,
		status: item.status,
		data: item.data,
		seo: item.seo && typeof item.seo === "object" ? item.seo : null,
		primaryBylineId: item.primaryBylineId ?? null,
	};
}

function isPortableTextShape(content) {
	return content === null || content === undefined || Array.isArray(content);
}

function mediaFilePath(storageKey) {
	return `/_emdash/api/media/file/${storageKey}`;
}

/** Upload staging file by storageKey to production; cache by staging storageKey. */
async function ensureProdMediaFile(stagingUrl, prodUrl, prodToken, storageKey, filename, alt, cache) {
	if (cache.has(storageKey)) return cache.get(storageKey);
	const buf = await downloadStagingMediaFile(stagingUrl, storageKey);
	const uploaded = await uploadMediaProd(
		prodUrl,
		prodToken,
		buf,
		filename || storageKey.split("/").pop() || "promoted-media.jpg",
		alt ?? "",
	);
	const prodPath = mediaFilePath(uploaded.storageKey);
	cache.set(storageKey, { prodPath, item: uploaded });
	return cache.get(storageKey);
}

/**
 * Remap every `/_emdash/api/media/file/<key>` string in Portable Text (images, embed
 * video/audio urls+ids, link hrefs, captionsUrl, etc.). Staging R2 keys are not on
 * production — promote must upload (or leave broken media).
 */
async function remapPortableTextMedia(stagingUrl, prodUrl, prodToken, content, cache) {
	if (!Array.isArray(content)) return;

	async function rewriteValue(value, altHint) {
		if (typeof value === "string") {
			const sk = storageKeyFromMediaPath(value);
			if (!sk) return value;
			const ext = sk.includes(".") ? sk.split(".").pop() : "bin";
			const { prodPath } = await ensureProdMediaFile(
				stagingUrl,
				prodUrl,
				prodToken,
				sk,
				`${sk.split(".")[0] || "inline"}.${ext}`,
				altHint ?? "",
				cache,
			);
			return prodPath;
		}
		if (Array.isArray(value)) {
			for (let i = 0; i < value.length; i++) {
				value[i] = await rewriteValue(value[i], altHint);
			}
			return value;
		}
		if (value && typeof value === "object") {
			const alt =
				typeof value.alt === "string"
					? value.alt
					: typeof value.caption === "string"
						? value.caption
						: altHint;
			for (const key of Object.keys(value)) {
				value[key] = await rewriteValue(value[key], alt);
			}
			return value;
		}
		return value;
	}

	for (let i = 0; i < content.length; i++) {
		content[i] = await rewriteValue(content[i], "");
	}
}

async function remapSeoImageString(stagingUrl, prodUrl, prodToken, payloadSeo, cache) {
	const img = payloadSeo?.image;
	if (typeof img !== "string") return;
	const sk = storageKeyFromMediaPath(img);
	if (!sk) return;
	const { prodPath } = await ensureProdMediaFile(
		stagingUrl,
		prodUrl,
		prodToken,
		sk,
		"promoted-og.png",
		"",
		cache,
	);
	payloadSeo.image = prodPath;
}

/** Slug guard inputs from production (the guard itself is pure: weeklySlugCreateRefusal). */
async function weeklySlugGuard(prodUrl, prodToken, collection, slug) {
	const existsOnProduction = await prodEntryExists(prodUrl, prodToken, collection, slug);
	const editionId = existsOnProduction ? null : weeklyEditionIdForPublicSlug(slug);
	const editionIdExistsOnProduction = editionId ? await prodEntryExists(prodUrl, prodToken, collection, editionId) : false;
	return weeklySlugCreateRefusal({ collection, slug, existsOnProduction, editionIdExistsOnProduction });
}

async function main() {
	const rawArgs = process.argv.slice(2);
	const slugGuardOnly = rawArgs.includes(SLUG_GUARD_ONLY_FLAG);
	const skip = parseSkipBackupArg(rawArgs, process.env);
	const draftOnly = rawArgs.includes(DRAFT_ONLY_FLAG);
	const positional = rawArgs.filter(
		(a) => a !== PRODUCTION_FLAG && a !== DRAFT_ONLY_FLAG && a !== SLUG_GUARD_ONLY_FLAG && !skip.consumed.includes(a),
	);
	const collection = positional[0] || "posts";
	const slug = positional[1];
	const usage = `Usage: node web/scripts/promote-post-staging-to-production.mjs <collection> <slug> ${PRODUCTION_FLAG} [${DRAFT_ONLY_FLAG}] | <collection> <slug> ${SLUG_GUARD_ONLY_FLAG}`;
	if (!slug) {
		console.error(usage);
		process.exit(1);
	}
	if (!slugGuardOnly && !rawArgs.includes(PRODUCTION_FLAG)) {
		console.error(
			`REFUSED: production promote writes to ${PROD_DEFAULT} (publish may notify subscribers).\n` +
				`Pass ${PRODUCTION_FLAG} only when the operator explicitly requested a production content write.\n` +
				`Add ${DRAFT_ONLY_FLAG} to skip content_publish.\n` +
				usage,
		);
		process.exit(1);
	}

	if (skip.error) {
		console.error(skip.error);
		process.exit(1);
	}

	const stagingUrl = process.env.EMDASH_STAGING_URL || STAGING_DEFAULT;
	const prodUrl = process.env.EMDASH_PRODUCTION_URL || PROD_DEFAULT;
	const prodAuth = resolveEmDashBearer(prodUrl);
	const prodToken = prodAuth.token;

	// Weekly slug guard FIRST: before the backup gate (a refusal costs no backup), any staging
	// read, media upload or production write. Read-only on production.
	{
		const refusal = await weeklySlugGuard(prodUrl, prodToken, collection, slug);
		if (refusal) {
			console.error(refusal);
			process.exit(SLUG_GUARD_REFUSED_EXIT);
		}
	}
	if (slugGuardOnly) {
		console.log(`PASS: weekly slug guard for ${collection}/${slug} (production token from ${prodAuth.source}).`);
		return;
	}

	const repoRootForGate = join(__dirname, "..", "..");
	if (skip.skip) {
		console.error(SKIP_BACKUP_BANNER);
		console.error(`Reason: ${skip.reason}`);
		const metaDir = join(repoRootForGate, ".release", "rollback-branches");
		mkdirSync(metaDir, { recursive: true });
		const record = buildSkipRecord({ collection, slug, reason: skip.reason ?? "", draftOnly });
		const stamp = record.createdAtUtc.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
		const recordPath = join(metaDir, `${stamp}-SKIPPED-${collection}-${slug}.json`);
		writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
		console.error(`Skip record written: ${recordPath}`);
	} else {
		const verifyScript = join(__dirname, "verify-production-emdash-backup.mjs");
		const gate = spawnSync(
			process.execPath,
			[verifyScript, "--check-metadata", "auto", "--max-age-hours", "24"],
			{ cwd: repoRootForGate, encoding: "utf8" },
		);
		if (gate.stdout) process.stdout.write(gate.stdout);
		if (gate.stderr) process.stderr.write(gate.stderr);
		if (gate.status !== 0) {
			console.error(
				"REFUSED: no fresh verified production EmDash backup proven to be the live Worker's DB.\n" +
					"Step 0 (no production wrangler): pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction -NoWorkerProxy -UseNativeTurso -SkipFileExport\n" +
					"   (with production wrangler: pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction)\n" +
					"Then commit freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json\n" +
					"Or use: pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug <slug> -AllowProduction\n" +
					`Emergency only: ${SKIP_BACKUP_VERIFY_FLAG}="<why the backup cannot run>" (writes a skip record)`,
			);
			process.exit(1);
		}
	}

	const stagingAuth = resolveEmDashBearer(stagingUrl);
	const stagingToken = stagingAuth.token;
	console.log(`Staging token from ${stagingAuth.source}; production token from ${prodAuth.source}.`);

	const repoRoot = join(__dirname, "..", "..");
	const webDir = join(repoRoot, "web");
	const tmpDir = join(webDir, ".tmp");
	if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true });

	const fullPath = join(tmpDir, `promote-${collection}-${slug}-full.json`);
	const dataPath = join(tmpDir, `promote-${collection}-${slug}-data.json`);

	// 1) Staging snapshot: MCP only (preserves Portable Text in data.content).
	let stagingDoc;
	let stagingFetchMeta = { source: "mcp" };
	try {
		const { item } = await emdashMcpContentGet(stagingUrl, stagingToken, { collection, id: slug });
		stagingDoc = stagingDocFromMcpItem(collection, item);
		if (stagingDoc.slug && stagingDoc.slug !== slug) {
			throw new Error(
				`Slug mismatch: argument "${slug}" but staging post slug is "${stagingDoc.slug}". ` +
					`Promote uses identical slug on staging and production — do not rename.`,
			);
		}
		const c = stagingDoc.data?.content;
		if (!isPortableTextShape(c)) {
			throw new Error(`MCP returned non-array data.content (${typeof c})`);
		}
	} catch (e) {
		console.error(e?.message ?? e);
		process.exit(1);
	}

	writeFileSync(
		fullPath,
		JSON.stringify({ ...stagingDoc, _promoteStagingFetch: stagingFetchMeta }, null, 2),
		"utf8",
	);
	/** Deep clone so we never mutate the staging snapshot on disk */
	const payloadData = structuredClone(stagingDoc.data);
	delete payloadData._rev;

	let payloadSeo =
		stagingDoc.seo && typeof stagingDoc.seo === "object"
			? structuredClone(stagingDoc.seo)
			: defaultSeoPayload();

	// #258: both share images under 1,000,000 bytes, checked on the staging files before any upload or write.
	await checkSocialImages({ data: payloadData, seo: payloadSeo }, emdashImageReader(stagingUrl, stagingToken));

	const mediaCache = new Map();

	// 1b) Preflight (read-only MCP) BEFORE any media upload or write: does production have the square-card field?
	const squarePlan = await planSquareCardPromotion(payloadData, () =>
		emdashMcpToolsCall(prodUrl, prodToken, "schema_get_collection", { slug: collection }),
	);
	const dropSquareCard = squarePlan.action === "drop";
	if (squarePlan.warning) console.warn(`WARNING: ${squarePlan.warning}`);

	// 2) Remap featured_image to production media *before* create/update (staging ids are not valid in prod)
	const fi0 = payloadData.featured_image;
	if (fi0 && typeof fi0 === "object" && fi0.id) {
		const ok = await mediaExists(prodUrl, prodToken, fi0.id);
		if (!ok) {
			const sk = fi0.meta?.storageKey;
			if (!sk) throw new Error("featured_image missing meta.storageKey; cannot download from staging");
			const buf = await downloadStagingMediaFile(stagingUrl, sk);
			const filename = fi0.filename || "promoted-featured.jpg";
			const uploaded = await uploadMediaProd(prodUrl, prodToken, buf, filename, fi0.alt ?? "");
			payloadData.featured_image = featuredFromUploadItem(uploaded, fi0);
		}
	}

	// 2b) Remap social_image (legacy field): staging media ids are not valid in prod
	const si0 = payloadData.social_image;
	if (si0 && typeof si0 === "object" && si0.id) {
		const ok = await mediaExists(prodUrl, prodToken, si0.id);
		if (!ok) {
			const sk = si0.meta?.storageKey;
			if (!sk) throw new Error("social_image missing meta.storageKey; cannot download from staging");
			const buf = await downloadStagingMediaFile(stagingUrl, sk);
			const filename = si0.filename || "promoted-social.png";
			const uploaded = await uploadMediaProd(prodUrl, prodToken, buf, filename, si0.alt ?? "");
			payloadData.social_image = featuredFromUploadItem(uploaded, si0);
		}
	}

	// 2c) Remap seo.image (OG / share card): same as social_image
	const ogi0 = payloadSeo.image;
	if (ogi0 && typeof ogi0 === "object" && ogi0.id) {
		const ok = await mediaExists(prodUrl, prodToken, ogi0.id);
		if (!ok) {
			const sk = ogi0.meta?.storageKey;
			if (!sk) throw new Error("seo.image missing meta.storageKey; cannot download from staging");
			const buf = await downloadStagingMediaFile(stagingUrl, sk);
			const filename = ogi0.filename || "promoted-og.png";
			const uploaded = await uploadMediaProd(prodUrl, prodToken, buf, filename, ogi0.alt ?? "");
			payloadSeo.image = featuredFromUploadItem(uploaded, ogi0);
		}
	}

	// 2d) Prefer seo.image; copy legacy social_image into seo.image when SEO image is empty
	if ((payloadSeo.image === null || payloadSeo.image === undefined) && payloadData.social_image != null) {
		payloadSeo.image = structuredClone(payloadData.social_image);
	}

	// 2e) Inline Portable Text images (staging /file/ paths → production uploads)
	await remapPortableTextMedia(stagingUrl, prodUrl, prodToken, payloadData.content, mediaCache);

	// 2f) seo.image (wide card) as admin file path string (not MediaReference object)
	await remapSeoImageString(stagingUrl, prodUrl, prodToken, payloadSeo, mediaCache);

	// 2g) Companion square SEO card (`data.seo_image_square`). EmDash seo.image is a single string.
	// Production only has the field once its schema migration is applied; the preflight ran before any upload.
	if (dropSquareCard) {
		delete payloadData[SEO_IMAGE_SQUARE_FIELD];
	} else {
		await remapSeoImageSquare(payloadData, (storageKey, filename) =>
			ensureProdMediaFile(stagingUrl, prodUrl, prodToken, storageKey, filename, "", mediaCache),
		);
	}

	writeFileSync(dataPath, JSON.stringify(payloadData), "utf8");

	// 3) Create or update production (MCP). Re-check existence (the guard above ran earlier).
	const exists = await prodEntryExists(prodUrl, prodToken, collection, slug);
	{
		const refusal = await weeklySlugGuard(prodUrl, prodToken, collection, slug);
		if (refusal) {
			console.error(refusal);
			process.exit(SLUG_GUARD_REFUSED_EXIT);
		}
	}
	if (!exists) {
		await emdashMcpToolsCall(prodUrl, prodToken, "content_create", {
			collection,
			slug,
			data: payloadData,
			status: "draft",
		});
		const revSeo = await prodContentRev(prodUrl, prodToken, collection, slug);
		await emdashMcpToolsCall(prodUrl, prodToken, "content_update", {
			collection,
			id: slug,
			seo: payloadSeo,
			_rev: revSeo,
		});
	} else {
		const rev = await prodContentRev(prodUrl, prodToken, collection, slug);
		await emdashMcpToolsCall(prodUrl, prodToken, "content_update", {
			collection,
			id: slug,
			data: payloadData,
			seo: payloadSeo,
			_rev: rev,
		});
	}

	// 4) Bylines (MCP content_update)
	const bylineId = stagingDoc.primaryBylineId;
	if (bylineId) {
		const revBl = await prodContentRev(prodUrl, prodToken, collection, slug);
		await emdashMcpToolsCall(prodUrl, prodToken, "content_update", {
			collection,
			id: slug,
			bylines: [{ bylineId }],
			_rev: revBl,
		});
	}

	// 5) Publish (MCP) — skipped when operator asked to hold off publishing
	if (draftOnly) {
		console.warn(
			`DRAFT-ONLY: skipped content_publish for ${collection}/${slug}. Live readers still see the previous revision (or 404 if new).`,
		);
	} else {
		// EmDash requires _rev from a fresh content_get; no publishedAt so first publish stamps now.
		// #258: and again on what production would now publish (it may keep images staging does not have).
		const { item: pending } = await emdashMcpContentGet(prodUrl, prodToken, { collection, id: slug });
		await checkSocialImages(pending, emdashImageReader(prodUrl, prodToken)).catch((e) => {
			throw new Error(`${e.message}\n${collection}/${slug} was updated on production but NOT published.`);
		});
		const revPub = await prodContentRev(prodUrl, prodToken, collection, slug);
		await emdashMcpToolsCall(prodUrl, prodToken, "content_publish", { collection, id: slug, _rev: revPub });
	}

	// 6) Verify (MCP content_get)
	const { item: outItem } = await emdashMcpContentGet(prodUrl, prodToken, { collection, id: slug });
	if (!draftOnly && outItem.status !== "published") {
		throw new Error(`Expected published status after promote; got ${outItem.status}`);
	}
	if (draftOnly && outItem.status === "published" && !outItem.draftRevisionId) {
		// Existing published entry updated into a draft revision — status stays published until next publish.
		console.log("Note: production entry remains live; new body is a draft revision until publish.");
	}
	console.log(
		JSON.stringify(
			{
				ok: true,
				draftOnly,
				status: outItem.status ?? null,
				draftRevisionId: outItem.draftRevisionId ?? null,
				slug: outItem.slug,
				primaryBylineId: outItem.primaryBylineId ?? null,
				byline: outItem.byline?.displayName ?? null,
				featuredMediaId: outItem.data?.featured_image?.id ?? null,
				url: `${prodUrl}/posts/${slug}`,
			},
			null,
			2,
		),
	);
	if (skip.skip) {
		console.error(SKIP_BACKUP_BANNER);
		console.error("Promote finished WITHOUT a verified production backup (--skip-backup-verify). Record this in the run log.");
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
