package org.tvshell.iptvnator.ui;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import org.tvshell.iptvnator.backend.Json;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Zenit Play: descarga la nueva versión (.apk) y abre el instalador de Android.
 * La página recibe el progreso en window.__zenitUpdateEvent.
 */
final class ZenitUpdater {
    interface Sink {
        void js(String script);
    }

    private final Activity activity;
    private final Sink sink;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean busy;
    /** El .apk ya descargado (para volver a abrir el instalador sin descargar otra vez). */
    private volatile File downloaded;
    private int retries;
    /** Se ha abierto la pantalla del permiso: al volver, se sigue solo. */
    private volatile boolean waitingPermission;

    ZenitUpdater(Activity activity, Sink sink) {
        this.activity = activity;
        this.sink = sink;
    }

    void command(String op, Object payload) {
        Map<?, ?> data = payload instanceof Map ? (Map<?, ?>) payload : null;
        if ("install".equals(op)) {
            Object url = data == null ? null : data.get("url");
            if (url instanceof String) install((String) url);
        } else if ("open".equals(op)) {
            // «Abrir el instalador otra vez»: con lo ya descargado.
            Object url = data == null ? null : data.get("url");
            if (downloaded != null && downloaded.isFile()) {
                retries = 0;
                openInstaller(downloaded);
            } else if (url instanceof String) {
                install((String) url);
            }
        } else if ("version".equals(op)) {
            Map<String, Object> state = new LinkedHashMap<>();
            state.put("state", "version");
            try {
                state.put("versionCode", Build.VERSION.SDK_INT >= 28
                    ? activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).getLongVersionCode()
                    : activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionCode);
            } catch (Exception ignored) {
                // sin dato
            }
            send(state);
        }
    }

    private void install(String url) {
        if (busy || !url.matches("(?i)https?://.+")) return;
        busy = true;
        new Thread(() -> {
            try {
                File dir = new File(activity.getCacheDir(), "updates");
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                File apk = new File(dir, "zenit-play.apk");
                download(url, apk);
                downloaded = apk;
                main.post(() -> {
                    retries = 0;
                    openInstaller(apk);
                });
            } catch (IOException | RuntimeException e) {
                progress("error", 0, 0, "No se ha podido descargar la actualización");
            } finally {
                busy = false;
            }
        }, "zenit-update").start();
    }

    private void download(String url, File target) throws IOException {
        OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build();
        Request request = new Request.Builder().url(url)
            .header("User-Agent", "Mozilla/5.0 (Linux; Android) ZenitPlay").build();
        try (Response response = http.newCall(request).execute()) {
            if (!response.isSuccessful()) throw new IOException("HTTP " + response.code());
            ResponseBody body = response.body();
            if (body == null) throw new IOException("sin datos");
            long total = body.contentLength();
            long done = 0;
            long last = 0;
            byte[] buffer = new byte[128 * 1024];
            try (InputStream in = body.byteStream(); FileOutputStream out = new FileOutputStream(target)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    done += read;
                    long now = System.currentTimeMillis();
                    if (now - last > 500) {
                        last = now;
                        progress("downloading", done, total, null);
                    }
                }
            }
            // Un .apk es un zip: si empieza por otra cosa, el enlace no es el archivo.
            try (InputStream check = new java.io.FileInputStream(target)) {
                if (check.read() != 'P' || check.read() != 'K') throw new IOException("no es un apk");
            }
            progress("ready", done, total, null);
        }
    }

    private void openInstaller(File apk) {
        try {
            if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
                // Primera vez: Android pide permitir instalar desde Zenit Play.
                waitingPermission = true;
                progress("permission", 0, 0, null);
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(settings);
                return;
            }
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".zenitupdate", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
            progress("installing", 0, 0, null);
            // En algunas teles la primera vez el instalador no llega a verse (se queda por
            // detrás o tarda en arrancar). Si a los 4 s esta pantalla sigue con el foco, se
            // vuelve a abrir: Android trae al frente el que ya hubiera, no abre dos.
            main.postDelayed(() -> {
                if (retries < 2 && !activity.isFinishing() && activity.hasWindowFocus()) {
                    retries++;
                    openInstaller(apk);
                }
            }, 4000);
        } catch (RuntimeException e) {
            progress("error", 0, 0, "No se ha podido abrir el instalador");
        }
    }

    /**
     * La app vuelve a primer plano. Si venía de la pantalla del permiso y ya está
     * activado, se abre el instalador sin que haya que pulsar otra vez «Actualizar ahora».
     */
    void onResume() {
        if (!waitingPermission) return;
        File apk = downloaded;
        if (apk == null || !apk.isFile()) return;
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) return;
        waitingPermission = false;
        // Un poco de margen: algunas teles aún están cerrando la pantalla de Ajustes.
        main.postDelayed(() -> {
            if (activity.isFinishing()) return;
            retries = 0;
            openInstaller(apk);
        }, 700);
    }

    private void progress(String state, long done, long total, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("state", state);
        m.put("done", done);
        m.put("total", total);
        if (message != null) m.put("message", message);
        send(m);
    }

    private void send(Map<String, Object> m) {
        String json = Json.write(m);
        main.post(() -> sink.js("window.__zenitUpdateEvent&&window.__zenitUpdateEvent(" + json + ")"));
    }
}
