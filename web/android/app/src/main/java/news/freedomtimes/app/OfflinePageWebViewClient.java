package news.freedomtimes.app;

import android.net.Uri;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.util.HashSet;
import java.util.Set;

/**
 * Capacitor's client shows {@code server.errorPath} when the main page can't load (#350). This adds
 * the page's "Try again", which loads the page or link that failed, else the start page of the site
 * the bridge was created for (#149).
 */
final class OfflinePageWebViewClient extends BridgeWebViewClient {
	private final Bridge bridge;
	private String failedUrl;
	private final Set<String> leftToSite = new HashSet<>();

	OfflinePageWebViewClient(Bridge bridge) {
		super(bridge);
		this.bridge = bridge;
	}

	@Override
	public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
		String errorUrl = bridge.getErrorUrl();
		if (!OfflinePagePolicy.isRetryLink(request.getUrl().toString(), errorUrl)) {
			return super.shouldOverrideUrlLoading(view, request);
		}
		// Any other frame or page is ignored. Not passed on: Capacitor would open a browser for it.
		if (request.isForMainFrame() && errorUrl.equals(view.getUrl())) {
			view.loadUrl(retryUrl());
		}
		return true;
	}

	@Override
	public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
		if (request.isForMainFrame()) {
			// Only a GET can be repeated by loading its address.
			failedUrl = "GET".equalsIgnoreCase(request.getMethod()) ? request.getUrl().toString() : null;
		}
		super.onReceivedError(view, request, error);
	}

	/**
	 * A link {@link MainActivity} loaded with no page hook and no claim on the link's origin, for
	 * example from the offline page. The App plugin keeps its {@code appUrlOpen} event until a page
	 * listens, and that page opens it, so "Try again" must not.
	 */
	void leaveToSite(String url) {
		leftToSite.add(url);
	}

	/** What "Try again" (and pull-to-refresh on the offline page) loads. */
	String retryUrl() {
		Uri launch = bridge.getIntentUri();
		Set<String> siteOpens = new HashSet<>(leftToSite);
		if (launch != null) {
			siteOpens.add(launch.toString());
		}
		return OfflinePagePolicy.retryUrl(failedUrl, siteOpens, bridge.getAppUrl());
	}

	/**
	 * Deliberately no super call: Capacitor would also replace any HTTP error response (a 404, a
	 * refused sign-in, a server error) with the offline page. The site's own page is shown instead.
	 * Capacitor's {@code WebViewListener.onReceivedHttpError} is therefore not called; nothing in this
	 * app implements it.
	 */
	@Override
	public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
	}
}
