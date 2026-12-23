package org.tvshell.iptvnator.ui;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.Log;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.audio.AudioOffloadSupport;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.ForwardingAudioSink;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.tvshell.iptvnator.backend.Json;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import okhttp3.HttpUrl;

/**
 * Zenit Play: reproductor de Android (ExoPlayer) incrustado en la interfaz de TV.
 *
 * El vídeo se pinta en una superficie DETRÁS del WebView. La página deja
 * transparente el hueco del reproductor (vista previa o pantalla completa) y
 * dibuja sus controles encima. La página lo maneja con mensajes
 * ["zenitVideo", orden, datos] y recibe el estado en window.__zenitVideoEvent.
 */
final class ZenitVideo {
    private static final long TICK_MS = 500;

    private final Activity activity;
    private final WebView webView;
    private final PlayerView view;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private String url;
    private boolean live;
    private long startMs;
    private boolean started;
    // Zenit Play: idioma y subtítulos (Ajustes → Audio y subtítulos).
    /** Idioma de audio preferido ("es", "en"…; vacío = el que traiga el vídeo). */
    private String prefAudioLang = "es";
    /** forced = forzados automáticos; always = siempre en prefSubLang; off = nunca. */
    private String prefSubMode = "forced";
    private String prefSubLang = "es";
    private float prefScale = 1.3f;
    private int prefColor = Color.WHITE;
    private boolean prefBox = false;
    /** En este vídeo ya se han elegido los subtítulos (solos o a mano). */
    private boolean subsDecided;
    private boolean released;

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (player == null) return;
            send("timeupdate");
            handler.postDelayed(this, TICK_MS);
        }
    };

    ZenitVideo(Activity activity, FrameLayout root, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        view = new PlayerView(activity);
        view.setUseController(false);
        view.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        view.setShutterBackgroundColor(Color.BLACK);
        view.setKeepContentOnPlayerReset(false);
        view.setFocusable(false);
        view.setFocusableInTouchMode(false);
        view.setClickable(false);
        view.setVisibility(View.GONE);
        // Detrás del WebView: la página dibuja sus controles encima del vídeo.
        root.addView(view, 0, new FrameLayout.LayoutParams(1, 1));
        webView.setBackgroundColor(Color.TRANSPARENT);
    }

    /** ["zenitVideo", orden, datos] desde la página. */
    void command(String op, Object payload) {
        if (released || op == null) return;
        Map<?, ?> data = payload instanceof Map ? (Map<?, ?>) payload : null;
        switch (op) {
            case "load":
                readPrefs(data == null ? null : data.get("prefs"));
                externalTried = null; // abrirlo otra vez vuelve a pasar a VLC
                load(string(data, "url"), bool(data, "live"), number(data, "startMs"));
                break;
            case "subStyle":
                readPrefs(data == null ? null : data.get("prefs"));
                applySubtitleStyle();
                break;
            case "loadLocal": {
                readPrefs(data == null ? null : data.get("prefs"));
                // Solo ficheros que ha descargado la propia app.
                String file = ZenitDownloads.get(activity).localFile(string(data, "id"));
                if (file == null) file = ZenitRecordings.get(activity).localFile(string(data, "id"));
                if (file == null) sendError("No se encuentra la descarga");
                else load(Uri.fromFile(new java.io.File(file)).toString(), false, number(data, "startMs"));
                break;
            }
            case "play":
                if (player != null) player.play();
                break;
            case "pause":
                if (player != null) player.pause();
                break;
            case "seek":
                if (player != null && !live) {
                    player.seekTo(Math.max(0, number(data, "ms")));
                    send("seeking");
                }
                break;
            case "stop":
                stop();
                break;
            case "rect":
                place(number(data, "x"), number(data, "y"), number(data, "w"),
                    number(data, "h"), number(data, "vw"));
                break;
            case "audio":
                selectAudio((int) number(data, "group"), (int) number(data, "track"));
                break;
            case "subtitles":
                subsDecided = true;
                selectSubtitles(bool(data, "off"), (int) number(data, "group"), (int) number(data, "track"));
                break;
            default:
                break;
        }
    }

    private void load(String target, boolean isLive, long start) {
        if (target == null) return;
        boolean local = target.startsWith("file://");
        HttpUrl parsed = local ? null : HttpUrl.parse(target);
        if (!local && parsed == null) {
            sendError("Dirección no válida");
            return;
        }
        stop();
        url = target;
        live = isLive;
        startMs = Math.max(0, start);
        started = false;
        lastCode = 0;
        lastHttp = 0;
        lastRetryAfter = 0;
        audioChecked = false;
        // Lo que ya falló así en este aparato se vuelve a abrir en modo compatible.
        final boolean safe = target.equals(safeTried);
        // Lo que el servidor rechazó se pide como lo pide VLC y con conexión nueva.
        final boolean asVlc = !local && target.equals(rejectedTried);
        final OkHttpDataSource.Factory network = local ? null
            : new OkHttpDataSource.Factory(asVlc ? freshClient() : NativePlaybackRequest.client(parsed, null, null));
        if (asVlc) network.setUserAgent(VLC_AGENT);
        Log.setLogLevel(Log.LOG_LEVEL_OFF); // los registros de Media3 pueden llevar la URL
        DataSource.Factory dataSource = local
            ? new DefaultDataSource.Factory(activity)
            : new DefaultDataSource.Factory(activity, network);
        DefaultRenderersFactory renderers = (safe ? new SafeRenderers(activity)
                : new DefaultRenderersFactory(activity))
            .setExtensionRendererMode(safe
                ? DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER
                : DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
            .setEnableDecoderFallback(true);
        // Más colchón que el de serie (50 s) para películas y series: si el
        // proveedor va a tirones un momento, se tira de lo ya descargado en vez
        // de pararse. Con tope de memoria para no ahogar teles con poca RAM.
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
            .setBufferDurationsMs(safe ? 20_000 : 50_000, safe ? 40_000 : 120_000, 2_500, 5_000)
            .setTargetBufferBytes((safe ? 48 : 160) * 1024 * 1024)
            .setPrioritizeTimeOverSizeThresholds(false)
            .build();
        final DefaultMediaSourceFactory sources = new DefaultMediaSourceFactory(dataSource);
        if (!local && !live) sources.setLoadErrorHandlingPolicy(new BusyPolicy(target));
        player = new ExoPlayer.Builder(activity, renderers)
            .setLoadControl(loadControl)
            .setMediaSourceFactory(sources)
            .setAudioAttributes(AudioAttributes.DEFAULT, true)
            .setHandleAudioBecomingNoisy(true)
            .setUsePlatformDiagnostics(false)
            .build();
        player.addListener(new Player.Listener() {
            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                if (isPlaying) {
                    started = true;
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    send("playing");
                } else {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    if (player != null && !player.getPlayWhenReady()) send("pause");
                    else send("waiting");
                }
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) send("ready");
                else if (state == Player.STATE_BUFFERING) send("waiting");
                else if (state == Player.STATE_ENDED) send("ended");
            }

            @Override
            public void onPositionDiscontinuity(Player.PositionInfo oldPosition,
                    Player.PositionInfo newPosition, int reason) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK) send("seeked");
            }

            @Override
            public void onTracksChanged(Tracks tracks) {
                autoSubtitles(tracks);
                send("tracks");
                if (!audioChecked && silent(tracks)) {
                    audioChecked = true;
                    unplayable("audio", "AUDIO_UNSUPPORTED");
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                lastCode = error.errorCode;
                lastHttp = httpStatus(error);
                if (!live && error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS) rejected(error);
                else if (!live && isDoubtful(error.errorCode)) doubtful(error);
                else if (isCodecProblem(error.errorCode)) unplayable("codec", error.getErrorCodeName());
                else sendError(error.getErrorCodeName());
            }
        });
        subsDecided = false;
        TrackSelectionParameters.Builder prefs = player.getTrackSelectionParameters().buildUpon();
        if (!prefAudioLang.isEmpty()) prefs.setPreferredAudioLanguages(prefAudioLang);
        // Los subtítulos los elige autoSubtitles() (forzados) o la persona.
        prefs.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
        player.setTrackSelectionParameters(prefs.build());
        applySubtitleStyle();
        view.setPlayer(player);
        MediaItem.Builder item = new MediaItem.Builder().setUri(target);
        if (live) {
            item.setLiveConfiguration(new MediaItem.LiveConfiguration.Builder()
                .setTargetOffsetMs(C.TIME_UNSET).build());
        }
        if (startMs > 0) player.setMediaItem(item.build(), startMs);
        else player.setMediaItem(item.build());
        player.setPlayWhenReady(true);
        player.prepare();
        handler.removeCallbacks(ticker);
        handler.postDelayed(ticker, TICK_MS);
    }

    // ------------------------------------------------------ otro reproductor

    /**
     * Reproductores que, si están instalados, abren lo que este aparato no puede
     * (vídeo HEVC/4K que no aguanta, audio sin decodificador…). Traen sus propios
     * decodificadores, como MX Player o MaxPlayer.
     */
    static final String[][] EXTERNAL = {
        { "org.videolan.vlc", "VLC" },
        { "com.mxtech.videoplayer.pro", "MX Player" },
        { "com.mxtech.videoplayer.ad", "MX Player" },
        { "com.mxtech.videoplayer.beta", "MX Player" },
        { "com.brouken.player", "Just Player" },
    };

    /** Este vídeo ya se intentó en otro reproductor (no repetir en bucle). */
    private String externalTried;
    /** Ya se ha mirado si este vídeo se queda sin sonido. */
    private boolean audioChecked;

    /** Hay pistas de audio pero este aparato no puede con ninguna: se vería mudo. */
    private boolean silent(Tracks tracks) {
        if (live || player == null) return false;
        boolean any = false;
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            any = true;
            for (int i = 0; i < g.length; i++) if (g.isTrackSupported(i)) return false;
        }
        return any;
    }

    /** Fallos del propio aparato (decodificador, formato), no de la red ni del servidor. */
    private static boolean isCodecProblem(int code) {
        return (code >= PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
                && code < PlaybackException.ERROR_CODE_DECODER_INIT_FAILED + 1000)
            || code == PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED
            || code == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED;
    }

    /** Película o serie que falló y se ha abierto (o se abre ya) en modo compatible. */
    private String safeTried;
    /** Por qué falló la primera vez el vídeo de safeTried. */
    private int deviceCode;
    /** Código del último fallo de Media3 (la página lo enseña para saber qué pasó). */
    private int lastCode;

    /**
     * Fallos que no son claramente del servidor ni del decodificador: la salida
     * de audio (hay TV Box que dicen admitir Dolby directo por HDMI y luego
     * fallan), falta de memoria, errores internos… En ellos se prueba una vez
     * más en modo compatible y, si tampoco, en VLC / MX Player.
     */
    private static boolean isDoubtful(int code) {
        return isAudioOutput(code)
            || code == PlaybackException.ERROR_CODE_UNSPECIFIED
            || code == PlaybackException.ERROR_CODE_TIMEOUT
            || code == PlaybackException.ERROR_CODE_FAILED_RUNTIME_CHECK
            || code == PlaybackException.ERROR_CODE_IO_UNSPECIFIED
            || code == PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED;
    }

    private static boolean isAudioOutput(int code) {
        return code == PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED
            || code == PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED
            || code == PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_INIT_FAILED
            || code == PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_WRITE_FAILED;
    }

    private void doubtful(PlaybackException error) {
        final String target = url;
        final ExoPlayer failed = player;
        if (target == null || failed == null) {
            sendError(error.getErrorCodeName());
            return;
        }
        if (!target.equals(safeTried)) {
            safeTried = target;
            deviceCode = error.errorCode;
            final long at = Math.max(0, failed.getCurrentPosition());
            final boolean play = failed.getPlayWhenReady();
            send("safe");
            // Con un momento de espera: al fallar se ha colgado con el servidor, pero si
            // se vuelve a llamar enseguida hay proveedores que aún cuentan la conexión
            // anterior y rechazan la nueva (2004), que tapaba el fallo de verdad.
            handler.postDelayed(() -> {
                if (released || player != failed) return; // ya se ve otra cosa
                load(target, false, at > 0 ? at : startMs);
                if (!play && player != null) player.pause();
            }, target.startsWith("file://") ? 0 : REJECTED_WAIT_MS);
            return;
        }
        if (isAudioOutput(error.errorCode) || target.startsWith("file://")) {
            unplayable("codec", error.getErrorCodeName());
            return;
        }
        // Puede ser el servidor: a VLC solo si de verdad está dando el vídeo.
        new Thread(() -> {
            final boolean ok = served(target);
            handler.post(() -> {
                if (released || player != failed) return;
                if (ok) unplayable("codec", error.getErrorCodeName());
                else sendError(error.getErrorCodeName());
            });
        }, "zenit-served").start();
    }

    // ------------------------------------------- el servidor lo rechaza (2004)

    /** Como se presenta VLC: hay servidores que rechazan a los reproductores que no conocen. */
    private static final String VLC_AGENT = "VLC/3.0.21 LibVLC/3.0.21";
    /** Lo que se espera a que el proveedor suelte la conexión anterior (la cuenta suele tener una). */
    private static final long REJECTED_WAIT_MS = 1_500;
    /** La segunda espera, si antes falló el aparato: que el modo compatible llegue a probarse de verdad. */
    private static final long REJECTED_LONG_WAIT_MS = 4_000;
    /** Película o serie que el servidor rechazó y se ha vuelto a pedir como VLC. */
    private String rejectedTried;
    /** Lo que contestó el servidor en el último fallo (403, 404…); 0 si no fue eso. */
    private int lastHttp;

    /** «Demasiadas peticiones»: el servidor pide que se espere. */
    private static final int HTTP_BUSY = 429;
    private static final long[] BUSY_WAITS_MS = { 3_000, 6_000, 12_000 };
    private static final int BUSY_MAX_WAIT_S = 20;
    /** Segundos que pidió esperar el servidor (Retry-After) la última vez; 0 si no lo dijo. */
    private volatile int lastRetryAfter;

    private static HttpDataSource.InvalidResponseCodeException httpError(Throwable error) {
        for (Throwable t = error; t != null; t = t.getCause()) {
            if (t instanceof HttpDataSource.InvalidResponseCodeException) {
                return (HttpDataSource.InvalidResponseCodeException) t;
            }
        }
        return null;
    }

    private static int httpStatus(Throwable error) {
        HttpDataSource.InvalidResponseCodeException http = httpError(error);
        return http == null ? 0 : http.responseCode;
    }

    /** Segundos de la cabecera Retry-After; 0 si no viene o es una fecha. */
    static int retryAfter(Map<String, List<String>> headers) {
        if (headers == null) return 0;
        for (Map.Entry<String, List<String>> header : headers.entrySet()) {
            if (!"Retry-After".equalsIgnoreCase(header.getKey())
                || header.getValue() == null || header.getValue().isEmpty()) continue;
            try {
                return Math.max(0, Integer.parseInt(header.getValue().get(0).trim()));
            } catch (NumberFormatException e) {
                return 0;
            }
        }
        return 0;
    }

    /** Cuánto esperar tras el fallo número errorCount (1, 2, 3…) de «demasiadas peticiones». */
    static long busyWaitMs(int errorCount, int retryAfter) {
        if (retryAfter > 0) return Math.min(retryAfter, BUSY_MAX_WAIT_S) * 1000L;
        return BUSY_WAITS_MS[Math.min(Math.max(errorCount, 1), BUSY_WAITS_MS.length) - 1];
    }

    /**
     * Media3 repite lo que falla enseguida (a 0, 1 y 2 s). Con un servidor que
     * contesta «demasiadas peticiones» eso lo alarga: se espera lo que pida, o
     * 3, 6 y 12 s, sin cerrar el vídeo. Los demás fallos, como siempre.
     */
    private final class BusyPolicy extends DefaultLoadErrorHandlingPolicy {
        private final String target;

        BusyPolicy(String target) {
            this.target = target;
        }

        @Override
        public long getRetryDelayMsFor(LoadErrorInfo info) {
            HttpDataSource.InvalidResponseCodeException http = httpError(info.exception);
            if (http == null || http.responseCode != HTTP_BUSY) return super.getRetryDelayMsFor(info);
            final int asked = retryAfter(http.headerFields);
            final long wait = busyWaitMs(info.errorCount, asked);
            final boolean last = info.errorCount > BUSY_WAITS_MS.length;
            handler.post(() -> {
                if (released || !target.equals(url)) return;
                lastRetryAfter = asked;
                if (last) return; // Media3 se rinde: llega onPlayerError
                if (player != null && player.isPlaying()) return; // sigue con lo ya descargado
                Map<String, Object> extra = new LinkedHashMap<>();
                extra.put("waitMs", wait);
                send("busy", extra);
            });
            return wait;
        }
    }

    /** Sin conexiones guardadas ni cookies de lo anterior. */
    private static okhttp3.OkHttpClient freshClient() {
        return new okhttp3.OkHttpClient.Builder().connectionPool(new okhttp3.ConnectionPool()).build();
    }

    /**
     * El servidor contesta con un error a una película o serie. Se pide otra
     * vez, tras un momento, como la pide VLC. Si tampoco y a VLC sí se la da,
     * se abre en VLC / MX Player; si no, sigue el «Reconectando…» de siempre.
     * Si antes ya había fallado por el aparato, va a VLC sin preguntar: es donde
     * tenía que acabar, y el rechazo suele ser por la conexión que se acaba de soltar.
     */
    private void rejected(PlaybackException error) {
        final String target = url;
        final ExoPlayer failed = player;
        if (target == null || failed == null) {
            sendError(error.getErrorCodeName());
            return;
        }
        if (lastHttp == HTTP_BUSY) {
            // Ya se ha esperado (BusyPolicy): pedirlo más veces aquí solo lo empeora.
            if (!target.equals(safeTried) || !openedOutside(target, "codec")) sendError(error.getErrorCodeName());
            return;
        }
        if (!target.equals(rejectedTried)) {
            rejectedTried = target;
            final long at = Math.max(0, failed.getCurrentPosition());
            final boolean play = failed.getPlayWhenReady();
            send("safe");
            handler.postDelayed(() -> {
                if (released || player != failed) return; // ya se ve otra cosa
                load(target, false, at > 0 ? at : startMs);
                if (!play && player != null) player.pause();
            }, target.equals(safeTried) ? REJECTED_LONG_WAIT_MS : REJECTED_WAIT_MS);
            return;
        }
        if (target.equals(safeTried) && openedOutside(target, "codec")) return;
        new Thread(() -> {
            final boolean ok = served(target, VLC_AGENT);
            handler.post(() -> {
                if (released || player != failed) return;
                if (ok) unplayable("codec", error.getErrorCodeName());
                else sendError(error.getErrorCodeName());
            });
        }, "zenit-served").start();
    }

    /** Modo compatible: el sonido lo decodifica la app y sale como PCM, nunca Dolby/DTS directo. */
    private static final class SafeRenderers extends DefaultRenderersFactory {
        SafeRenderers(Context context) {
            super(context);
        }

        @Override
        protected AudioSink buildAudioSink(Context context, boolean floatOutput, boolean playbackParams) {
            AudioSink sink = super.buildAudioSink(context, floatOutput, playbackParams);
            return sink == null ? null : new ForwardingAudioSink(sink) {
                @Override
                public boolean supportsFormat(Format format) {
                    return isPcm(format) && super.supportsFormat(format);
                }

                @Override
                public int getFormatSupport(Format format) {
                    return isPcm(format) ? super.getFormatSupport(format) : SINK_FORMAT_UNSUPPORTED;
                }

                @Override
                public AudioOffloadSupport getFormatOffloadSupport(Format format) {
                    return AudioOffloadSupport.DEFAULT_UNSUPPORTED;
                }
            };
        }

        private static boolean isPcm(Format format) {
            return MimeTypes.AUDIO_RAW.equals(format.sampleMimeType);
        }
    }

    /**
     * Este aparato no puede con el vídeo: películas y series se abren en VLC o
     * MX Player si están instalados (por donde ibas). Si no hay ninguno, se
     * avisa a la página para que lo explique.
     */
    private void unplayable(String why, String code) {
        String target = url;
        if (target == null || live) {
            sendError(code);
            return;
        }
        if (openedOutside(target, why)) return;
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("message", code);
        extra.put("unplayable", why);
        if (lastCode != 0) extra.put("code", lastCode);
        if (lastHttp != 0) extra.put("http", lastHttp);
        if (lastRetryAfter != 0) extra.put("retryAfter", lastRetryAfter);
        if (deviceCode != 0 && url != null && url.equals(safeTried)) extra.put("device", deviceCode);
        if ("audio".equals(why)) send("noaudio", extra); // el vídeo sigue, sin sonido
        else send("error", extra);
    }

    /** Lo abre en VLC / MX Player, por donde iba; false si no hay ninguno o ya se intentó. */
    private boolean openedOutside(String target, String why) {
        if (target.startsWith("file://") || target.equals(externalTried)) return false;
        long at = player == null ? startMs : Math.max(0, player.getCurrentPosition());
        if (at <= 0) at = startMs;
        for (String[] app : EXTERNAL) {
            if (!openExternal(app[0], target, at)) continue;
            externalTried = target;
            Map<String, Object> extra = new LinkedHashMap<>();
            extra.put("app", app[1]);
            extra.put("why", why);
            send("external", extra);
            // Fuera de la llamada de ExoPlayer: soltarlo aquí dentro no es seguro.
            handler.post(() -> {
                if (target.equals(url)) stop();
            });
            return true;
        }
        return false;
    }

    private boolean openExternal(String pkg, String target, long atMs) {
        try {
            activity.startActivity(externalIntent(pkg, target, atMs));
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    /** ¿El servidor da este vídeo? Pide solo el principio. No llamar desde el hilo principal. */
    static boolean served(String target) {
        return served(target, null);
    }

    private static boolean served(String target, String agent) {
        okhttp3.OkHttpClient http = new okhttp3.OkHttpClient.Builder()
            .callTimeout(8, java.util.concurrent.TimeUnit.SECONDS).build();
        okhttp3.Request.Builder request = new okhttp3.Request.Builder().url(target)
            .header("Range", "bytes=0-1023");
        if (agent != null) request.header("User-Agent", agent);
        try (okhttp3.Response response = http.newCall(request.build()).execute()) {
            okhttp3.ResponseBody body = response.body();
            if (!response.isSuccessful() || body == null) return false;
            okhttp3.MediaType type = body.contentType();
            // Un error del proveedor puede llegar como página o JSON con código 200.
            if (type != null && ("text".equals(type.type()) || "json".equals(type.subtype()))) return false;
            return body.byteStream().read() >= 0;
        } catch (java.io.IOException | RuntimeException e) {
            return false;
        } finally {
            http.connectionPool().evictAll(); // la cuenta suele tener una sola conexión
        }
    }

    /** Abrir un vídeo en otro reproductor, por donde iba (también lo usa el móvil, MainActivity). */
    static Intent externalIntent(String pkg, String target, long atMs) {
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(Uri.parse(target), "video/*");
        intent.setPackage(pkg);
        // VLC lee "position" como long y MX Player como int (ms).
        if (pkg.startsWith("org.videolan")) intent.putExtra("position", atMs);
        else intent.putExtra("position", (int) Math.min(Integer.MAX_VALUE, atMs));
        intent.putExtra("from_start", atMs <= 0);
        return intent;
    }

    private void stop() {
        handler.removeCallbacks(ticker);
        if (player != null) {
            view.setPlayer(null);
            player.release();
            player = null;
            activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
        url = null;
    }

    /** Coloca el vídeo en el hueco de la página (px CSS; vw = ancho CSS de la ventana). */
    private void place(long x, long y, long w, long h, long cssWidth) {
        if (w <= 0 || h <= 0 || cssWidth <= 0 || webView.getWidth() <= 0) {
            view.setVisibility(View.GONE);
            return;
        }
        float scale = webView.getWidth() / (float) cssWidth;
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
        params.leftMargin = Math.round(x * scale);
        params.topMargin = Math.round(y * scale);
        view.setLayoutParams(params);
        view.setVisibility(View.VISIBLE);
    }

    private void selectAudio(int group, int track) {
        if (player == null) return;
        Tracks tracks = player.getCurrentTracks();
        int index = 0;
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            if (index++ != group) continue;
            if (track < 0 || track >= g.length) return;
            player.setTrackSelectionParameters(player.getTrackSelectionParameters()
                .buildUpon()
                .setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), track))
                .build());
            return;
        }
    }

    private void readPrefs(Object raw) {
        if (!(raw instanceof Map)) return;
        Map<?, ?> m = (Map<?, ?>) raw;
        if (m.get("audioLang") instanceof String) prefAudioLang = ((String) m.get("audioLang")).trim();
        else if (m.get("audioEs") instanceof Boolean) prefAudioLang = (Boolean) m.get("audioEs") ? "es" : "";
        if (m.get("subMode") instanceof String) prefSubMode = (String) m.get("subMode");
        else if (m.get("forced") instanceof Boolean) prefSubMode = (Boolean) m.get("forced") ? "forced" : "off";
        if (m.get("subLang") instanceof String) prefSubLang = ((String) m.get("subLang")).trim();
        if (m.get("scale") instanceof Number) {
            prefScale = Math.max(0.6f, Math.min(2.2f, ((Number) m.get("scale")).floatValue()));
        }
        if (m.get("color") instanceof String) {
            try {
                prefColor = Color.parseColor((String) m.get("color"));
            } catch (IllegalArgumentException ignored) {
                prefColor = Color.WHITE;
            }
        }
        if (m.get("box") instanceof Boolean) prefBox = (Boolean) m.get("box");
    }

    /** Tamaño, color y fondo de los subtítulos, iguales en todos los vídeos. */
    private void applySubtitleStyle() {
        androidx.media3.ui.SubtitleView sv = view.getSubtitleView();
        if (sv == null) return;
        sv.setApplyEmbeddedStyles(false);
        sv.setApplyEmbeddedFontSizes(false);
        sv.setFractionalTextSize(androidx.media3.ui.SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * prefScale);
        sv.setBottomPaddingFraction(0.07f);
        sv.setStyle(new androidx.media3.ui.CaptionStyleCompat(
            prefColor,
            prefBox ? Color.argb(170, 0, 0, 0) : Color.TRANSPARENT,
            Color.TRANSPARENT,
            prefBox ? androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_NONE
                : androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_OUTLINE,
            Color.BLACK,
            android.graphics.Typeface.DEFAULT_BOLD));
    }

    /**
     * Subtítulos forzados: si el vídeo trae unos "forzados" (solo lo que se habla
     * en otro idioma) del idioma del audio —o en español—, se ponen solos.
     */
    private void autoSubtitles(Tracks tracks) {
        if (player == null || subsDecided || !tracks.containsType(C.TRACK_TYPE_TEXT)) return;
        subsDecided = true;
        if ("off".equals(prefSubMode)) return;
        boolean always = "always".equals(prefSubMode);
        String wanted = norm(prefSubLang);
        String audioLang = null;
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < g.length; i++) {
                if (g.isTrackSelected(i)) audioLang = norm(g.getTrackFormat(i).language);
            }
        }
        Tracks.Group best = null;
        int bestTrack = -1;
        int bestScore = 0;
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < g.length; i++) {
                if (!g.isTrackSupported(i)) continue;
                Format f = g.getTrackFormat(i);
                String label = f.label == null ? "" : f.label.toLowerCase(java.util.Locale.ROOT);
                boolean forced = (f.selectionFlags & C.SELECTION_FLAG_FORCED) != 0
                    || label.contains("forz") || label.contains("forced");
                String lang = norm(f.language);
                int score;
                if (always) {
                    // Siempre en el idioma elegido: mejor los completos que los forzados.
                    if (wanted == null || !wanted.equals(lang)) continue;
                    score = forced ? 1 : 2;
                } else {
                    if (!forced) continue;
                    String preferred = norm(prefAudioLang);
                    score = lang != null && lang.equals(audioLang) ? 3
                        : lang != null && lang.equals(preferred != null ? preferred : "es") ? 2
                        : lang == null ? 1 : 0;
                }
                if (score > bestScore) {
                    best = g;
                    bestTrack = i;
                    bestScore = score;
                }
            }
        }
        if (best == null && !always) {
            // Lo habitual en los proveedores: dos pistas en español sin marcar;
            // la primera son los forzados y la segunda, todo subtitulado.
            // Con dos o más en el idioma del audio se pone la primera; con una sola, ninguna.
            String preferred = norm(prefAudioLang);
            String target = audioLang != null ? audioLang : preferred != null ? preferred : "es";
            Tracks.Group first = null;
            int firstTrack = -1;
            int count = 0;
            for (Tracks.Group g : tracks.getGroups()) {
                if (g.getType() != C.TRACK_TYPE_TEXT) continue;
                for (int i = 0; i < g.length; i++) {
                    if (!g.isTrackSupported(i)) continue;
                    if (!target.equals(norm(g.getTrackFormat(i).language))) continue;
                    if (first == null) {
                        first = g;
                        firstTrack = i;
                    }
                    count++;
                }
            }
            if (count >= 2) {
                best = first;
                bestTrack = firstTrack;
            }
        }
        if (best == null) return;
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            .setOverrideForType(new TrackSelectionOverride(best.getMediaTrackGroup(), bestTrack))
            .build());
    }

    private static String norm(String language) {
        if (language == null) return null;
        String l = androidx.media3.common.util.Util.normalizeLanguageCode(language);
        if (l == null || l.isEmpty() || l.startsWith("und")) return null;
        return l.length() > 2 ? l.substring(0, 2) : l;
    }

    /** Subtítulos: una pista concreta o ninguno. */
    private void selectSubtitles(boolean off, int group, int track) {
        if (player == null) return;
        TrackSelectionParameters.Builder params = player.getTrackSelectionParameters().buildUpon();
        if (off) {
            player.setTrackSelectionParameters(params
                .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .build());
            send("tracks");
            return;
        }
        int index = 0;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_TEXT) continue;
            if (index++ != group) continue;
            if (track < 0 || track >= g.length) return;
            player.setTrackSelectionParameters(params
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                .setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), track))
                .build());
            return;
        }
    }

    private List<Object> textTracks() {
        List<Object> list = new ArrayList<>();
        if (player == null) return list;
        boolean disabled = player.getTrackSelectionParameters().disabledTrackTypes.contains(C.TRACK_TYPE_TEXT);
        int group = 0;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < g.length; i++) {
                Format f = g.getTrackFormat(i);
                Map<String, Object> t = new LinkedHashMap<>();
                t.put("group", group);
                t.put("track", i);
                t.put("label", f.label);
                t.put("language", f.language);
                t.put("codec", f.sampleMimeType);
                t.put("forced", (f.selectionFlags & C.SELECTION_FLAG_FORCED) != 0);
                t.put("selected", !disabled && g.isTrackSelected(i));
                t.put("supported", g.isTrackSupported(i));
                list.add(t);
            }
            group++;
        }
        return list;
    }

    void onPause() {
        if (player != null) player.pause();
    }

    void release() {
        released = true;
        stop();
        handler.removeCallbacksAndMessages(null);
    }

    // ------------------------------------------------------------------ estado → página

    private void sendError(String message) {
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("message", message == null ? "error" : message);
        if (lastCode != 0) extra.put("code", lastCode);
        if (lastHttp != 0) extra.put("http", lastHttp);
        if (lastRetryAfter != 0) extra.put("retryAfter", lastRetryAfter);
        if (deviceCode != 0 && url != null && url.equals(safeTried)) extra.put("device", deviceCode);
        send("error", extra);
    }

    private void send(String type) {
        send(type, null);
    }

    private void send(String type, Map<String, Object> extra) {
        if (released) return;
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("type", type);
        state.put("url", url);
        if (player != null) {
            long duration = player.getDuration();
            state.put("positionMs", Math.max(0, player.getCurrentPosition()));
            state.put("durationMs", live || duration == C.TIME_UNSET ? -1 : duration);
            state.put("playing", player.isPlaying());
            state.put("playWhenReady", player.getPlayWhenReady());
            state.put("state", player.getPlaybackState());
            state.put("seekable", !live && player.isCurrentMediaItemSeekable());
            state.put("started", started);
            if ("tracks".equals(type) || "ready".equals(type)) {
                state.put("audio", audioTracks());
                state.put("subs", textTracks());
            }
        }
        if (extra != null) state.putAll(extra);
        String script = "window.__zenitVideoEvent&&window.__zenitVideoEvent(" + Json.write(state) + ")";
        webView.evaluateJavascript(script, null);
    }

    private List<Object> audioTracks() {
        List<Object> list = new ArrayList<>();
        if (player == null) return list;
        int group = 0;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < g.length; i++) {
                Format f = g.getTrackFormat(i);
                Map<String, Object> t = new LinkedHashMap<>();
                t.put("group", group);
                t.put("track", i);
                t.put("label", f.label);
                t.put("language", f.language);
                t.put("channels", f.channelCount);
                t.put("codec", f.sampleMimeType);
                t.put("selected", g.isTrackSelected(i));
                t.put("supported", g.isTrackSupported(i));
                list.add(t);
            }
            group++;
        }
        return list;
    }

    // ------------------------------------------------------------------ utilidades

    private static String string(Map<?, ?> data, String key) {
        Object value = data == null ? null : data.get(key);
        return value instanceof String ? (String) value : null;
    }

    private static boolean bool(Map<?, ?> data, String key) {
        Object value = data == null ? null : data.get(key);
        return value instanceof Boolean && (Boolean) value;
    }

    private static long number(Map<?, ?> data, String key) {
        Object value = data == null ? null : data.get(key);
        return value instanceof Number ? Math.round(((Number) value).doubleValue()) : 0;
    }
}
