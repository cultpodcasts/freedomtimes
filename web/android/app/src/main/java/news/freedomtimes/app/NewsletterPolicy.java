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

	/** Only staging is built with the newsletter today; production gets it with #232. */
	static boolean hasNewsletter(AppEnvironment env) {
		return env == AppEnvironment.STAGING;
	}

	/**
	 * Whether the app offers the newsletter link: the app is set to a site with the newsletter and that
	 * site is on screen. Not when a link merely opened a staging page in a production-set app, where
	 * the staging sign-in can't finish.
	 */
	static boolean shouldShowLink(AppEnvironment active, String currentUrl) {
		if (!hasNewsletter(active)) {
			return false;
		}
		AppEnvironment onScreen = AppEnvironment.forUrl(currentUrl);
		return onScreen == null || onScreen == active;
	}

	/**
	 * A link from a newsletter email (confirm or unsubscribe) on either site. The app leaves these to
	 * the browser: the phone may be set to the other site, and signing in to locked staging inside the
	 * app does not return to the link, which would lose the token.
	 */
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
}
