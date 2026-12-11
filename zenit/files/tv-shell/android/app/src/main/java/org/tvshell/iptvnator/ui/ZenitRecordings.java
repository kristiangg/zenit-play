package org.tvshell.iptvnator.ui;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import org.tvshell.iptvnator.backend.Json;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Zenit Play: grabar canales en Android TV / Fire TV.
 *
 * - "Grabar ahora" (hasta que se pare o hasta una hora) y grabaciones
 *   programadas (desde la guía o con la hora que tú pongas).
 * - Se guardan en la tele, un pen o una tarjeta, como las descargas.
 * - Mientras graba, las descargas esperan (la cuenta suele tener una sola
 *   conexión) y el canal que se graba se ve desde la propia grabación, sin
 *   abrir otra conexión (servidor local en 127.0.0.1).
 * - Si se corta, vuelve a conectar hasta la hora de fin.
 * - Una alarma de Android despierta la app a la hora de empezar.
 */
final class ZenitRecordings {
    interface Listener {
        void changed(String json);
    }

    static final class Rec {
        String id;
        String channelId;
        String title;
        String url;
        String path;
        String meta;
        long startAt;
        long endAt;      // 0 = hasta que se pare
        long bytes;
        String status = "scheduled"; // scheduled, recording, done, error
        String error;
        long added;
    }

    static final String ACTION_ALARM = "org.tvshell.iptvnator.ZENIT_RECORDING";

    private static ZenitRecordings instance;

