/**
 * "Post to Reddit" panel (#19): a prefilled Reddit submit link (title and the
 * public article URL) that a person opens and posts by hand. There is no
 * Reddit API, no key and no automatic posting, so nothing is sent or recorded
 * from here and the panel is the same on production, staging and local dev.
 */
import { assertSharePanelAccess, type PanelResponse, ShareAccessError, type SharePanelRequest } from './panel';
import { articleUrl, type SharePostSnapshot, truncateGraphemes } from './policy';

export const REDDIT_SUBMIT_URL = 'https://www.reddit.com/submit';
/** Reddit's post title limit. */
export const REDDIT_TITLE_MAX = 300;

export interface RedditDraft {
	title: string;
	url: string;
}

export function buildRedditDraft(input: { title: string; url: string }): RedditDraft {
	return { title: truncateGraphemes(input.title.trim(), REDDIT_TITLE_MAX), url: input.url };
}

/** Prefilled submit page. Opening it does not post; the person picks where and presses Post. */
export function redditIntentUrl(draft: RedditDraft): string {
	const url = new URL(REDDIT_SUBMIT_URL);
	url.searchParams.set('url', draft.url);
	url.searchParams.set('title', draft.title);
	return url.toString();
}

/** Same admin-only, post-editor-only access rules as the X and Bluesky panels. */
export async function handleRedditPanel(
	req: Pick<SharePanelRequest, 'ui' | 'user'>,
	deps: { getPost(id: string): Promise<SharePostSnapshot | null> },
): Promise<PanelResponse> {
	const { postId } = assertSharePanelAccess(req);
	const post = await deps.getPost(postId);
	if (!post) throw new ShareAccessError(404, 'NOT_FOUND', 'Post not found.');
	if (post.status !== 'published' || !post.slug) {
		return { blocks: [{ type: 'context', text: 'Publish this post first. Only published posts can be shared to Reddit.' }] };
	}
	const draft = buildRedditDraft({ title: post.title, url: articleUrl(post.slug) });
	return {
		blocks: [
			{ type: 'context', text: 'Opens Reddit with this title and link filled in. You choose the community and press Post. The link always points at the live site (freedomtimes.news).' },
			{ type: 'code', code: `${draft.title}\n\n${draft.url}` },
			{
				type: 'actions',
				elements: [{ type: 'link', label: 'Open Reddit to post', target: { kind: 'external', url: redditIntentUrl(draft) } }],
			},
		],
	};
}
