package ai.xarman.remote;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.net.DhcpInfo;
import android.net.Uri;
import android.net.http.SslError;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

/**
 * XARMAN Remoto (Android):
 *  - Descubre el PC en la red local por UDP (puerto 4768).
 *  - Guarda el token de emparejamiento dentro de la app y abre la PWA remota
 *    ya autenticada, buscando el PC de nuevo aunque cambie la IP.
 *  - Muestra la misma esfera, botón Hablar, botones de música y respuestas.
 */
public class MainActivity extends Activity {

    private static final int DISCOVERY_PORT = 4768;
    private static final String DISCOVERY_REQUEST = "XARMAN_DISCOVER_V1";
    private static final int REQ_AUDIO_WEB = 101;
    private static final int REQ_AUDIO_NATIVE = 102;
    private static final Pattern PRIVATE_IPV4 = Pattern.compile(
            "^(10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|192\\.168\\.\\d{1,3}\\.\\d{1,3}|172\\.(1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3})$");
    private static final int COLOR_BG = Color.parseColor("#040b16");
    private static final int COLOR_CYAN = Color.parseColor("#00d4ff");
    private static final int COLOR_SOFT = Color.parseColor("#8fe9ff");
    private static final int COLOR_MUTED = Color.parseColor("#9db7cc");

    private SharedPreferences prefs;
    private FrameLayout rootView;
    private LinearLayout statusView;
    private TextView statusText;
    private ProgressBar progress;
    private Button retryButton;
    private WebView webView;
    private PermissionRequest pendingPermissionRequest;
    private volatile boolean destroyed = false;

    // Grabación nativa del micrófono (respaldo de WebView, sin getUserMedia).
    private final Object recordLock = new Object();
    private AudioRecord audioRecord;
    private Thread recordThread;
    private ByteArrayOutputStream recordBuffer;
    private volatile boolean recording = false;

    private static class Found {
        final String host;
        final int httpsPort;

        Found(String host, int httpsPort) {
            this.host = host;
            this.httpsPort = httpsPort;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("xarman_remote", MODE_PRIVATE);
        if (getWindow() != null) {
            getWindow().setStatusBarColor(COLOR_BG);
            getWindow().setNavigationBarColor(COLOR_BG);
        }
        rootView = new FrameLayout(this);
        rootView.setBackgroundColor(COLOR_BG);
        setContentView(rootView);
        buildStatusView();
        startDiscovery();
    }

