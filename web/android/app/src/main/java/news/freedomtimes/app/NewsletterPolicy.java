package news.freedomtimes.app;

import java.net.URI;

/**
 * Newsletter decisions (#327), kept free of Android types so they are unit-tested
 * ({@code NewsletterPolicyTest}).
 */
final class NewsletterPolicy {
	/** The signup, confirmation and unsubscribe page. */
	static final String PAGE_PATH = "/newsletter";
	/** The one-click unsubscribe address in an email's List-Unsubscribe header; a GET redirects to the page. */
	static final String UNSUBSCRIBE_ROUTE = "/_emdash/api/plugins/emdash-newsletter/unsubscribe";

	private NewsletterPolicy() {
	}

	/** A link from a newsletter email (confirm or unsubscribe) on either site. */
	static boolean isEmailLink(String url) {
		if (AppEnvironment.forUrl(url) == null) {
			return false;
		}
		try {
			URI uri = new URI(url.trim());
			String path = uri.getPath();
			if (UNSUBSCRIBE_ROUTE.equals(path)) {
				return true;
			}
			if (!PAGE_PATH.equals(path) && !(PAGE_PATH + "/").equals(path)) {
				return false;
			}
			String query = uri.getRawQuery();
			if (query == null) {
				return false;
			}
			for (String pair : query.split("&")) {
				String name = pair.split("=", 2)[0];
				if ("token".equals(name) || "unsubscribe".equals(name)) {
					return true;
				}
			}
			return false;
		} catch (Exception e) {
			return false;
		}
	}

	/**
	 * The address to open for an email link. The one-click unsubscribe address answers 401 on locked
	 * staging without a session, with no way to sign in; a GET of it only redirects to the page, so go
	 * to the page directly. Other links are unchanged.
	 */
	static String pageUrl(String link) {
		AppEnvironment env = AppEnvironment.forUrl(link);
		if (env == null) {
			return link;
		}
		try {
			URI uri = new URI(link.trim());
			if (!UNSUBSCRIBE_ROUTE.equals(uri.getPath())) {
				return link;
			}
			String token = "";
			String query = uri.getRawQuery();
			for (String pair : (query == null ? "" : query).split("&")) {
				if (pair.startsWith("token=")) {
					token = pair.substring("token=".length());
					break;
				}
			}
			return env.origin + PAGE_PATH + "?unsubscribe=" + token;
		} catch (Exception e) {
			return link;
		}
	}
}
