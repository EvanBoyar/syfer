package app.syfer.nyc;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Settings and scheduling for dining alerts.
 *
 * The page decides which restaurants are worth a warning and which areas to
 * ignore, and hands both over here. While alerts are on, Android runs
 * {@link AlertJobService} about every 15 minutes. While they are off, nothing
 * is scheduled for them. Separately, if you ask to hear about saved restaurants,
 * {@link SavedJobService} asks the city about those twice a day.
 */
final class Alerts {
    static final String PREFS = "alerts";
    static final String PLACES_FILE = "alert-places.json";
    private static final int JOB_ID = 4201;
    private static final int SAVED_JOB_ID = 4202;

    private Alerts() {
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** json: {"on": boolean, "zones": [{"name","lat","lng","r" (feet)}]} */
    static void configure(Context c, String json) {
        try {
            JSONObject o = new JSONObject(json);
            boolean on = o.optBoolean("on", false);
            prefs(c).edit().putBoolean("on", on).putString("zones", String.valueOf(o.optJSONArray("zones"))).apply();
            schedule(c, on);
        } catch (JSONException ignored) {
            // Leave the previous settings in place.
        }
    }

    static void schedule(Context c, boolean on) {
        JobScheduler scheduler = c.getSystemService(JobScheduler.class);
        if (scheduler == null) return;
        if (!on) {
            scheduler.cancel(JOB_ID);
            return;
        }
        if (scheduler.getPendingJob(JOB_ID) != null) return;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, AlertJobService.class))
                .setPeriodic(15 * 60 * 1000L)      // the shortest interval Android allows
                .setRequiresBatteryNotLow(true)    // never spend a low battery on this
                .setPersisted(true)                // keep running after a restart
                .build();
        scheduler.schedule(job);
    }

    /** json: {"on": boolean, "items": [[id, name], ...]} */
    static void watchSaved(Context c, String json) {
        boolean on;
        try {
            JSONObject o = new JSONObject(json);
            on = o.optBoolean("on", false) && o.optJSONArray("items") != null && o.optJSONArray("items").length() > 0;
            prefs(c).edit().putBoolean("watch", on).putString("watchItems", String.valueOf(o.optJSONArray("items"))).apply();
        } catch (JSONException e) {
            return;
        }
        JobScheduler scheduler = c.getSystemService(JobScheduler.class);
        if (scheduler == null) return;
        if (!on) {
            scheduler.cancel(SAVED_JOB_ID);
            return;
        }
        if (scheduler.getPendingJob(SAVED_JOB_ID) != null) return;
        scheduler.schedule(new JobInfo.Builder(SAVED_JOB_ID, new ComponentName(c, SavedJobService.class))
                .setPeriodic(12 * 60 * 60 * 1000L)                   // the city publishes once a day
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build());
    }

    /** json: [[id, name, lat, lng, why], ...] */
    static void savePlaces(Context c, String json) {
        File tmp = new File(c.getFilesDir(), PLACES_FILE + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(json.getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            return;
        }
        //noinspection ResultOfMethodCallIgnored
        tmp.renameTo(new File(c.getFilesDir(), PLACES_FILE));
    }
}