    private void buildStatusView() {
        statusView = new LinearLayout(this);
        statusView.setOrientation(LinearLayout.VERTICAL);
        statusView.setGravity(Gravity.CENTER);
        statusView.setPadding(52, 52, 52, 52);
        statusView.setBackgroundColor(COLOR_BG);

        TextView logo = new TextView(this);
        logo.setText("X");
        logo.setTextColor(Color.parseColor("#02121d"));
        logo.setTextSize(40);
        logo.setTypeface(Typeface.DEFAULT_BOLD);
        logo.setGravity(Gravity.CENTER);
        GradientDrawable badge = new GradientDrawable();
        badge.setShape(GradientDrawable.RECTANGLE);
        badge.setCornerRadius(46f);
        badge.setColor(COLOR_CYAN);
        logo.setBackground(badge);
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(132, 132);
        logoLp.gravity = Gravity.CENTER_HORIZONTAL;
        logoLp.bottomMargin = 26;
        statusView.addView(logo, logoLp);

        TextView title = new TextView(this);
        title.setText("XARMAN");
        title.setTextColor(Color.WHITE);
        title.setTextSize(24);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLetterSpacing(0.14f);
        title.setGravity(Gravity.CENTER);
        statusView.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("REMOTO · ANDROID");
        subtitle.setTextColor(COLOR_SOFT);
        subtitle.setTextSize(11);
        subtitle.setLetterSpacing(0.12f);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = 6;
        statusView.addView(subtitle, subLp);

        progress = new ProgressBar(this);
        LinearLayout.LayoutParams progressLp = new LinearLayout.LayoutParams(64, 64);
        progressLp.gravity = Gravity.CENTER_HORIZONTAL;
        progressLp.topMargin = 34;
        progressLp.bottomMargin = 20;
        statusView.addView(progress, progressLp);

        statusText = new TextView(this);
        statusText.setText("Buscando XARMAN en tu red local…");
        statusText.setTextColor(COLOR_MUTED);
        statusText.setTextSize(14);
        statusText.setGravity(Gravity.CENTER);
        statusText.setLineSpacing(0f, 1.25f);
        statusView.addView(statusText);

        retryButton = new Button(this);
        retryButton.setText("Reintentar");
        retryButton.setAllCaps(false);
        retryButton.setTextColor(Color.parseColor("#02121d"));
        retryButton.setTextSize(15);
        retryButton.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setCornerRadius(28f);
        btnBg.setColor(COLOR_CYAN);
        retryButton.setBackground(btnBg);
        retryButton.setVisibility(View.GONE);
        LinearLayout.LayoutParams retryLp = new LinearLayout.LayoutParams(360, 104);
        retryLp.gravity = Gravity.CENTER_HORIZONTAL;
        retryLp.topMargin = 28;
        retryButton.setOnClickListener(v -> startDiscovery());
        statusView.addView(retryButton, retryLp);

        rootView.addView(statusView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void startDiscovery() {
        if (destroyed) return;
        retryButton.setVisibility(View.GONE);
        progress.setVisibility(View.VISIBLE);
        statusText.setText("Buscando XARMAN en tu red local…");
        if (webView != null) {
            webView.setVisibility(View.GONE);
        }
        statusView.setVisibility(View.VISIBLE);

        new Thread(() -> {
            Found found = discoverPc();
            if (found == null) {
                found = scanSubnetForPc();
            }
            if (found == null) {
                String lastHost = prefs.getString("last_host", "");
                int lastPort = prefs.getInt("last_port", 4767);
                if (!lastHost.isEmpty()) {
                    found = new Found(lastHost, lastPort);
                }
            }
            if (destroyed) return;
            if (found == null) {
                final Found none = null;
                runOnUiThread(() -> {
                    if (!destroyed) showDiscoveryError(none);
                });
                return;
            }
            prefs.edit()
                    .putString("last_host", found.host)
                    .putInt("last_port", found.httpsPort)
                    .apply();
            String token = prefs.getString("token", "");
            StringBuilder url = new StringBuilder("https://")
                    .append(found.host)
                    .append(":")
                    .append(found.httpsPort)
                    .append("/m");
            if (!token.isEmpty()) {
                url.append("?remote_token=").append(Uri.encode(token));
            }
            final String finalUrl = url.toString();
            runOnUiThread(() -> {
                if (!destroyed) showWebView(finalUrl);
            });
        }, "xarman-discovery").start();
    }

    private void showDiscoveryError(Found unused) {
        progress.setVisibility(View.GONE);
        statusView.setVisibility(View.VISIBLE);
        statusText.setText(
                "No encontré XARMAN en esta red.\n\n" +
                        "Verifica que:\n" +
                        "• El PC esté encendido y con XARMAN abierto.\n" +
                        "• El celular y el PC estén en la misma Wi-Fi.\n" +
                        "• En el PC, Ajustes → Control remoto esté activado.\n\n" +
                        "Luego toca Reintentar.");
        retryButton.setVisibility(View.VISIBLE);
    }

    private Found discoverPc() {
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket();
            socket.setBroadcast(true);
            byte[] request = DISCOVERY_REQUEST.getBytes(StandardCharsets.UTF_8);
            List<InetAddress> targets = new ArrayList<>();
            targets.add(InetAddress.getByName("255.255.255.255"));
            try {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    DhcpInfo info = wm.getDhcpInfo();
                    if (info != null && info.ipAddress != 0 && info.netmask != 0) {
                        int bc = (info.ipAddress & info.netmask) | ~info.netmask;
                        byte[] b = new byte[]{
                                (byte) (bc & 0xff),
                                (byte) ((bc >> 8) & 0xff),
                                (byte) ((bc >> 16) & 0xff),
                                (byte) ((bc >> 24) & 0xff)
                        };
                        InetAddress broadcast = InetAddress.getByAddress(b);
                        if (!targets.contains(broadcast)) targets.add(broadcast);
                    }
                }
            } catch (Exception ignored) {
                /* sin broadcast de subred: queda 255.255.255.255 */
            }
            long deadline = System.currentTimeMillis() + 6500;
            while (System.currentTimeMillis() < deadline && !destroyed) {
                for (InetAddress target : targets) {
                    try {
                        socket.send(new DatagramPacket(request, request.length, target, DISCOVERY_PORT));
                    } catch (Exception ignored) {
                        /* reintentar en la próxima ronda */
                    }
                }
                long roundUntil = Math.min(deadline, System.currentTimeMillis() + 900);
                while (System.currentTimeMillis() < roundUntil && !destroyed) {
                    try {
                        socket.setSoTimeout(250);
                        byte[] buffer = new byte[2048];
                        DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                        socket.receive(packet);
                        String text = new String(packet.getData(), packet.getOffset(), packet.getLength(),
                                StandardCharsets.UTF_8);
                        JSONObject json = new JSONObject(text);
                        if ("xarman".equals(json.optString("app"))) {
                            int httpsPort = json.optInt("https_port", 0);
                            if (httpsPort > 0) {
                                return new Found(packet.getAddress().getHostAddress(), httpsPort);
                            }
                        }
                    } catch (SocketTimeoutException ignored) {
                        /* seguir esperando hasta agotar la ronda */
                    } catch (Exception ignored) {
                        /* paquete inválido */
                    }
                }
            }
        } catch (Exception ignored) {
            /* sin red o sin permiso */
        } finally {
            if (socket != null) {
                try {
                    socket.close();
                } catch (Exception ignored) {
                    /* ignorar */
                }
            }
        }
        return null;
    }

