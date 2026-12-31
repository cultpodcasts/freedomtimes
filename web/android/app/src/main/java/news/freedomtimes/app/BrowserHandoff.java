package news.freedomtimes.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.util.Log;

/**
 * Opens one of our own links in the phone's browser (#327). A plain VIEW intent would come straight
 * back to this app (verified App Links), so the browser's package is named explicitly. Needs the
 * {@code <queries>} entry in the manifest.
 */
final class BrowserHandoff {
	private static final String TAG = "FTAndroidApp";
	/** Any https site we don't claim: what answers it is a browser. */
	private static final String PROBE = "https://example.com/";

	private BrowserHandoff() {
	}

	/** The default browser, else any browser, else null. */
	static String findBrowser(Context context) {
		PackageManager packages = context.getPackageManager();
		Intent probe = new Intent(Intent.ACTION_VIEW, Uri.parse(PROBE)).addCategory(Intent.CATEGORY_BROWSABLE);
		ResolveInfo preferred = packages.resolveActivity(probe, PackageManager.MATCH_DEFAULT_ONLY);
		String chosen = null;
		for (ResolveInfo candidate : packages.queryIntentActivities(probe, PackageManager.MATCH_ALL)) {
			String name = candidate.activityInfo.packageName;
			if (context.getPackageName().equals(name)) {
				continue;
			}
			// With no default set, resolveActivity names the system chooser, which is not in the list.
			if (preferred != null && preferred.activityInfo.packageName.equals(name)) {
				return name;
			}
			if (chosen == null) {
				chosen = name;
			}
		}
		return chosen;
	}

	static void open(Context context, String browser, String url) {
		try {
			context.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))
				.addCategory(Intent.CATEGORY_BROWSABLE)
				.setPackage(browser)
				.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
		} catch (Exception e) {
			Log.w(TAG, "Could not open the link in the browser", e);
		}
	}
}
