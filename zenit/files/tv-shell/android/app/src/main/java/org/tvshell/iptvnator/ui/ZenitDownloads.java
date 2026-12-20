package org.tvshell.iptvnator.ui;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.storage.StorageManager;
import android.os.storage.StorageVolume;

import androidx.core.content.FileProvider;

import org.tvshell.iptvnator.backend.Json;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Zenit Play: descargas de películas y episodios a la tele, a un pen o a una
 * tarjeta. Cada destino es la carpeta propia de la app en ese almacenamiento
 * (Android/data/com.zenitplay.tv/files/Movies), así que no hace falta pedir
 * permisos. Las descargas van de una en una y se pueden pausar y continuar
 * (con Range) aunque se cierre la app.
 */
final class ZenitDownloads {
    interface Listener {
        void changed(String json);
    }

    static final class Entry {
        String id;          // id del título en la interfaz de TV
        String title;
        String url;
        String path;        // fichero en disco
        String meta;        // JSON del título (para volver a abrirlo)
        long total = -1;
        long done;
        String status = "queued"; // queued, downloading, paused, done, error
        String error;
        long added;
    }

    private static ZenitDownloads instance;

    static synchronized ZenitDownloads get(Context context) {
        if (instance == null) instance = new ZenitDownloads(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final File store;
    private final List<Entry> entries = new ArrayList<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final OkHttpClient http = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build();
    private Listener listener;
    private Entry active;
    private volatile boolean stopActive;
    /** Mientras se graba, las descargas esperan (la cuenta suele tener una sola conexión). */
    private volatile boolean held;
    private long lastNotify;

    private ZenitDownloads(Context context) {
        this.context = context;
        store = new File(context.getFilesDir(), "zenit-downloads.json");
        load();
        // Lo que se quedó a medias al cerrar la app sigue en pausa.
        for (Entry e : entries) {
            if ("downloading".equals(e.status) || "queued".equals(e.status)) e.status = "paused";
        }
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
            case "start":
                start(id, string(data, "url"), string(data, "title"), string(data, "meta"),
                    (int) number(data, "volume"), string(data, "ext"));
                break;
            case "pause":
                pause(id);
                break;
            case "resume":
                resume(id);
                break;
            case "delete":
                delete(id);
                break;
            case "open":
                open(id);
                break;
            default:
                break;
        }
    }

    /** ¿Hay una descarga en marcha? */
    synchronized boolean busy() {
        return active != null;
    }

    /** Las grabaciones paran (y luego reanudan) la descarga en curso. */
    void hold(boolean value) {
        synchronized (this) {
            held = value;
            if (value && active != null) {
                active.status = "queued"; // vuelve a la cola y sigue donde iba
                stopActive = true;
            }
        }
        if (!value) worker.execute(this::runQueue);
        notifyChanged(true);
    }

    /** Fichero local ya descargado de un título, o null. */
    synchronized String localFile(String id) {
        Entry e = find(id);
        if (e == null || !"done".equals(e.status)) return null;
        File f = new File(e.path);
        return f.isFile() ? f.getAbsolutePath() : null;
    }

    /**
     * Móvil/tablet: abre una descarga terminada con el reproductor de vídeo del aparato
     * (VLC, MX Player, el de la galería…). Solo ficheros de la carpeta de la app.
     */
    private void open(String id) {
        String path = localFile(id);
        if (path == null) {
            notifyChanged(true);
            return;
        }
        File file = new File(path);
        String name = file.getName().toLowerCase(java.util.Locale.ROOT);
        String type = name.endsWith(".mp4") || name.endsWith(".m4v") ? "video/mp4"
            : name.endsWith(".mkv") ? "video/x-matroska"
            : name.endsWith(".ts") ? "video/mp2t"
            : name.endsWith(".avi") ? "video/x-msvideo" : "video/*";
        try {
            Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".zenitupdate", file);
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(view, "Ver con…")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            context.startActivity(chooser);
        } catch (RuntimeException ex) {
            main.post(() -> android.widget.Toast.makeText(context,
                "No hay ninguna app para ver vídeos. Instala VLC desde Play Store.",
                android.widget.Toast.LENGTH_LONG).show());
        }
    }

