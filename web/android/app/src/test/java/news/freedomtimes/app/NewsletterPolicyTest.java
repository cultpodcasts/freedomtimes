package news.freedomtimes.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class NewsletterPolicyTest {
	private static final String PROD = "https://freedomtimes.news";
	private static final String STAGING = "https://staging.freedomtimes.news";

	@Test
	public void theLinkShowsOnlyWhereTheNewsletterExists() {
		assertTrue(NewsletterPolicy.shouldShowLink(AppEnvironment.STAGING, STAGING + "/homepage"));
		assertTrue("before the first page loads", NewsletterPolicy.shouldShowLink(AppEnvironment.STAGING, null));
		assertFalse(NewsletterPolicy.shouldShowLink(AppEnvironment.STAGING, PROD + "/"));
		assertFalse(NewsletterPolicy.shouldShowLink(AppEnvironment.PRODUCTION, PROD + "/"));
		assertFalse("a staging link in a production-set app", NewsletterPolicy.shouldShowLink(AppEnvironment.PRODUCTION, STAGING + "/"));
		assertFalse(NewsletterPolicy.shouldShowLink(null, STAGING + "/"));
	}

	@Test
	public void emailedLinksOnBothSitesAreRecognised() {
		for (String origin : new String[] { PROD, STAGING }) {
			assertTrue(NewsletterPolicy.isEmailLink(origin + "/newsletter?token=abc123"));
			assertTrue(NewsletterPolicy.isEmailLink(origin + "/newsletter/?token=abc123"));
			assertTrue(NewsletterPolicy.isEmailLink(origin + "/newsletter?unsubscribe=u1.aaa.weekly.bbb"));
			assertTrue(NewsletterPolicy.isEmailLink(origin + "/newsletter?utm_source=x&token=abc123"));
			assertTrue(NewsletterPolicy.isEmailLink(origin + "/_emdash/api/plugins/emdash-newsletter/unsubscribe?token=u1.a"));
		}
	}

	@Test
	public void onlyAStagingLinkInAnAppNotSetToStagingGoesToTheBrowser() {
		String staging = STAGING + "/newsletter?token=abc";
		String production = PROD + "/newsletter?token=abc";
		assertTrue(NewsletterPolicy.opensInBrowser(AppEnvironment.PRODUCTION, staging));
		assertTrue("custom build", NewsletterPolicy.opensInBrowser(null, staging));
		assertFalse(NewsletterPolicy.opensInBrowser(AppEnvironment.STAGING, staging));
		assertFalse(NewsletterPolicy.opensInBrowser(AppEnvironment.PRODUCTION, production));
		assertFalse(NewsletterPolicy.opensInBrowser(AppEnvironment.STAGING, production));
		assertFalse(NewsletterPolicy.opensInBrowser(AppEnvironment.PRODUCTION, STAGING + "/some-article"));
	}

	@Test
	public void theOneClickUnsubscribeAddressOpensThePage() {
		for (String origin : new String[] { PROD, STAGING }) {
			assertEquals(
				origin + "/newsletter?unsubscribe=u1.a-b_c.weekly.d",
				NewsletterPolicy.pageUrl(origin + "/_emdash/api/plugins/emdash-newsletter/unsubscribe?token=u1.a-b_c.weekly.d"));
			assertEquals(origin + "/newsletter?token=abc", NewsletterPolicy.pageUrl(origin + "/newsletter?token=abc"));
		}
	}

	@Test
	public void otherLinksAreNotEmailLinks() {
		assertFalse("the signup page itself", NewsletterPolicy.isEmailLink(STAGING + "/newsletter"));
		assertFalse(NewsletterPolicy.isEmailLink(STAGING + "/newsletter?result=ok"));
		assertFalse(NewsletterPolicy.isEmailLink(STAGING + "/newsletter?tokens=abc"));
		assertFalse(NewsletterPolicy.isEmailLink(PROD + "/newsletters?token=abc"));
		assertFalse(NewsletterPolicy.isEmailLink(PROD + "/some-article?token=abc"));
		assertFalse("magic link", NewsletterPolicy.isEmailLink(PROD + "/_emdash/api/auth/magic-link/verify?token=abc"));
		assertFalse(NewsletterPolicy.isEmailLink("https://example.com/newsletter?token=abc"));
		assertFalse(NewsletterPolicy.isEmailLink("news.freedomtimes.app://auth/callback?token=abc"));
		assertFalse(NewsletterPolicy.isEmailLink(null));
	}
}
