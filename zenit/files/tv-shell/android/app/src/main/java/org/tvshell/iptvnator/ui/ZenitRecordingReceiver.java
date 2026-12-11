package org.tvshell.iptvnator.ui;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Zenit Play: la alarma de una grabación programada (y al encender la tele). */
public final class ZenitRecordingReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        ZenitRecordings.get(context).tick();
    }
}
