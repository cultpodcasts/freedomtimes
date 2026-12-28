/**
 * #258 gate for the generic MCP helper: before a call that publishes, schedules or sets a share
 * image, check the images the entry would then have. Other MCP clients do not pass through here; the
 * `ft-social-image-gate` plugin covers their publish and schedule calls (see the promotion runbook).
 */
import { checkSocialImages, emdashImageReader } from "../../src/lib/social-image-size.mjs";
import { emdashMcpContentGet } from "../emdash-mcp-client.mjs";

function needsCheck(toolName, args) {
	if (toolName === "content_publish" || toolName === "content_schedule") return true;
	if (toolName !== "content_create" && toolName !== "content_update") return false;
	// `status: "published"` publishes; `seo` is written straight to the live entry.
	return args.status === "published" || Boolean(args.seo?.image) || Boolean(args.data?.seo_image_square);
}

export async function checkPublishSocialImages(
	url,
	token,
	toolName,
	toolArgs,
	{ getContent = emdashMcpContentGet, readBytes = emdashImageReader(url, token) } = {},
) {
	const args = toolArgs ?? {};
	if (!needsCheck(toolName, args)) return;
	let item = {};
	if (toolName !== "content_create") {
		const { collection, id, locale } = args;
		({ item } = await getContent(url, token, { collection, id, ...(locale ? { locale } : {}) }));
		if (!item) throw new Error(`STOPPED: cannot read ${collection}/${id} to check its social images`);
	}
	await checkSocialImages(
		{ data: { ...item.data, ...args.data }, seo: { ...item.seo, ...args.seo } },
		readBytes,
	);
}
