package news.freedomtimes.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class SignInReturnTest {
	private static final String STAGING = "https://staging.freedomtimes.news";
	private static final String LINK = STAGING + "/newsletter?token=abc";
	private static final String WALL = STAGING + "/?next=%2Fnewsletter%3Ftoken%3Dabc";

	@Test
	public void theLinkComesBackAfterSignInOnce() {
		SignInReturn held = new SignInReturn();
		held.hold(LINK, 0);
		assertNull(held.onPageLoaded(WALL, 1));
		held.onSignInCallback();
		assertNull(held.onPageLoaded(STAGING + "/auth/callback?code=x", 2));
		assertEquals(LINK, held.onPageLoaded(STAGING + "/homepage", 3));
		assertNull(held.onPageLoaded(STAGING + "/homepage", 4));
	}

	@Test
	public void nothingIsHeldWhenTheLinkOpenedWithoutSigningIn() {
		SignInReturn held = new SignInReturn();
		held.hold(LINK, 0);
		assertNull(held.onPageLoaded(LINK, 1));
		held.onSignInCallback();
		assertNull(held.onPageLoaded(STAGING + "/homepage", 2));
	}

	@Test
	public void anOldLinkARefusedSignInOrAProductionLinkIsNotReloaded() {
		SignInReturn old = new SignInReturn();
		old.hold(LINK, 0);
		old.onSignInCallback();
		assertNull(old.onPageLoaded(STAGING + "/homepage", SignInReturn.HOLD_MS + 1));

		SignInReturn denied = new SignInReturn();
		denied.hold(LINK, 0);
		denied.onSignInCallback();
		assertNull(denied.onPageLoaded(STAGING + "/?denied=1", 1));
		assertNull(denied.onPageLoaded(STAGING + "/homepage", 2));

		SignInReturn production = new SignInReturn();
		production.hold("https://freedomtimes.news/newsletter?token=abc", 0);
		production.onSignInCallback();
		assertNull(production.onPageLoaded(STAGING + "/homepage", 1));
	}

	@Test
	public void onlyTheAuthCallbackCountsAsSigningIn() {
		assertTrue(SignInReturn.isSignInCallback("news.freedomtimes.app://auth/callback?code=x&state=y"));
		assertFalse(SignInReturn.isSignInCallback("news.freedomtimes.app://auth/magic-link/verify?token=x"));
		assertFalse(SignInReturn.isSignInCallback(LINK));
		assertFalse(SignInReturn.isSignInCallback(null));
	}
}
