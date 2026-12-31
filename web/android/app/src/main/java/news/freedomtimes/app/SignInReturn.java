package news.freedomtimes.app;

import java.net.URI;

/**
 * Keeps a newsletter email link through a staging sign-in (#327). The app's sign-in does not return to
 * the page asked for, so the link is held here and loaded again once the sign-in comes back. Free of
 * Android types so it is unit-tested ({@code SignInReturnTest}). Held in memory only.
 */
final class SignInReturn {
	/** After this, a later sign-in no longer jumps to the link. */
	static final long HOLD_MS = 15 * 60 * 1000;
	private static final String CALLBACK = "news.freedomtimes.app://auth/callback";

	private String link;
	private long heldAt;
	private boolean signedIn;

	static boolean isSignInCallback(String url) {
		return url != null && url.startsWith(CALLBACK);
	}

	/** An email link is about to load. Only staging links need holding: production's page is public. */
	void hold(String url, long now) {
		forget();
		if (AppEnvironment.forUrl(url) == AppEnvironment.STAGING) {
			link = url;
			heldAt = now;
		}
	}

	void onSignInCallback() {
		signedIn = link != null;
	}

	/** The link to load now, or null. */
	String onPageLoaded(String pageUrl, long now) {
		if (link == null) {
			return null;
		}
		if (now - heldAt > HOLD_MS) {
			forget();
			return null;
		}
		if (AppEnvironment.forUrl(pageUrl) != AppEnvironment.STAGING) {
			return null;
		}
		String path;
		String query;
		try {
			URI uri = new URI(pageUrl);
			path = uri.getPath();
			query = uri.getQuery();
		} catch (Exception e) {
			return null;
		}
		if (!signedIn) {
			// The newsletter page itself loaded, so the link needed no sign-in.
			if (path.startsWith(NewsletterPolicy.PAGE_PATH)) {
				forget();
			}
			return null;
		}
		if (path.startsWith("/auth/")) {
			return null;
		}
		String held = link;
		forget();
		// A refused sign-in lands on /?denied=1: leave that message on screen.
		return query != null && query.contains("denied=") ? null : held;
	}

	private void forget() {
		link = null;
		signedIn = false;
	}
}
