package news.freedomtimes.app;

import android.webkit.WebBackForwardList;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;

import java.util.ArrayList;
import java.util.List;

/** Keeps Back from returning to, or getting stuck on, the offline page (#350). */
final class OfflinePageBack {
	private OfflinePageBack() {
	}

	static void install(AppCompatActivity activity, WebView webView, String errorUrl) {
		activity.getOnBackPressedDispatcher().addCallback(activity, new OnBackPressedCallback(true) {
			@Override
			public void handleOnBackPressed() {
				WebBackForwardList list = webView.copyBackForwardList();
				List<String> history = new ArrayList<>();
				for (int i = 0; i < list.getSize(); i++) {
					history.add(list.getItemAtIndex(i).getUrl());
				}
				int back = OfflinePagePolicy.back(history, list.getCurrentIndex(), errorUrl);
				if (back == OfflinePagePolicy.BACK_LEAVE) {
					activity.moveTaskToBack(true);
				} else if (back == OfflinePagePolicy.BACK_DEFAULT) {
					// Hand on to the next handler (the App plugin's).
					setEnabled(false);
					activity.getOnBackPressedDispatcher().onBackPressed();
					setEnabled(true);
				} else {
					webView.goBackOrForward(back);
				}
			}
		});
	}
}
