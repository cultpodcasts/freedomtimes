package news.freedomtimes.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import java.util.Set;

import org.junit.Test;

public class OfflinePagePolicyTest {
	private static final String ERROR_URL = "https://localhost/offline.html";
	private static final String HOME = "https://freedomtimes.news";
	private static final String ARTICLE = "https://freedomtimes.news/posts/a";
	private static final Set<String> NONE = Collections.emptySet();

	@Test
	public void retryLinkOfTheOfflinePage() {
		assertTrue(OfflinePagePolicy.isRetryLink("https://localhost/ft-retry", ERROR_URL));
		assertTrue(OfflinePagePolicy.isRetryLink("http://localhost/ft-retry", "http://localhost/offline.html"));
	}

	@Test
	public void otherUrlsLoadNormally() {
		assertFalse(OfflinePagePolicy.isRetryLink("https://freedomtimes.news/ft-retry", ERROR_URL));
		assertFalse(OfflinePagePolicy.isRetryLink(ERROR_URL, ERROR_URL));
		assertFalse(OfflinePagePolicy.isRetryLink("https://localhost/ft-retry", null));
		assertFalse(OfflinePagePolicy.isRetryLink(null, ERROR_URL));
	}

	@Test
	public void retryOpensWhatFailed() {
		String email = "https://staging.freedomtimes.news/newsletter?token=t";
		assertEquals(ARTICLE, OfflinePagePolicy.retryUrl(ARTICLE, NONE, HOME));
		assertEquals(email, OfflinePagePolicy.retryUrl(email, NONE, HOME));
		assertEquals("http://10.0.2.2:4321/a",
			OfflinePagePolicy.retryUrl("http://10.0.2.2:4321/a", NONE, "http://10.0.2.2:4321"));
	}

	@Test
	public void retryOtherwiseOpensTheStartPage() {
		assertEquals(HOME, OfflinePagePolicy.retryUrl(null, NONE, HOME));
		assertEquals(HOME, OfflinePagePolicy.retryUrl("https://example.com/a", NONE, HOME));
		assertEquals(HOME, OfflinePagePolicy.retryUrl(ERROR_URL, NONE, HOME));
		// The site opens the launch link itself, once.
		assertEquals(HOME, OfflinePagePolicy.retryUrl(ARTICLE, Collections.singleton(ARTICLE), HOME));
	}

	@Test
	public void signInLinkTappedOnTheOfflinePageIsLeftToTheSite() {
		String verify = "https://freedomtimes.news/_emdash/api/auth/magic-link/verify?token=t";
		// Claimed on the offline page's origin, so the site's kept appUrlOpen event will open it.
		assertFalse(OfflinePagePolicy.claimHolds(ERROR_URL, verify));
		assertEquals(HOME, OfflinePagePolicy.retryUrl(verify, Collections.singleton(verify), HOME));
	}

	@Test
	public void aClaimHoldsOnlyOnTheLinksOrigin() {
		assertTrue(OfflinePagePolicy.claimHolds(HOME + "/_emdash/admin/login", ARTICLE));
		assertFalse(OfflinePagePolicy.claimHolds("https://staging.freedomtimes.news/", ARTICLE));
		assertFalse(OfflinePagePolicy.claimHolds("about:blank", ARTICLE));
		assertFalse(OfflinePagePolicy.claimHolds(null, ARTICLE));
	}

	@Test
	public void backOnTheOfflinePageLeavesTheApp() {
		assertEquals(OfflinePagePolicy.BACK_LEAVE, back(0, ERROR_URL));
		assertEquals(OfflinePagePolicy.BACK_LEAVE, back(1, HOME, ERROR_URL));
	}

	@Test
	public void backNeverReturnsToTheOfflinePage() {
		assertEquals(OfflinePagePolicy.BACK_LEAVE, back(1, ERROR_URL, HOME));
		assertEquals(OfflinePagePolicy.BACK_LEAVE, back(2, ERROR_URL, ERROR_URL, HOME));
		assertEquals(-2, back(2, ARTICLE, ERROR_URL, HOME));
		assertEquals(-3, back(3, ARTICLE, ERROR_URL, ERROR_URL, HOME));
	}

	@Test
	public void backIsUnchangedAwayFromTheOfflinePage() {
		assertEquals(OfflinePagePolicy.BACK_DEFAULT, back(0, HOME));
		assertEquals(OfflinePagePolicy.BACK_DEFAULT, back(2, ERROR_URL, HOME, ARTICLE));
		assertEquals(OfflinePagePolicy.BACK_DEFAULT, back(-1));
		assertEquals(OfflinePagePolicy.BACK_DEFAULT,
			OfflinePagePolicy.back(Arrays.asList(ERROR_URL), 0, null));
	}

	private static int back(int current, String... history) {
		return OfflinePagePolicy.back(Arrays.asList(history), current, ERROR_URL);
	}
}