    static synchronized ZenitRecordings get(Context context) {
        if (instance == null) instance = new ZenitRecordings(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final File store;
    private final List<Rec> recs = new ArrayList<>();
    private final Map<String, Thread> running = new LinkedHashMap<>();
    private final Map<String, Boolean> stopFlags = new LinkedHashMap<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final OkHttpClient http = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build();
    private volatile int active;
    private Listener listener;
    private long lastNotify;
    private ServerSocket server;
    private int port;
    private final Runnable tickLater = this::tick;

    private ZenitRecordings(Context context) {
        this.context = context;
        store = new File(context.getFilesDir(), "zenit-recordings.json");
        load();
        ensureServer();
        main.post(this::tick);
    }

    boolean busy() {
        return active > 0;
    }

    synchronized void setListener(Listener listener) {
        this.listener = listener;
        notifyChanged(true);
    }

    // ------------------------------------------------------------------ órdenes

    void command(String op, Object payload) {
        Map<?, ?> data = payload instanceof Map ? (Map<?, ?>) payload : null;
        String id = string(data, "id");
        switch (op == null ? "" : op) {
            case "list":
                notifyChanged(true);
                break;
            case "add":
                add(string(data, "channelId"), string(data, "url"), string(data, "title"),
                    string(data, "meta"), (int) number(data, "volume"),
                    number(data, "startAt"), number(data, "endAt"));
                break;
            case "stop":
                stop(id);
                break;
            case "setEnd":
                setEnd(id, number(data, "endAt"));
                break;
            case "delete":
                delete(id);
                break;
            default:
                break;
        }
    }

    /** Fichero de una grabación terminada (para verla), o null. */
    synchronized String localFile(String id) {
        Rec r = find(id);
        if (r == null || "scheduled".equals(r.status)) return null;
        File f = new File(r.path);
        return f.isFile() ? f.getAbsolutePath() : null;
    }

    private void add(String channelId, String url, String title, String meta, int volume,
            long startAt, long endAt) {
        if (channelId == null || url == null || !url.matches("(?i)https?://.+")) return;
        long now = System.currentTimeMillis();
        if (startAt <= 0 || startAt < now) startAt = now;
        if (endAt > 0 && endAt <= startAt + 30_000) return;
        List<File> dirs = ZenitDownloads.get(context).volumeDirs();
        if (dirs.isEmpty()) return;
        if (volume < 0 || volume >= dirs.size()) volume = 0;
        File dir = new File(dirs.get(volume), "Grabaciones");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        String safe = (title == null ? "Grabación" : title).replaceAll("[^\\p{L}\\p{N} ._-]", "").trim();
        if (safe.isEmpty()) safe = "Grabación";
        if (safe.length() > 70) safe = safe.substring(0, 70);
        String stamp = new SimpleDateFormat("yyyy-MM-dd HH.mm", Locale.ROOT).format(new Date(startAt));
        Rec r = new Rec();
        r.id = "rec-" + Long.toString(now, 36) + "-" + Integer.toHexString((channelId + startAt).hashCode());
        r.channelId = channelId;
        r.title = title == null ? "Grabación" : title;
        r.url = url;
        r.path = new File(dir, safe + " " + stamp + ".ts").getAbsolutePath();
        r.meta = meta;
        r.startAt = startAt;
        r.endAt = endAt;
        r.added = now;
        synchronized (this) {
            recs.add(0, r);
            save();
        }
        tick();
        notifyChanged(true);
    }

    private void stop(String id) {
        boolean wasScheduled = false;
        synchronized (this) {
            Rec r = find(id);
            if (r == null) return;
            if ("scheduled".equals(r.status)) {
                recs.remove(r); // programada que aún no ha empezado: se cancela
                wasScheduled = true;
            } else if ("recording".equals(r.status)) {
                stopFlags.put(id, true);
                r.endAt = System.currentTimeMillis();
            }
            save();
        }
        if (wasScheduled) scheduleAlarm();
        notifyChanged(true);
    }

    private void setEnd(String id, long endAt) {
        synchronized (this) {
            Rec r = find(id);
            if (r == null || "done".equals(r.status) || "error".equals(r.status)) return;
            long min = Math.max(System.currentTimeMillis(), r.startAt) + 60_000;
            r.endAt = endAt <= 0 ? 0 : Math.max(endAt, min);
            save();
        }
        notifyChanged(true);
    }

    private void delete(String id) {
        synchronized (this) {
            Rec r = find(id);
            if (r == null) return;
            stopFlags.put(id, true);
            recs.remove(r);
            //noinspection ResultOfMethodCallIgnored
            new File(r.path).delete();
            save();
        }
        scheduleAlarm();
        notifyChanged(true);
    }

    // ------------------------------------------------------------------ programación

    /** Empieza lo que toca, cierra lo pasado y deja la alarma de la siguiente. */
    void tick() {
        long now = System.currentTimeMillis();
        List<Rec> start = new ArrayList<>();
        synchronized (this) {
            for (Rec r : recs) {
                boolean due = r.startAt <= now + 5_000;
                boolean over = r.endAt > 0 && r.endAt <= now;
                if ("scheduled".equals(r.status) && due) {
                    if (over) {
                        r.status = "error";
                        r.error = "No se pudo grabar: la tele estaba apagada o sin la app";
                    } else start.add(r);
                } else if ("recording".equals(r.status) && !running.containsKey(r.id)) {
                    // La app se cerró grabando: sigue si aún no ha terminado.
                    if (over) r.status = new File(r.path).isFile() ? "done" : "error";
                    else start.add(r);
                }
            }
            save();
        }
        for (Rec r : start) begin(r);
        scheduleAlarm();
        notifyChanged(true);
        // Mientras haya algo pendiente cerca, se vuelve a mirar cada medio minuto.
        main.removeCallbacks(tickLater);
        if (hasPending()) main.postDelayed(tickLater, 30_000);
    }

    private synchronized boolean hasPending() {
        for (Rec r : recs) if ("scheduled".equals(r.status)) return true;
        return false;
    }

    private void scheduleAlarm() {
        long next = Long.MAX_VALUE;
        synchronized (this) {
            for (Rec r : recs) if ("scheduled".equals(r.status)) next = Math.min(next, r.startAt);
        }
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        Intent intent = new Intent(context, ZenitRecordingReceiver.class).setAction(ACTION_ALARM);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pending = PendingIntent.getBroadcast(context, 4711, intent, flags);
        alarms.cancel(pending);
        if (next == Long.MAX_VALUE) return;
        long at = Math.max(System.currentTimeMillis() + 1000, next - 20_000); // un poco antes
        try {
            boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
            if (exact && Build.VERSION.SDK_INT >= 23) {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
            } else if (exact) {
                alarms.setExact(AlarmManager.RTC_WAKEUP, at, pending);
            } else if (Build.VERSION.SDK_INT >= 23) {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, Math.max(System.currentTimeMillis() + 1000, next - 120_000), pending);
            } else {
                alarms.set(AlarmManager.RTC_WAKEUP, at, pending);
            }
        } catch (SecurityException e) {
            alarms.set(AlarmManager.RTC_WAKEUP, at, pending);
        }
    }

    // ------------------------------------------------------------------ grabar

    private void begin(Rec r) {
        synchronized (this) {
            if (running.containsKey(r.id)) return;
            r.status = "recording";
            r.error = null;
            stopFlags.remove(r.id);
            save();
            Thread t = new Thread(() -> record(r), "zenit-rec");
            running.put(r.id, t);
            active = running.size();
            t.start();
        }
        ZenitDownloadService.start(context);
        ZenitDownloads.get(context).hold(true);
        ensureServer();
    }

    private void record(Rec r) {
        File file = new File(r.path);
        byte[] buffer = new byte[188 * 1024];
        int failures = 0;
        try (FileOutputStream out = new FileOutputStream(file, true)) {
            while (!stopped(r)) {
                Request request = new Request.Builder().url(r.url)
                    .header("User-Agent", "Mozilla/5.0 (Linux; Android) ZenitPlay").build();
                try (Response response = http.newCall(request).execute()) {
                    if (!response.isSuccessful()) throw new IOException("HTTP " + response.code());
                    ResponseBody body = response.body();
                    if (body == null) throw new IOException("sin datos");
                    try (InputStream in = body.byteStream()) {
                        int read;
                        while (!stopped(r) && (read = in.read(buffer)) != -1) {
                            out.write(buffer, 0, read);
                            synchronized (this) {
                                r.bytes += read;
                            }
                            failures = 0;
                            notifyChanged(false);
                        }
                    }
                } catch (IOException e) {
                    failures++;
                    synchronized (this) {
                        r.error = failures > 2 ? "Se ha cortado: volviendo a conectar…" : null;
                    }
                    notifyChanged(true);
                    if (stopped(r)) break;
                    sleep(Math.min(15_000, 2000L * failures));
                }
            }
        } catch (IOException e) {
            synchronized (this) {
                r.error = "No se puede escribir: ¿falta espacio o has quitado el pen?";
            }
        }
        boolean any;
        synchronized (this) {
            running.remove(r.id);
            active = running.size();
            stopFlags.remove(r.id);
            if (recs.contains(r)) {
                r.status = file.isFile() && file.length() > 0 ? "done" : "error";
                if ("done".equals(r.status)) r.error = null;
                else if (r.error == null) r.error = "No se ha podido grabar";
            }
            save();
            any = !running.isEmpty();
        }
        if (!any) {
            ZenitDownloads.get(context).hold(false);
            ZenitDownloadService.release(context);
        }
        notifyChanged(true);
    }

    private synchronized boolean stopped(Rec r) {
        if (Boolean.TRUE.equals(stopFlags.get(r.id)) || !recs.contains(r)) return true;
        return r.endAt > 0 && System.currentTimeMillis() >= r.endAt;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    // ------------------------------------------------------------------ ver mientras graba

    /**
     * Servidor local: /rec/<id> entrega la grabación según se escribe, como si
     * fuera el canal en directo (?from=0: desde el principio).
     */
    private synchronized void ensureServer() {
        if (server != null) return;
        try {
            server = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
            port = server.getLocalPort();
            Thread t = new Thread(this::serve, "zenit-rec-server");
            t.setDaemon(true);
            t.start();
        } catch (IOException e) {
            server = null;
        }
    }

    private void serve() {
        while (true) {
            final Socket socket;
            try {
                socket = server.accept();
            } catch (IOException e) {
                return;
            }
            Thread t = new Thread(() -> stream(socket), "zenit-rec-client");
            t.setDaemon(true);
            t.start();
        }
    }

    private void stream(Socket socket) {
        try (Socket s = socket; InputStream in = s.getInputStream(); OutputStream out = s.getOutputStream()) {
            byte[] head = new byte[4096];
            int n = in.read(head);
            if (n <= 0) return;
            String line = new String(head, 0, n, StandardCharsets.ISO_8859_1).split("\r\n", 2)[0];
            String[] parts = line.split(" ");
            String target = parts.length > 1 ? parts[1] : "";
            boolean fromStart = target.contains("from=0");
            String id = target.replaceFirst("^/rec/", "").replaceFirst("\\?.*$", "");
            Rec r;
            synchronized (this) {
                r = find(id);
            }
            if (r == null || !target.startsWith("/rec/")) {
                out.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
                return;
            }
            File file = new File(r.path);
            boolean live;
            synchronized (this) {
                live = running.containsKey(r.id);
            }
            if (!live) {
                // Grabación terminada: archivo normal, con saltos (Range).
                serveFile(out, file, new String(head, 0, n, StandardCharsets.ISO_8859_1));
                return;
            }
            out.write(("HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nCache-Control: no-cache\r\n"
                + "Connection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            long waited = 0;
            while (!file.isFile() && waited < 15_000) {
                sleep(200);
                waited += 200;
            }
            try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
                long pos = fromStart ? 0 : Math.max(0, raf.length() - 2L * 1024 * 1024);
                pos -= pos % 188;
                byte[] buf = new byte[188 * 512];
                while (true) {
                    raf.seek(pos);
                    int read = raf.read(buf);
                    if (read > 0) {
                        out.write(buf, 0, read);
                        pos += read;
                        continue;
                    }
                    boolean still;
                    synchronized (this) {
                        still = running.containsKey(r.id);
                    }
                    if (!still) break;
                    sleep(150);
                }
            }
            out.flush();
        } catch (IOException ignored) {
            // el reproductor ha cerrado
        }
    }

    private static void serveFile(OutputStream out, File file, String request) throws IOException {
        if (!file.isFile()) {
            out.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
            return;
        }
        long length = file.length();
        long from = 0;
        java.util.regex.Matcher m = java.util.regex.Pattern
            .compile("(?im)^range:\\s*bytes=(\\d+)-").matcher(request);
        boolean ranged = m.find();
        if (ranged) from = Math.min(Long.parseLong(m.group(1)), length);
        String headers = (ranged ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n")
            + "Content-Type: video/mp2t\r\nAccept-Ranges: bytes\r\n"
            + "Content-Length: " + (length - from) + "\r\n"
            + (ranged ? "Content-Range: bytes " + from + "-" + (length - 1) + "/" + length + "\r\n" : "")
            + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.ISO_8859_1));
        try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
            raf.seek(from);
            byte[] buf = new byte[256 * 1024];
            int read;
            while ((read = raf.read(buf)) != -1) out.write(buf, 0, read);
        }
        out.flush();
    }

    // ------------------------------------------------------------------ estado

    private Rec find(String id) {
        if (id == null) return null;
        for (Rec r : recs) if (id.equals(r.id)) return r;
        return null;
    }

    private void notifyChanged(boolean force) {
        long now = System.currentTimeMillis();
        if (!force && now - lastNotify < 1000) return;
        lastNotify = now;
        final String json;
        final Listener target;
        synchronized (this) {
            target = listener;
            if (target == null) return;
            List<Object> items = new ArrayList<>();
            for (Rec r : recs) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("id", r.id);
                m.put("channelId", r.channelId);
                m.put("title", r.title);
                m.put("status", "done".equals(r.status) && !new File(r.path).isFile() ? "missing" : r.status);
                m.put("startAt", r.startAt);
                m.put("endAt", r.endAt);
                m.put("bytes", r.bytes);
                m.put("error", r.error);
                m.put("meta", r.meta);
                m.put("place", ZenitDownloads.get(context).volumeDirs().size() > 0
                    && r.path.startsWith(ZenitDownloads.get(context).volumeDirs().get(0).getAbsolutePath())
                    ? "tele" : "externo");
                if (server != null && !"scheduled".equals(r.status)) {
                    // tail: lo último (en directo); play: desde el principio.
                    m.put("tail", "http://127.0.0.1:" + port + "/rec/" + r.id);
                    m.put("play", "http://127.0.0.1:" + port + "/rec/" + r.id + "?from=0");
                }
                items.add(m);
            }
            Map<String, Object> state = new LinkedHashMap<>();
            state.put("items", items);
            json = Json.write(state);
        }
        main.post(() -> target.changed(json));
    }