    private synchronized void start(String id, String url, String title, String meta,
            int volume, String ext) {
        if (id == null || url == null || !url.matches("(?i)https?://.+")) return;
        Entry existing = find(id);
        if (existing != null) {
            if (!"done".equals(existing.status)) resume(id);
            return;
        }
        List<File> dirs = volumeDirs();
        if (volume < 0 || volume >= dirs.size()) volume = 0;
        if (dirs.isEmpty()) return;
        File dir = dirs.get(volume);
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        String safe = (title == null ? "video" : title).replaceAll("[^\\p{L}\\p{N} ._-]", "").trim();
        if (safe.isEmpty()) safe = "video";
        if (safe.length() > 80) safe = safe.substring(0, 80);
        String extension = ext != null && ext.matches("[A-Za-z0-9]{2,5}") ? ext : "mkv";
        File file = new File(dir, safe + " [" + Integer.toHexString(id.hashCode()) + "]." + extension);
        Entry e = new Entry();
        e.id = id;
        e.title = title == null ? "Vídeo" : title;
        e.url = url;
        e.path = file.getAbsolutePath();
        e.meta = meta;
        e.added = System.currentTimeMillis();
        e.done = file.isFile() ? file.length() : 0;
        entries.add(0, e);
        save();
        schedule();
        notifyChanged(true);
    }

    private synchronized void pause(String id) {
        Entry e = find(id);
        if (e == null || "done".equals(e.status)) return;
        e.status = "paused";
        if (e == active) stopActive = true;
        save();
        notifyChanged(true);
    }

    private synchronized void resume(String id) {
        Entry e = find(id);
        if (e == null || "done".equals(e.status)) return;
        e.status = "queued";
        e.error = null;
        save();
        schedule();
        notifyChanged(true);
    }

    private synchronized void delete(String id) {
        Entry e = find(id);
        if (e == null) return;
        if (e == active) stopActive = true;
        entries.remove(e);
        //noinspection ResultOfMethodCallIgnored
        new File(e.path).delete();
        save();
        notifyChanged(true);
    }

    // ------------------------------------------------------------------ descarga

    private void schedule() {
        ZenitDownloadService.start(context);
        worker.execute(this::runQueue);
    }

    private void runQueue() {
        while (true) {
            Entry next;
            synchronized (this) {
                if (active != null) return;
                if (held) {
                    ZenitDownloadService.release(context);
                    return;
                }
                next = null;
                for (int i = entries.size() - 1; i >= 0; i--) {
                    if ("queued".equals(entries.get(i).status)) {
                        next = entries.get(i);
                        break;
                    }
                }
                if (next == null) {
                    ZenitDownloadService.release(context);
                    return;
                }
                active = next;
                stopActive = false;
                next.status = "downloading";
                save();
            }
            notifyChanged(true);
            download(next);
            synchronized (this) {
                active = null;
                save();
                if (held) {
                    ZenitDownloadService.release(context);
                    return;
                }
            }
            notifyChanged(true);
        }
    }

