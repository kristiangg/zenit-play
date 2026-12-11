package org.tvshell.iptvnator.ui;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Zenit Play: mantiene viva la app mientras hay descargas (servicio en primer
 * plano), para que sigan aunque se salga a la pantalla de inicio de la tele.
 */
public final class ZenitDownloadService extends Service {
    private static final String CHANNEL = "zenit-downloads";
    private PowerManager.WakeLock wakeLock;

    static void start(Context context) {
        Intent intent = new Intent(context, ZenitDownloadService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (RuntimeException ignored) {
            // sin servicio, la descarga sigue mientras la app esté abierta
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, ZenitDownloadService.class));
    }

    /** Para el servicio solo si no queda ninguna descarga ni grabación en marcha. */
    static void release(Context context) {
        if (ZenitDownloads.get(context).busy() || ZenitRecordings.get(context).busy()) return;
        stop(context);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null && manager.getNotificationChannel(CHANNEL) == null) {
                manager.createNotificationChannel(new NotificationChannel(
                    CHANNEL, "Descargas", NotificationManager.IMPORTANCE_LOW));
            }
            builder = new Notification.Builder(this, CHANNEL);
        } else {
            builder = new Notification.Builder(this);
        }
        Notification notification = builder
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Zenit Play")
            .setContentText("Descargando o grabando…")
            .setOngoing(true)
            .build();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(1207, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(1207, notification);
            }
        } catch (RuntimeException e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (wakeLock == null) {
            PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
            if (power != null) {
                wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zenit:downloads");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire(6 * 60 * 60 * 1000L);
            }
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
