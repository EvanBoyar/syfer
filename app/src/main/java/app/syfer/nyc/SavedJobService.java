package app.syfer.nyc;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * Twice a day, asks the city for the latest grade and inspection of each saved
 * restaurant (one small request) and sends a notification for any that changed
 * since the last check. The first time a restaurant is seen it is only recorded.
 */
public class SavedJobService extends JobService {
    private static final String CHANNEL = "saved";
    private static final String DATA = "https://data.cityofnewyork.us/resource/43nn-pn8j.json";
    private static final String[] MONTHS = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};

    @Override
    public boolean onStartJob(final JobParameters params) {
        if (!Alerts.prefs(this).getBoolean("watch", false)) return false;
        new Thread(() -> {
            boolean retry = false;
            try {
                check();
            } catch (IOException e) {
                retry = true; // no connection just now: Android will try again later
            } catch (JSONException | RuntimeException ignored) {
                // An unexpected answer must never crash the app; try again next run.
            }
            jobFinished(params, retry);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }

    private void check() throws IOException, JSONException {
        SharedPreferences sp = Alerts.prefs(this);
        JSONArray items = new JSONArray(sp.getString("watchItems", "[]"));
        if (items.length() == 0) return;
        StringBuilder ids = new StringBuilder();
        JSONObject names = new JSONObject();
        for (int i = 0; i < items.length() && i < 300; i++) {
            JSONArray item = items.getJSONArray(i);
            String id = item.getString(0).replaceAll("[^0-9]", "");
            if (id.isEmpty()) continue;
            if (ids.length() > 0) ids.append(',');
            ids.append('\'').append(id).append('\'');
            names.put(id, item.optString(1, "A saved restaurant"));
        }
        if (ids.length() == 0) return;

        // The date prefix sorts first, so max() picks the most recent grade, score and action.
        String select = "camis,max(inspection_date) as last,max(grade_date::text || grade) as lg,"
                + "max(inspection_date::text || score::text) as sc,max(inspection_date::text || action) as la";
        String url = DATA + "?$select=" + enc(select) + "&$group=camis&$where=" + enc("camis in(" + ids + ")") + "&$limit=1000";
        JSONArray rows = new JSONArray(get(url));

        JSONObject seen = new JSONObject(sp.getString("watchSeen", "{}"));
        for (int i = 0; i < rows.length(); i++) {
            JSONObject r = rows.getJSONObject(i);
            String id = r.optString("camis");
            String lg = r.optString("lg"), sc = r.optString("sc"), la = r.optString("la"), last = r.optString("last");
            boolean closed = la.length() > 23 && last.length() >= 10 && la.startsWith(last.substring(0, 10))
                    && (la.contains("Closed by DOHMH") || la.contains("re-closed"));
            String now = lg + "|" + sc + "|" + closed;
            String before = seen.optString(id, null);
            seen.put(id, now);
            if (before == null || before.equals(now)) continue;

            String[] was = before.split("\\|", -1);
            String message;
            if (closed && !before.endsWith("|true")) {
                message = "Closed by the Health Department on " + day(last) + ".";
            } else if (!lg.equals(was[0]) && lg.length() > 23) {
                String grade = lg.substring(23);
                message = "ABC".contains(grade) && grade.length() == 1
                        ? "New grade: " + grade + ", issued " + day(lg) + "."
                        : "Its grade is now pending, as of " + day(lg) + ".";
            } else if (was.length > 1 && !sc.equals(was[1]) && sc.length() > 23) {
                message = "Inspected " + day(sc) + ": " + sc.substring(23) + " points. No new grade yet.";
            } else {
                continue;
            }
            notifyAbout(id, names.optString(id, "A saved restaurant"), message);
        }
        sp.edit().putString("watchSeen", seen.toString()).apply();
    }

    private static String enc(String s) throws IOException {
        return URLEncoder.encode(s, "UTF-8").replace("+", "%20");
    }

    /** "2026-12-11T..." -> "Dec 11" */
    private static String day(String iso) {
        try {
            return MONTHS[Integer.parseInt(iso.substring(5, 7)) - 1] + " " + Integer.parseInt(iso.substring(8, 10));
        } catch (RuntimeException e) {
            return "a recent date";
        }
    }

    private static String get(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestProperty("Accept", "application/json");
            if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        } finally {
            c.disconnect();
        }
    }

    private void notifyAbout(String id, String name, String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null || !nm.areNotificationsEnabled()) return;
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, getString(R.string.saved_channel), NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = new Intent(this, MainActivity.class).setAction(MainActivity.ACTION_OPEN).putExtra(MainActivity.EXTRA_CAMIS, id)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, ("s" + id).hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        nm.notify(("s" + id).hashCode(), new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_syfer)
                .setContentTitle(name)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build());
    }
}