    private void download(Entry e) {
        File file = new File(e.path);
        long offset = file.isFile() ? file.length() : 0;
        Request.Builder request = new Request.Builder().url(e.url)
            .header("User-Agent", "Mozilla/5.0 (Linux; Android) ZenitPlay");
        if (offset > 0) request.header("Range", "bytes=" + offset + "-");
        try (Response response = http.newCall(request.build()).execute()) {
            if (!response.isSuccessful()) throw new IOException("HTTP " + response.code());
            boolean append = offset > 0 && response.code() == 206;
            if (!append) offset = 0;
            ResponseBody body = response.body();
            if (body == null) throw new IOException("sin datos");
            long length = body.contentLength();
            synchronized (this) {
                e.done = offset;
                e.total = length > 0 ? offset + length : -1;
            }
            File parent = file.getParentFile();
            if (parent != null && length > 0 && parent.getUsableSpace() < length + (50L << 20)) {
                throw new IOException("no hay espacio");
            }
            byte[] buffer = new byte[256 * 1024];
            try (InputStream in = body.byteStream();
                 FileOutputStream out = new FileOutputStream(file, append)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    if (stopActive) return;
                    out.write(buffer, 0, read);
                    synchronized (this) {
                        e.done += read;
                    }
                    notifyChanged(false);
                }
            }
            synchronized (this) {
                if (e.total > 0 && e.done < e.total) throw new IOException("descarga incompleta");
                e.status = "done";
                e.total = e.done;
            }
        } catch (IOException | RuntimeException ex) {
            synchronized (this) {
                if (!stopActive) {
                    e.status = "error";
                    e.error = describe(ex);
                }
            }
        }
    }

    private static String describe(Exception ex) {
        String message = ex.getMessage();
        if (message == null) return "Error de conexión";
        if (message.startsWith("HTTP 4")) return "El proveedor no deja descargarlo (" + message + ")";
        if (message.contains("espacio")) return "No hay espacio suficiente";
        if (message.contains("incompleta")) return "La descarga se cortó";
        return "Error de conexión";
    }

    // ------------------------------------------------------------------ almacenamiento

    /** Carpetas de la app en cada almacenamiento montado (tele, pen, tarjeta). */
    List<File> volumeDirs() {
        List<File> dirs = new ArrayList<>();
        File[] all = context.getExternalFilesDirs(Environment.DIRECTORY_MOVIES);
        if (all != null) {
            for (File f : all) {
                if (f != null && Environment.MEDIA_MOUNTED.equals(Environment.getExternalStorageState(f))) {
                    dirs.add(f);
                }
            }
        }
        if (dirs.isEmpty()) dirs.add(new File(context.getFilesDir(), "Movies"));
        return dirs;
    }

    private List<Object> volumes() {
        List<Object> list = new ArrayList<>();
        StorageManager storage = (StorageManager) context.getSystemService(Context.STORAGE_SERVICE);
        List<File> dirs = volumeDirs();
        for (int i = 0; i < dirs.size(); i++) {
            File dir = dirs.get(i);
            Map<String, Object> v = new LinkedHashMap<>();
            String label = null;
            boolean removable = false;
            if (storage != null && Build.VERSION.SDK_INT >= 24) {
                try {
                    StorageVolume volume = storage.getStorageVolume(dir);
                    if (volume != null) {
                        label = volume.getDescription(context);
                        removable = volume.isRemovable();
                    }
                } catch (RuntimeException ignored) {
                    // algunos fabricantes no lo admiten
                }
            }
            if (label == null) label = i == 0 ? "Memoria de la tele" : "Almacenamiento " + (i + 1);
            v.put("index", i);
            v.put("label", label);
            v.put("removable", removable || i > 0);
            v.put("free", dir.getParentFile() != null && dir.getParentFile().exists()
                ? dir.getParentFile().getUsableSpace() : dir.getUsableSpace());
            v.put("total", dir.getTotalSpace());
            list.add(v);
        }
        return list;
    }

    // ------------------------------------------------------------------ estado

    private Entry find(String id) {
        if (id == null) return null;
        for (Entry e : entries) if (id.equals(e.id)) return e;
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
            Map<String, Object> state = new LinkedHashMap<>();
            List<Object> items = new ArrayList<>();
            for (Entry e : entries) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("id", e.id);
                m.put("title", e.title);
                m.put("status", "done".equals(e.status) && !new File(e.path).isFile() ? "missing" : e.status);
                m.put("done", e.done);
                m.put("total", e.total);
                m.put("error", e.error);
                m.put("meta", e.meta);
                m.put("added", e.added);
                m.put("place", placeOf(e.path));
                items.add(m);
            }
            state.put("items", items);
            state.put("held", held);
            state.put("volumes", volumes());
            json = Json.write(state);
        }
        main.post(() -> target.changed(json));
    }

    private String placeOf(String path) {
        List<File> dirs = volumeDirs();
        for (int i = 0; i < dirs.size(); i++) {
            if (path != null && path.startsWith(dirs.get(i).getAbsolutePath())) {
                return i == 0 ? "tele" : "externo";
            }
        }
        return "externo";
    }

    private void load() {
        if (!store.isFile()) return;
        try {
            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            try (InputStream in = new java.io.FileInputStream(store)) {
                byte[] buffer = new byte[16 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) bytes.write(buffer, 0, read);
            }
            Object parsed = Json.parse(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            if (!(parsed instanceof List)) return;
            for (Object o : (List<?>) parsed) {
                if (!(o instanceof Map)) continue;
                Map<?, ?> m = (Map<?, ?>) o;
                Entry e = new Entry();
                e.id = string(m, "id");
                e.title = string(m, "title");
                e.url = string(m, "url");
                e.path = string(m, "path");
                e.meta = string(m, "meta");
                e.total = number(m, "total");
                e.done = number(m, "done");
                e.status = string(m, "status");
                e.error = string(m, "error");
                e.added = number(m, "added");
                if (e.id != null && e.path != null && e.status != null) entries.add(e);
            }
        } catch (IOException | RuntimeException ignored) {
            // un fichero dañado no impide seguir
        }
    }

    private synchronized void save() {
        List<Object> list = new ArrayList<>();
        for (Entry e : entries) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", e.id);
            m.put("title", e.title);
            m.put("url", e.url);
            m.put("path", e.path);
            m.put("meta", e.meta);
            m.put("total", e.total);
            m.put("done", e.done);
            m.put("status", e.status);
            m.put("error", e.error);
            m.put("added", e.added);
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
