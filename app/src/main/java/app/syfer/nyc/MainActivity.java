package app.syfer.nyc;

import android.Manifest;
import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Syfer's Android shell.
 *
 * The whole interface lives in assets/www and runs in a WebView. This class
 * gives it what a web page can't get on its own:
 *  - serves the bundled files from a private https origin (no file:// access),
 *  - relays data requests to NYC Open Data if the page can't reach it directly,
 *  - passes status/navigation bar sizes and light/dark mode to the page,
 *  - wires the system Back gesture, location permission, and Maps/phone links,
 *  - receives places shared from Google Maps and expands their short links.
 */
public class MainActivity extends Activity {

    /** Reserved by Google for apps serving local assets; it never resolves on the internet. */
    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST;
    private static final String DATA_HOST = "https://data.cityofnewyork.us/resource/";
    private static final String INSPECTIONS = "43nn-pn8j"; // restaurant inspection results
    private static final String TAX_LOTS = "64uk-42ks";    // lot centre points, for placing map pins
    private static final int REQ_LOCATION = 1;
    private static final int REQ_ALERT = 2;
    static final String ACTION_OPEN = "app.syfer.nyc.OPEN";
    static final String EXTRA_CAMIS = "camis";

    private WebView web;
    private volatile String envJson = "{\"top\":0,\"right\":0,\"bottom\":0,\"left\":0,\"night\":false}";
    private String envCall = "";
    private boolean backEnabled;
    private Object backCallback; // OnBackInvokedCallback on Android 13+, kept as Object for older devices
    private GeolocationPermissions.Callback pendingGeoCallback;
    private String pendingGeoOrigin;
    private String pendingOpen;  // restaurant id from a tapped alert notification
    private String pendingShare; // JSON of text shared to Syfer, waiting for the page to collect it
    private volatile boolean destroyed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Draw behind the status and navigation bars; the page pads itself.
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarContrastEnforced(false);

        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.window_bg));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // saved restaurants
        s.setGeolocationEnabled(true);         // Nearby tab
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setUserAgentString(s.getUserAgentString() + " Syfer/2.17"); // identify the app to the map tile server
        s.setTextZoom(Math.round(getResources().getConfiguration().fontScale * 100)); // respect system font size

        web.addJavascriptInterface(new Bridge(), "SyferNative");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            updateEnv(bars);
            return insets;
        });

        setContentView(web);
        updateEnv(Insets.NONE);
        if (savedInstanceState == null) readShare(getIntent());
        web.loadUrl(ORIGIN + "/index.html");
    }

    private boolean isNight() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Tell the page how much room the system bars take, in CSS pixels. */
    private void updateEnv(Insets bars) {
        float d = getResources().getDisplayMetrics().density;
        boolean night = isNight();
        float fontScale = getResources().getConfiguration().fontScale;
        envJson = String.format(Locale.US,
                "{\"top\":%.1f,\"right\":%.1f,\"bottom\":%.1f,\"left\":%.1f,\"night\":%b,\"fontScale\":%.2f}",
                bars.top / d, bars.right / d, bars.bottom / d, bars.left / d, night, fontScale);
        envCall = String.format(Locale.US,
                "window.__syferEnv&&window.__syferEnv(%.1f,%.1f,%.1f,%.1f,%b,%.2f)",
                bars.top / d, bars.right / d, bars.bottom / d, bars.left / d, night, fontScale);
        if (web != null) web.evaluateJavascript(envCall, null);
    }

    // ----------------------------------------------------------------- Share

    /** Something was shared to Syfer while it was already open. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readShare(intent);
        web.evaluateJavascript("window.__syferShare&&window.__syferShare();window.__syferOpen&&window.__syferOpen()", null);
    }

    private void readShare(Intent intent) {
        if (intent == null) return;
        if (ACTION_OPEN.equals(intent.getAction())) {
            synchronized (this) {
                pendingOpen = intent.getStringExtra(EXTRA_CAMIS);
            }
            return;
        }
        if (!Intent.ACTION_SEND.equals(intent.getAction())) return;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (text == null && subject == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("text", text == null ? "" : text.toString());
            o.put("subject", subject == null ? "" : subject);
            synchronized (this) {
                pendingShare = o.toString();
            }
        } catch (JSONException ignored) {
            // Nothing usable was shared.
        }
    }

    private static boolean isGoogleHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.US);
        return h.equals("goo.gl") || h.endsWith(".goo.gl") || h.equals("g.co")
                || h.matches("(.*\\.)?google\\.[a-z]{2,3}(\\.[a-z]{2})?");
    }

    /**
     * Google Maps shares short links (maps.app.goo.gl/...). Follow the redirects,
     * on Google's own hosts only, until the full link with the place in it appears.
     */
    /**
     * Follows a Google Maps short link to the full place link. Returns { link, problem }:
     * problem is "" when the place link was reached, otherwise "timeout", "network",
     * "status 429" (Google answered with that HTTP status) or "page" (Google sent
     * something other than a place, such as a robot check).
     */
    private static String[] followMapsLink(String start) {
        String current = start;
        try {
            for (int hop = 0; hop < 6; hop++) {
                URL url = new URL(current);
                if (!"https".equals(url.getProtocol()) || !isGoogleHost(url.getHost())) return new String[] {hop == 0 ? "" : current, "page"};
                if (current.contains("/maps/place/") || current.contains("/@")) return new String[] {current, ""};
                HttpURLConnection c = (HttpURLConnection) url.openConnection();
                try {
                    c.setInstanceFollowRedirects(false);
                    c.setConnectTimeout(6000);
                    c.setReadTimeout(6000);
                    c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) Syfer/2.17");
                    int code = c.getResponseCode();
                    String location = c.getHeaderField("Location");
                    if (code >= 400) return new String[] {current, "status " + code};
                    if (code < 300 || location == null) return new String[] {current, "page"};
                    current = new URL(url, location).toString();
                } finally {
                    c.disconnect();
                }
            }
        } catch (java.net.SocketTimeoutException e) {
            return new String[] {"", "timeout"};
        } catch (IOException | RuntimeException e) {
            return new String[] {"", "network"};
        }
        return new String[] {current, "page"};
    }

    // ------------------------------------------------------------------ Back

    private void setBackEnabled(boolean enabled) {
        if (backEnabled == enabled) return;
        backEnabled = enabled;
        if (Build.VERSION.SDK_INT >= 33) {
            if (enabled) {
                backCallback = Api33.register(this, this::sendBackToPage);
            } else if (backCallback != null) {
                Api33.unregister(this, backCallback);
                backCallback = null;
            }
        }
    }

    private void sendBackToPage() {
        web.evaluateJavascript("window.__syferBack&&window.__syferBack()", null);
    }

    /** Android 11 and 12. Newer versions use the callback registered above. */
    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation") // Android 13+ is handled by the OnBackInvokedCallback above
    public void onBackPressed() {
        if (backEnabled) sendBackToPage();
        else super.onBackPressed();
    }

    /** Kept in its own class so Android 11/12 never load the Android 13 types. */
    @TargetApi(33)
    private static final class Api33 {
        static Object register(Activity activity, Runnable onBack) {
            OnBackInvokedCallback cb = onBack::run;
            activity.getOnBackInvokedDispatcher()
                    .registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb);
            return cb;
        }

        static void unregister(Activity activity, Object cb) {
            activity.getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((OnBackInvokedCallback) cb);
        }
    }

    // ---------------------------------------------------------- JS interface

    private final class Bridge {
        @JavascriptInterface
        public String env() {
            return envJson;
        }

        @JavascriptInterface
        public void setBackEnabled(final boolean enabled) {
            runOnUiThread(() -> MainActivity.this.setBackEnabled(enabled));
        }

        /** Whether location permission is already granted, so the page needn't ask before using it. */
        @JavascriptInterface
        public boolean hasLocation() {
            return hasLocationPermission();
        }

        /** The restaurant a tapped alert was about, once. Empty when there is none. */
        @JavascriptInterface
        public String takeOpen() {
            synchronized (MainActivity.this) {
                String s = pendingOpen;
                pendingOpen = null;
                return s == null ? "" : s;
            }
        }

        /** True on mobile data or any connection Android counts as limited, so large refreshes can wait for Wi-Fi. */
        @JavascriptInterface
        public boolean isMetered() {
            android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
            return cm != null && cm.isActiveNetworkMetered();
        }

        /** What dining alerts still need: {"location","background","notifications"}. */
        @JavascriptInterface
        public String alertStatus() {
            boolean background = checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
            boolean notify = Build.VERSION.SDK_INT < 33
                    || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            return "{\"location\":" + hasLocationPermission() + ",\"background\":" + background + ",\"notifications\":" + notify + "}";
        }

        @JavascriptInterface
        public void setAlertConfig(String json) {
            Alerts.configure(MainActivity.this, json == null ? "{}" : json);
        }

        /** json: {"on": boolean, "items": [[id, name], ...]}: saved restaurants to watch for new results. */
        @JavascriptInterface
        public void setSavedWatch(String json) {
            Alerts.watchSaved(MainActivity.this, json == null ? "{}" : json);
        }

        @JavascriptInterface
        public void setAlertData(final String json) {
            if (json == null) return;
            new Thread(() -> Alerts.savePlaces(MainActivity.this, json)).start();
        }

        /** which: "location", "background" (Android shows its own "Allow all the time" screen) or "notify". */
        @JavascriptInterface
        public void requestAlertPermission(final String which) {
            runOnUiThread(() -> {
                if ("location".equals(which)) {
                    requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_ALERT);
                } else if ("background".equals(which)) {
                    requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_ALERT);
                } else if ("notify".equals(which) && Build.VERSION.SDK_INT >= 33) {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_ALERT);
                }
            });
        }

        /** Hands over text shared to Syfer, once. Empty when there is none. */
        @JavascriptInterface
        public String takeShare() {
            synchronized (MainActivity.this) {
                String s = pendingShare;
                pendingShare = null;
                return s == null ? "" : s;
            }
        }

        /** The installed version, like "2.9". */
        @JavascriptInterface
        public String version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (android.content.pm.PackageManager.NameNotFoundException e) {
                return "";
            }
        }

        /** Download a Syfer release from GitHub and hand it to Android to install. Reports through window.__syferUpdate. */
        @JavascriptInterface
        public void installUpdate(String url) {
            Updater.listener = (state, detail) -> runOnUiThread(() -> {
                if (destroyed) return;
                web.evaluateJavascript("window.__syferUpdate&&window.__syferUpdate("
                        + JSONObject.quote(state) + "," + JSONObject.quote(detail) + ")", null);
            });
            Updater.install(MainActivity.this, url);
        }

        @JavascriptInterface
        public void resolveLink(final String url, final String id) {
            new Thread(() -> {
                final String[] found = followMapsLink(url == null ? "" : url);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    web.evaluateJavascript("window.__syferResolved&&window.__syferResolved("
                            + JSONObject.quote(id) + "," + JSONObject.quote(found[0]) + "," + JSONObject.quote(found[1]) + ")", null);
                });
            }).start();
        }
    }

    // ------------------------------------------------------------- Requests

    private final class Client extends WebViewClient {

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!HOST.equals(uri.getHost())) return null; // everything else goes to the network as usual
            String path = uri.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
            if ("/api".equals(path)) return relay(INSPECTIONS, uri.getEncodedQuery());
            if (("/api/" + TAX_LOTS).equals(path)) return relay(TAX_LOTS, uri.getEncodedQuery());
            return asset(path);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (HOST.equals(uri.getHost())) return false;
            // Maps links, phone numbers and anything else open outside Syfer.
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException | SecurityException ignored) {
                // No app on this phone can open the link.
            }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            view.evaluateJavascript(envCall, null);
        }
    }

    private WebResourceResponse asset(String path) {
        if (path.contains("..")) return plain(404, "Not Found");
        try {
            InputStream in = getAssets().open("www" + path);
            WebResourceResponse r = new WebResourceResponse(mimeOf(path), isText(path) ? "utf-8" : null, in);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            r.setResponseHeaders(headers);
            return r;
        } catch (IOException e) {
            return plain(404, "Not Found");
        }
    }

    /** Same-origin relay to NYC Open Data, used only if the page's direct request is blocked. */
    private WebResourceResponse relay(String dataset, String encodedQuery) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(DATA_HOST + dataset + ".json?" + (encodedQuery == null ? "" : encodedQuery)).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestProperty("Accept", "application/json");
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in == null) in = new ByteArrayInputStream(new byte[0]);
            if (code < 200 || code > 599 || (code >= 300 && code < 400)) code = 502;
            String reason = c.getResponseMessage();
            if (reason == null || reason.trim().isEmpty()) reason = code < 400 ? "OK" : "Error";
            return new WebResourceResponse("application/json", "utf-8", code, reason, new HashMap<String, String>(), in);
        } catch (IOException | RuntimeException e) {
            if (c != null) c.disconnect();
            return plain(502, "Bad Gateway");
        }
    }

    private static WebResourceResponse plain(int code, String reason) {
        return new WebResourceResponse("text/plain", "utf-8", code, reason, new HashMap<String, String>(),
                new ByteArrayInputStream(reason.getBytes(StandardCharsets.UTF_8)));
    }

    private static boolean isText(String path) {
        return path.endsWith(".html") || path.endsWith(".js") || path.endsWith(".css") || path.endsWith(".json") || path.endsWith(".svg");
    }

    private static String mimeOf(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------- Location

    private final class Chrome extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (origin == null || !origin.startsWith(ORIGIN)) {
                callback.invoke(origin, false, false);
                return;
            }
            if (hasLocationPermission()) {
                callback.invoke(origin, true, false);
                return;
            }
            pendingGeoOrigin = origin;
            pendingGeoCallback = callback;
            requestPermissions(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_ALERT) {
            web.evaluateJavascript("window.__syferPerm&&window.__syferPerm()", null);
            return;
        }
        if (requestCode != REQ_LOCATION || pendingGeoCallback == null) return;
        pendingGeoCallback.invoke(pendingGeoOrigin, hasLocationPermission(), false);
        pendingGeoCallback = null;
        pendingGeoOrigin = null;
    }

    // ------------------------------------------------------------ Lifecycle

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        // Coming back from Android's permission screens: let an open alerts sheet refresh.
        web.evaluateJavascript("window.__syferPerm&&window.__syferPerm()", null);
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        if (backCallback != null && Build.VERSION.SDK_INT >= 33) Api33.unregister(this, backCallback);
        web.destroy();
        super.onDestroy();
    }
}
