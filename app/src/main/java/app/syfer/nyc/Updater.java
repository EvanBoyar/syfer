package app.syfer.nyc;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Installs a newer Syfer from this project's GitHub releases. The file is streamed straight
 * into Android's package installer, which only accepts it if it is signed with the same key
 * as the copy already on the phone, and which asks you to confirm when it has to.
 */
final class Updater {
    static final String ACTION_STATUS = "app.syfer.nyc.UPDATE_STATUS";
    private static final String RELEASES = "https://github.com/EvanBoyar/syfer/releases/download/";

    interface Listener {
        /** state: "progress" (detail = percent), "confirm", or "error" (detail = what went wrong). */
        void onUpdate(String state, String detail);
    }

    static volatile Listener listener;
    private static volatile boolean busy;

    private Updater() {}

    static void tell(String state, String detail) {
        Listener l = listener;
        if (l != null) l.onUpdate(state, detail);
    }

    static void install(Context context, String url) {
        if (url == null || !url.startsWith(RELEASES) || !url.endsWith(".apk")) {
            tell("error", "That isn’t a Syfer release.");
            return;
        }
        if (busy) return;
        busy = true;
        final Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                download(app, url);
            } catch (IOException | RuntimeException e) {
                tell("error", "The download didn’t finish. Check your connection and try again.");
            } finally {
                busy = false;
            }
        }).start();
    }

    private static void download(Context app, String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        PackageInstaller installer = app.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(app.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try {
                if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
                long total = c.getContentLengthLong(), done = 0;
                int shown = -1;
                try (InputStream in = c.getInputStream(); OutputStream out = session.openWrite("syfer.apk", 0, total > 0 ? total : -1)) {
                    byte[] buf = new byte[65536];
                    for (int n; (n = in.read(buf)) > 0; ) {
                        out.write(buf, 0, n);
                        done += n;
                        int pct = total > 0 ? (int) (done * 100 / total) : 0;
                        if (pct != shown) { shown = pct; tell("progress", String.valueOf(pct)); }
                    }
                    session.fsync(out);
                }
            } catch (IOException | RuntimeException e) {
                session.abandon();
                throw e;
            } finally {
                c.disconnect();
            }
            Intent status = new Intent(app, UpdateReceiver.class).setAction(ACTION_STATUS);
            PendingIntent result = PendingIntent.getBroadcast(app, id, status, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            session.commit(result.getIntentSender());
        }
    }
}
