/**
 * #258 gate for the generic MCP helper: before `content_publish` / `content_schedule`, read the post
 * and check its share images. Cursor's MCP tools do not pass through here (see the promotion runbook).
 */
import { emdashMcpContentGet } from "../emdash-mcp-client.mjs";
import { checkSocialImages, emdashImageReader } from "./social-image-size.mjs";

const PUBLISHING_TOOLS = new Set(["content_publish", "content_schedule"]);

export async function checkPublishSocialImages(
	url,
	token,
	toolName,
	toolArgs,
	{ getContent = emdashMcpContentGet, readBytes = emdashImageReader(url, token) } = {},
) {
	if (!PUBLISHING_TOOLS.has(toolName)) return;
	const { item } = await getContent(url, token, { collection: toolArgs?.collection, id: toolArgs?.id });
	if (!item) throw new Error(`STOPPED: cannot read ${toolArgs?.collection}/${toolArgs?.id} to check its social images`);
	await checkSocialImages(item, readBytes);
}
