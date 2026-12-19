package org.tvshell.iptvnator.ui;

import android.annotation.TargetApi;
import android.app.Activity;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.util.Rational;

import java.util.Collections;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Zenit Play: ventana flotante (imagen en imagen) en el móvil y la tablet.
 *
 * La página (apps/web/src/zenit-pip-android.ts) avisa con
 * ["zenitPip", "state", {playing, w, h}] cuando un vídeo empieza o se para.
 * Si al salir de la app (botón de inicio, gesto, otra app) hay un vídeo
 * sonando, la app pasa a una ventana flotante y la página deja a la vista
 * solo el vídeo (evento "zenit-pip"). Nunca en la tele.
 */
@TargetApi(Build.VERSION_CODES.O) // todo va detrás de "supported" (Android 8 o más nuevo)
final class ZenitPip {
    private static final String ACTION_TOGGLE = "org.tvshell.iptvnator.ZENIT_PIP_TOGGLE";

    private final Activity activity;
    private final Consumer<String> js;
    private final boolean supported;
    private boolean playing;
    private int width = 16;
    private int height = 9;
    /** La propia app abre otra pantalla (ajustes, otro reproductor): eso no es "salir". */
    private boolean launching;
    private BroadcastReceiver receiver;

    ZenitPip(Activity activity, boolean tvDevice, Consumer<String> js) {
        this.activity = activity;
        this.js = js;
        this.supported = !tvDevice
            && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    void command(String op, Object payload) {
        if (!supported || !"state".equals(op) || !(payload instanceof Map<?, ?>)) return;
        Map<?, ?> state = (Map<?, ?>) payload;
        playing = Boolean.TRUE.equals(state.get("playing"));
        width = positive(state.get("w"), 16);
        height = positive(state.get("h"), 9);
        update();
    }

    /** La app abre otra actividad suya o de otra app: que no salte la ventana flotante. */
    void onLaunch() {
        if (!supported || launching) return;
        launching = true;
        update();
    }

    void onResume() {
        if (!supported) return;
        launching = false;
        update();
        // La página vuelve a contar si hay vídeo (por si cambió mientras tanto).
        js.accept("window.dispatchEvent(new Event('zenit-pip-report'))");
    }

    /** Android 8 a 11: hay que pedirla a mano al salir. Desde Android 12 entra sola (autoEnter). */
    void onUserLeaveHint() {
        if (!supported || launching || !playing || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return;
        if (isInPip()) return;
        try {
            activity.enterPictureInPictureMode(params());
        } catch (RuntimeException ignored) {
            // El aparato o el usuario la tienen desactivada para la app.
        }
    }

    boolean isInPip() {
        return supported && activity.isInPictureInPictureMode();
    }

    void onModeChanged(boolean inPip) {
        if (!supported) return;
        js.accept("window.dispatchEvent(new CustomEvent('zenit-pip',{detail:" + inPip + "}))");
        if (inPip) registerReceiver();
        else unregisterReceiver();
    }

    void release() {
        unregisterReceiver();
    }

    private void update() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            activity.setPictureInPictureParams(params());
        } catch (RuntimeException ignored) {
            // Sin ventana flotante en este aparato.
        }
    }

    private PictureInPictureParams params() {
        PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
            .setAspectRatio(ratio())
            .setActions(Collections.singletonList(toggleAction()));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setAutoEnterEnabled(playing && !launching);
            builder.setSeamlessResizeEnabled(false); // es vídeo: mejor sin estirar al cambiar de tamaño
        }
        return builder.build();
    }

    /** Android solo admite proporciones entre 1:2,39 y 2,39:1. */
    private Rational ratio() {
        double value = (double) width / height;
        if (value > 2.39) return new Rational(239, 100);
        if (value < 1 / 2.39) return new Rational(100, 239);
        return new Rational(width, height);
    }

    private RemoteAction toggleAction() {
        Intent intent = new Intent(ACTION_TOGGLE).setPackage(activity.getPackageName());
        PendingIntent pending = PendingIntent.getBroadcast(activity, 0, intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String title = playing ? "Pausa" : "Seguir";
        Icon icon = Icon.createWithResource("android",
            playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play);
        return new RemoteAction(icon, title, title, pending);
    }

    private void registerReceiver() {
        if (receiver != null) return;
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                js.accept("window.dispatchEvent(new Event('zenit-pip-toggle'))");
            }
        };
        IntentFilter filter = new IntentFilter(ACTION_TOGGLE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            activity.registerReceiver(receiver, filter);
        }
    }

    private void unregisterReceiver() {
        if (receiver == null) return;
        try {
            activity.unregisterReceiver(receiver);
        } catch (IllegalArgumentException ignored) {
            // Ya estaba quitado.
        }
        receiver = null;
    }

    private static int positive(Object value, int fallback) {
        if (!(value instanceof Number)) return fallback;
        int number = ((Number) value).intValue();
        return number > 0 ? number : fallback;
    }
}
