/**
 * Check one entry's share images against the 1,000,000 byte limit (#258). Read-only.
 *
 *   node web/scripts/check-social-images.mjs <origin> <collection> <slug-or-id>
 *
 * Token: as for emdash-mcp-tools-call.mjs.
 */
import { checkSocialImages, emdashImageReader } from "../src/lib/social-image-size.mjs";
import { emdashMcpContentGet } from "./emdash-mcp-client.mjs";
import { resolveEmDashBearer } from "./lib/emdash-mcp-auth.mjs";

const [origin, collection, id] = process.argv.slice(2);
if (!origin || !collection || !id) {
	console.error("Usage: node web/scripts/check-social-images.mjs <origin> <collection> <slug-or-id>");
	process.exit(1);
}

try {
	const url = origin.replace(/\/$/, "");
	const { token } = resolveEmDashBearer(url);
	const { item } = await emdashMcpContentGet(url, token, { collection, id });
	if (!item) throw new Error(`cannot read ${collection}/${id}`);
	const checked = await checkSocialImages(item, emdashImageReader(url, token));
	if (!checked.length) console.log("No share images on this entry.");
	for (const { label, bytes } of checked) console.log(`OK ${label}: ${bytes} bytes`);
} catch (e) {
	console.error(e?.message ?? e);
	process.exit(1);
}
