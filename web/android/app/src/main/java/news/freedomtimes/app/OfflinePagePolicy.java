package news.freedomtimes.app;

import java.util.List;

/**
 * Decisions for the bundled offline page (#350, {@code cap-web/offline.html}), kept free of Android
 * types so they are unit-tested ({@code OfflinePagePolicyTest}).
 */
final class OfflinePagePolicy {
	/** Relative target of the page's "Try again" link. The page can't know which site is chosen. */
	static final String RETRY_PATH = "ft-retry";

	/** {@link #back}: leave the app. */
	static final int BACK_LEAVE = 0;
	/** {@link #back}: nothing to do with the offline page; let Back behave as usual. */
	static final int BACK_DEFAULT = 1;

	private OfflinePagePolicy() {
	}

	/** True when {@code url} is the "Try again" link of the offline page at {@code errorUrl}. */
	static boolean isRetryLink(String url, String errorUrl) {
		if (url == null || errorUrl == null) {
			return false;
		}
		return url.equals(errorUrl.substring(0, errorUrl.lastIndexOf('/') + 1) + RETRY_PATH);
	}

	/**
	 * The address that failed, if it is on Freedom Times or the app's own origin, else the start page.
	 * The link that launched the app also goes to the start page: the site opens it itself from
	 * {@code getLaunchUrl()} and remembers that it did, so loading it here would open it twice (a
	 * single-use sign-in link would then fail).
	 */
	static String retryUrl(String failedUrl, String launchUrl, String appUrl) {
		if (failedUrl == null || failedUrl.equals(launchUrl)) {
			return appUrl;
		}
		String origin = PullToRefreshPolicy.originOf(failedUrl);
		boolean ours = origin != null
			&& (AppEnvironment.forUrl(failedUrl) != null || origin.equals(PullToRefreshPolicy.originOf(appUrl)));
		return ours ? failedUrl : appUrl;
	}

	/**
	 * What Back does, given the WebView's history. The offline page is never gone back to, and Back
	 * on it leaves the app (the entry before it may be the failed page, which would only fail again).
	 *
	 * @return {@link #BACK_LEAVE}, {@link #BACK_DEFAULT}, or a negative number of history steps
	 */
	static int back(List<String> history, int current, String errorUrl) {
		if (errorUrl == null || current < 0 || current >= history.size()) {
			return BACK_DEFAULT;
		}
		if (errorUrl.equals(history.get(current))) {
			return BACK_LEAVE;
		}
		int target = current - 1;
		if (target < 0 || !errorUrl.equals(history.get(target))) {
			return BACK_DEFAULT;
		}
		while (target >= 0 && errorUrl.equals(history.get(target))) {
			target--;
		}
		return target < 0 ? BACK_LEAVE : target - current;
	}
}
