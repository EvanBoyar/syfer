package app.syfer.nyc;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationManager;
import android.location.LocationRequest;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * The background check behind dining alerts. Runs about every 15 minutes while
 * alerts are on, and is built to cost as little battery as possible:
 *
 *  - it never turns on GPS; it asks for a Wi-Fi/cell-based position only;
 *  - it reuses a recent position another app already obtained when there is one;
 *  - it gives up after 25 seconds and does not retry until the next run;
 *  - Android skips it entirely when the battery is low.
 *
 * It sends a notification when two runs in a row, at least 14 minutes apart,
 * find the phone at the same flagged restaurant, outside every ignored area,
 * and that restaurant hasn't been notified about in the last 30 days.
 */
public class AlertJobService extends JobService {
    private static final String CHANNEL = "dining";
    private static final float NEAR_METRES = 45f;       // how close counts as "at" a restaurant
    private static final float TOO_VAGUE_METRES = 120f; // ignore readings less certain than this
    private static final long DWELL_MS = 14 * 60 * 1000L;
    private static final long GAP_RESETS_MS = 40 * 60 * 1000L;
    private static final long QUIET_MS = 30L * 24 * 60 * 60 * 1000L;

    private CancellationSignal cancel;

    @Override
    @SuppressLint("MissingPermission") // checked just below
    public boolean onStartJob(final JobParameters params) {
        if (!Alerts.prefs(this).getBoolean("on", false)) return false;
        if (checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) != PackageManager.PERMISSION_GRANTED) return false;
        LocationManager lm = getSystemService(LocationManager.class);
        String provider = lm == null ? null : lowPowerProvider(lm);
        if (provider == null) return false;

        final AtomicBoolean done = new AtomicBoolean();
        final Consumer<Location> use = location -> {
            if (!done.compareAndSet(false, true)) return;
            new Thread(() -> {
                try {
                    if (location != null) check(location);
                } catch (RuntimeException ignored) {
                    // A bad file or odd reading must never crash the app; try again next run.
                }
                jobFinished(params, false);
            }).start();
        };

        try {
            Location last = lm.getLastKnownLocation(provider);
            if (last != null && SystemClock.elapsedRealtimeNanos() - last.getElapsedRealtimeNanos() < 3 * 60 * 1_000_000_000L) {
                use.accept(last); // someone already found the phone recently: free
                return true;
            }
            cancel = new CancellationSignal();
            new Handler(Looper.getMainLooper()).postDelayed(() -> {
                if (!done.get() && cancel != null) cancel.cancel();
                use.accept(null);
            }, 25000);
            if (Build.VERSION.SDK_INT >= 31) {
                LocationRequest request = new LocationRequest.Builder(0)
                        .setQuality(LocationRequest.QUALITY_BALANCED_POWER_ACCURACY)
                        .setDurationMillis(20000)
                        .build();
                lm.getCurrentLocation(provider, request, cancel, getMainExecutor(), use);
            } else {
                lm.getCurrentLocation(provider, cancel, getMainExecutor(), use);
            }
        } catch (SecurityException | IllegalArgumentException e) {
            use.accept(null);
        }
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        if (cancel != null) cancel.cancel();
        return false;
    }

    /** Wi-Fi/cell positioning only; never GPS. */
    private static String lowPowerProvider(LocationManager lm) {
        if (Build.VERSION.SDK_INT >= 31 && lm.hasProvider(LocationManager.FUSED_PROVIDER)
                && lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
            return LocationManager.FUSED_PROVIDER;
        }
        return lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) ? LocationManager.NETWORK_PROVIDER : null;
    }

    private void check(Location here) {
        if (here.hasAccuracy() && here.getAccuracy() > TOO_VAGUE_METRES) return;
        SharedPreferences sp = Alerts.prefs(this);
        long now = System.currentTimeMillis();
        float[] dist = new float[1];

        try {
            JSONArray zones = new JSONArray(sp.getString("zones", "[]"));
            for (int i = 0; i < zones.length(); i++) {
                JSONObject z = zones.getJSONObject(i);
                Location.distanceBetween(here.getLatitude(), here.getLongitude(), z.getDouble("lat"), z.getDouble("lng"), dist);
                if (dist[0] <= z.optDouble("r", 600) * 0.3048) { // zone sizes are stored in feet
                    sp.edit().remove("cand").apply();
                    return;
                }
            }
        } catch (JSONException ignored) {
            // No usable zones: carry on without them.
        }

        String id = null, name = null, why = null;
        float best = NEAR_METRES;
        try {
            File file = new File(getFilesDir(), Alerts.PLACES_FILE);
            if (!file.exists()) return;
            JSONArray places = new JSONArray(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            for (int i = 0; i < places.length(); i++) {
                JSONArray p = places.getJSONArray(i);
                Location.distanceBetween(here.getLatitude(), here.getLongitude(), p.getDouble(2), p.getDouble(3), dist);
                if (dist[0] <= best) {
                    best = dist[0];
                    id = p.getString(0);
                    name = p.getString(1);
                    why = p.getString(4);
                }
            }
        } catch (IOException | JSONException e) {
            return;
        }

        if (id == null) {
            sp.edit().remove("cand").apply();
            return;
        }
        long firstSeen = sp.getLong("candAt", 0), lastSeen = sp.getLong("candSeen", 0);
        if (!id.equals(sp.getString("cand", null)) || now - lastSeen > GAP_RESETS_MS) {
            // First sighting here (or the first after a long gap): start the clock.
            sp.edit().putString("cand", id).putLong("candAt", now).putLong("candSeen", now).apply();
            return;
        }
        sp.edit().putLong("candSeen", now).apply();
        if (now - firstSeen < DWELL_MS) return;
        if (now - sp.getLong("n_" + id, 0) < QUIET_MS) return;
        sp.edit().putLong("n_" + id, now).apply();
        notifyAbout(id, name, why);
    }

    private void notifyAbout(String id, String name, String why) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null || !nm.areNotificationsEnabled()) return;
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, getString(R.string.alert_channel), NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = new Intent(this, MainActivity.class).setAction(MainActivity.ACTION_OPEN).putExtra(MainActivity.EXTRA_CAMIS, id)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, id.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String text = "You’ve been at or next to this restaurant for a while. It " + why + ". Tap to see what inspectors found.";
        Notification n = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_syfer)
                .setContentTitle(name)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build();
        nm.notify(id.hashCode(), n);
    }
}
