package news.freedomtimes.app;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * Capacitor's client shows {@code server.errorPath} when the main page can't load (#350). This adds
 * the page's "Try again", which loads the site the bridge was created for (#149).
 */
final class OfflinePageWebViewClient extends BridgeWebViewClient {
	private final Bridge bridge;

	OfflinePageWebViewClient(Bridge bridge) {
		super(bridge);
		this.bridge = bridge;
	}

	@Override
	public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
		if (OfflinePagePolicy.isRetry(request.getUrl().toString(), bridge.getErrorUrl())) {
			view.loadUrl(bridge.getAppUrl());
			return true;
		}
		return super.shouldOverrideUrlLoading(view, request);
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