    private void load() {
        if (!store.isFile()) return;
        try (InputStream in = new FileInputStream(store)) {
            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) bytes.write(buffer, 0, read);
            Object parsed = Json.parse(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            if (!(parsed instanceof List)) return;
            for (Object o : (List<?>) parsed) {
                if (!(o instanceof Map)) continue;
                Map<?, ?> m = (Map<?, ?>) o;
                Rec r = new Rec();
                r.id = string(m, "id");
                r.channelId = string(m, "channelId");
                r.title = string(m, "title");
                r.url = string(m, "url");
                r.path = string(m, "path");
                r.meta = string(m, "meta");
                r.startAt = number(m, "startAt");
                r.endAt = number(m, "endAt");
                r.bytes = number(m, "bytes");
                r.status = string(m, "status");
                r.error = string(m, "error");
                r.added = number(m, "added");
                if (r.id != null && r.path != null && r.status != null) recs.add(r);
            }
        } catch (IOException | RuntimeException ignored) {
            // un fichero dañado no impide seguir
        }
    }

    private synchronized void save() {
        List<Object> list = new ArrayList<>();
        for (Rec r : recs) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", r.id);
            m.put("channelId", r.channelId);
            m.put("title", r.title);
            m.put("url", r.url);
            m.put("path", r.path);
            m.put("meta", r.meta);
            m.put("startAt", r.startAt);
            m.put("endAt", r.endAt);
            m.put("bytes", r.bytes);
            m.put("status", r.status);
            m.put("error", r.error);
            m.put("added", r.added);
            list.add(m);
        }
        try (FileOutputStream out = new FileOutputStream(store)) {
            out.write(Json.write(list).getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
            // se reintenta en el siguiente cambio
        }
    }

    private static String string(Map<?, ?> data, String key) {
        Object value = data == null ? null : data.get(key);
        return value instanceof String ? (String) value : null;
    }

    private static long number(Map<?, ?> data, String key) {
        Object value = data == null ? null : data.get(key);
        return value instanceof Number ? ((Number) value).longValue() : 0;
    }
}
