package news.freedomtimes.app;

/**
 * Decisions for the bundled offline page (#350, {@code cap-web/offline.html}), kept free of Android
 * types so they are unit-tested ({@code OfflinePagePolicyTest}).
 */
final class OfflinePagePolicy {
	/** Relative target of the page's "Try again" link. The page can't know which site is chosen. */
	static final String RETRY_PATH = "ft-retry";

	private OfflinePagePolicy() {
	}

	/** True when {@code url} is the "Try again" link of the offline page at {@code errorUrl}. */
	static boolean isRetry(String url, String errorUrl) {
		if (url == null || errorUrl == null) {
			return false;
		}
		return url.equals(errorUrl.substring(0, errorUrl.lastIndexOf('/') + 1) + RETRY_PATH);
	}
}
