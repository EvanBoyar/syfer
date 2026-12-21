package app.syfer.nyc;

import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

/** Hears back from Android's package installer about an update started by {@link Updater}. */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Updater.ACTION_STATUS.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : legacyExtra(intent);
            if (confirm == null) { Updater.tell("error", "Android didn’t offer the install screen."); return; }
            try {
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                Updater.tell("confirm", "");
            } catch (ActivityNotFoundException | SecurityException e) {
                Updater.tell("error", "Android didn’t open the install screen. Open Syfer and try again.");
            }
        } else if (status != PackageInstaller.STATUS_SUCCESS) {
            Updater.tell("error", status == PackageInstaller.STATUS_FAILURE_ABORTED
                    ? "The update was cancelled."
                    : "Android didn’t install the update.");
        }
    }

    @SuppressWarnings("deprecation")
    private static Intent legacyExtra(Intent intent) {
        return intent.getParcelableExtra(Intent.EXTRA_INTENT);
    }
}