    /**
     * Respaldo si la red bloquea el broadcast UDP: prueba la misma subred /24 del
     * teléfono contra el puerto HTTPS por defecto de XARMAN (4767).
     */
    private Found scanSubnetForPc() {
        int phoneIp = 0;
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                DhcpInfo info = wm.getDhcpInfo();
                if (info != null) phoneIp = info.ipAddress;
            }
        } catch (Exception ignored) {
            /* sin datos de Wi-Fi */
        }
        if (phoneIp == 0) return null;
        final byte[] base = new byte[]{
                (byte) (phoneIp & 0xff),
                (byte) ((phoneIp >> 8) & 0xff),
                (byte) ((phoneIp >> 16) & 0xff),
                0
        };
        final AtomicReference<Found> result = new AtomicReference<>();
        ExecutorService pool = Executors.newFixedThreadPool(20);
        try {
            for (int host = 1; host <= 254; host++) {
                if (destroyed || result.get() != null) break;
                final int lastOctet = host;
                pool.submit(() -> {
                    if (destroyed || result.get() != null) return;
                    Socket socket = new Socket();
                    try {
                        byte[] addr = new byte[]{base[0], base[1], base[2], (byte) lastOctet};
                        InetAddress inet = InetAddress.getByAddress(addr);
                        socket.connect(new InetSocketAddress(inet, 4767), 180);
                        if (!destroyed) {
                            result.compareAndSet(null, new Found(inet.getHostAddress(), 4767));
                        }
                    } catch (Exception ignored) {
                        /* ese host no es el PC */
                    } finally {
                        try {
                            socket.close();
                        } catch (Exception ignored) {
                            /* ignorar */
                        }
                    }
                });
            }
            long deadline = System.currentTimeMillis() + 6500;
            while (!destroyed && result.get() == null && System.currentTimeMillis() < deadline) {
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    break;
                }
            }
        } finally {
            pool.shutdownNow();
        }
        return result.get();
    }

    private void showWebView(String url) {
        if (webView == null) {
            webView = new WebView(this);
            webView.setBackgroundColor(COLOR_BG);
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            webView.addJavascriptInterface(new NativeBridge(), "XarmanNative");
            webView.setWebViewClient(new XarmanWebViewClient());
            webView.setWebChromeClient(new XarmanChromeClient());
            rootView.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        statusView.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        webView.loadUrl(url);
    }

    private boolean isPrivateHost(String host) {
        if (host == null) return false;
        return host.equals("localhost")
                || host.endsWith(".local")
                || PRIVATE_IPV4.matcher(host).matches();
    }

    private boolean startNativeRecording() {
        synchronized (recordLock) {
            if (recording) return true;
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(() -> requestPermissions(
                        new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO_NATIVE));
                return false;
            }
            try {
                int sampleRate = 16000;
                int minBuf = AudioRecord.getMinBufferSize(
                        sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                if (minBuf <= 0) minBuf = 4096;
                final int chunkSize = Math.max(2048, Math.min(4096, minBuf));
                AudioRecord rec = new AudioRecord(
                        MediaRecorder.AudioSource.MIC,
                        sampleRate,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        Math.max(minBuf * 2, 8192));
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                    try {
                        rec.release();
                    } catch (Exception ignored) {
                        /* ignorar */
                    }
                    return false;
                }
                recordBuffer = new ByteArrayOutputStream();
                audioRecord = rec;
                recording = true;
                rec.startRecording();
                if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                    recording = false;
                    audioRecord = null;
                    recordBuffer = null;
                    try {
                        rec.release();
                    } catch (Exception ignored) {
                        /* ignorar */
                    }
                    return false;
                }
                recordThread = new Thread(() -> {
                    byte[] chunk = new byte[chunkSize];
                    while (true) {
                        boolean still;
                        synchronized (recordLock) {
                            still = recording;
                        }
                        if (!still) break;
                        int read;
                        try {
                            read = rec.read(chunk, 0, chunk.length);
                        } catch (Exception e) {
                            break;
                        }
                        if (read > 0) {
                            synchronized (recordLock) {
                                if (recording && recordBuffer != null) {
                                    recordBuffer.write(chunk, 0, read);
                                }
                            }
                        } else if (read < 0) {
                            break;
                        }
                    }
                }, "xarman-native-mic");
                recordThread.start();
                return true;
            } catch (Exception e) {
                recording = false;
                audioRecord = null;
                recordBuffer = null;
                return false;
            }
        }
    }

    private String stopNativeRecording() {
        AudioRecord rec;
        Thread thread;
        ByteArrayOutputStream buffer;
        synchronized (recordLock) {
            if (!recording && audioRecord == null) return "";
            recording = false;
            rec = audioRecord;
            thread = recordThread;
            buffer = recordBuffer;
            audioRecord = null;
            recordThread = null;
            recordBuffer = null;
        }
        if (rec != null) {
            try {
                rec.stop();
            } catch (Exception ignored) {
                /* ignorar */
            }
        }
        if (thread != null) {
            try {
                thread.join(700);
            } catch (InterruptedException ignored) {
                /* ignorar */
            }
        }
        if (rec != null) {
            try {
                rec.release();
            } catch (Exception ignored) {
                /* ignorar */
            }
        }
        byte[] pcm = buffer != null ? buffer.toByteArray() : new byte[0];
        if (pcm.length < 1600) return "";
        byte[] wav = buildWav(pcm, 16000);
        return Base64.encodeToString(wav, Base64.NO_WRAP);
    }

    private void cancelNativeRecording() {
        AudioRecord rec;
        Thread thread;
        synchronized (recordLock) {
            recording = false;
            rec = audioRecord;
            thread = recordThread;
            audioRecord = null;
            recordThread = null;
            recordBuffer = null;
        }
        if (rec != null) {
            try {
                rec.stop();
            } catch (Exception ignored) {
                /* ignorar */
            }
        }
        if (thread != null) {
            try {
                thread.join(400);
            } catch (InterruptedException ignored) {
                /* ignorar */
            }
        }
        if (rec != null) {
            try {
                rec.release();
            } catch (Exception ignored) {
                /* ignorar */
            }
        }
    }

    private static byte[] buildWav(byte[] pcm, int sampleRate) {
        int dataLen = pcm.length;
        byte[] wav = new byte[44 + dataLen];
        wav[0] = 'R'; wav[1] = 'I'; wav[2] = 'F'; wav[3] = 'F';
        putLE32(wav, 4, 36 + dataLen);
        wav[8] = 'W'; wav[9] = 'A'; wav[10] = 'V'; wav[11] = 'E';
        wav[12] = 'f'; wav[13] = 'm'; wav[14] = 't'; wav[15] = ' ';
        putLE32(wav, 16, 16);
        putLE16(wav, 20, 1);
        putLE16(wav, 22, 1);
        putLE32(wav, 24, sampleRate);
        putLE32(wav, 28, sampleRate * 2);
        putLE16(wav, 32, 2);
        putLE16(wav, 34, 16);
        wav[36] = 'd'; wav[37] = 'a'; wav[38] = 't'; wav[39] = 'a';
        putLE32(wav, 40, dataLen);
        System.arraycopy(pcm, 0, wav, 44, dataLen);
        return wav;
    }

    private static void putLE16(byte[] b, int off, int value) {
        b[off] = (byte) (value & 0xff);
        b[off + 1] = (byte) ((value >> 8) & 0xff);
    }

    private static void putLE32(byte[] b, int off, int value) {
        b[off] = (byte) (value & 0xff);
        b[off + 1] = (byte) ((value >> 8) & 0xff);
        b[off + 2] = (byte) ((value >> 16) & 0xff);
        b[off + 3] = (byte) ((value >> 24) & 0xff);
    }

    private class NativeBridge {
        @JavascriptInterface
        public void saveToken(String token, String name) {
            String safe = token == null ? "" : token;
            prefs.edit()
                    .putString("token", safe)
                    .putString("name", name == null ? "" : name)
                    .apply();
        }

        @JavascriptInterface
        public void clearToken() {
            prefs.edit().remove("token").remove("name").apply();
        }

        @JavascriptInterface
        public String getToken() {
            return prefs.getString("token", "");
        }

        @JavascriptInterface
        public boolean startRecording() {
            return startNativeRecording();
        }

        @JavascriptInterface
        public String stopRecording() {
            return stopNativeRecording();
        }

        @JavascriptInterface
        public void cancelRecording() {
            cancelNativeRecording();
        }
    }

    private class XarmanWebViewClient extends WebViewClient {
        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            String host = Uri.parse(error.getUrl()).getHost();
            if (isPrivateHost(host)) {
                handler.proceed();
            } else {
                handler.cancel();
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            super.onReceivedError(view, request, error);
            if (request != null && request.isForMainFrame()) {
                runOnUiThread(() -> {
                    if (destroyed) return;
                    if (webView != null) webView.setVisibility(View.GONE);
                    progress.setVisibility(View.GONE);
                    statusView.setVisibility(View.VISIBLE);
                    statusText.setText(
                            "No pude conectar con XARMAN.\n\n" +
                                    "Revisa que el PC esté encendido, con XARMAN abierto y en la misma Wi-Fi.\n\n" +
                                    "Toca Reintentar para buscar el PC otra vez.");
                    retryButton.setVisibility(View.VISIBLE);
                });
            }
        }
    }

    private class XarmanChromeClient extends WebChromeClient {
        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> {
                boolean wantsAudio = false;
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                        wantsAudio = true;
                    }
                }
                if (!wantsAudio) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    try {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } catch (Exception ignored) {
                        /* peticion vencida */
                    }
                } else {
                    if (pendingPermissionRequest != null) {
                        try {
                            pendingPermissionRequest.deny();
                        } catch (Exception ignored) {
                            /* ignorar */
                        }
                    }
                    pendingPermissionRequest = request;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO_WEB);
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == REQ_AUDIO_NATIVE) {
            Toast.makeText(
                    MainActivity.this,
                    granted
                            ? "Micrófono permitido. Toca Hablar de nuevo."
                            : "Activa el micrófono para XARMAN en Ajustes → Aplicaciones → XARMAN → Permisos → Micrófono.",
                    Toast.LENGTH_LONG
            ).show();
            return;
        }
        if (requestCode == REQ_AUDIO_WEB && pendingPermissionRequest != null) {
            PermissionRequest request = pendingPermissionRequest;
            pendingPermissionRequest = null;
            try {
                if (granted) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    request.deny();
                    Toast.makeText(
                            MainActivity.this,
                            "Activa el micrófono para XARMAN en Ajustes → Aplicaciones → XARMAN → Permisos → Micrófono.",
                            Toast.LENGTH_LONG
                    ).show();
                }
            } catch (Exception ignored) {
                /* peticion vencida */
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.getVisibility() == View.VISIBLE && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        cancelNativeRecording();
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("XarmanNative");
                webView.destroy();
            } catch (Exception ignored) {
                /* ignorar */
            }
            webView = null;
        }
        super.onDestroy();
    }
}
