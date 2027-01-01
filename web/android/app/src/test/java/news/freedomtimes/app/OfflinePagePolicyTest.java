package news.freedomtimes.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class OfflinePagePolicyTest {
	private static final String ERROR_URL = "https://localhost/offline.html";

	@Test
	public void retryLinkOfTheOfflinePage() {
		assertTrue(OfflinePagePolicy.isRetry("https://localhost/ft-retry", ERROR_URL));
		assertTrue(OfflinePagePolicy.isRetry("http://localhost/ft-retry", "http://localhost/offline.html"));
	}

	@Test
	public void otherUrlsLoadNormally() {
		assertFalse(OfflinePagePolicy.isRetry("https://freedomtimes.news/ft-retry", ERROR_URL));
		assertFalse(OfflinePagePolicy.isRetry(ERROR_URL, ERROR_URL));
		assertFalse(OfflinePagePolicy.isRetry("https://localhost/ft-retry", null));
		assertFalse(OfflinePagePolicy.isRetry(null, ERROR_URL));
	}
}
