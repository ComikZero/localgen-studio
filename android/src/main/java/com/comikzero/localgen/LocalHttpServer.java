package com.comikzero.localgen;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Build;
import android.os.Environment;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class LocalHttpServer {
    private final Context context;
    private final File modelsDir;
    private final File outputsDir;
    private final int sdPort = 8368;
    private ServerSocket serverSocket;
    private ExecutorService pool;
    private volatile boolean alive = false;

    private final Object procLock = new Object();
    private Process sdProcess = null;
    private String activeModelPath = "";
    private String lastError = "";
    private final LinkedList<String> logLines = new LinkedList<>();

    // Starter model download state
    private final Object dlLock = new Object();
    private volatile boolean dlActive = false;
    private volatile boolean dlCancel = false;
    private String dlFilename = "";
    private long dlDownloaded = 0;
    private long dlTotal = 0;
    private String dlError = "";
    private String dlDonePath = "";

    public LocalHttpServer(Context context) {
        this.context = context.getApplicationContext();
        File extModels = this.context.getExternalFilesDir("models");
        this.modelsDir = (extModels != null) ? extModels : new File(this.context.getFilesDir(), "models");
        File extOutputs = this.context.getExternalFilesDir("outputs");
        this.outputsDir = (extOutputs != null) ? extOutputs : new File(this.context.getFilesDir(), "outputs");
        this.modelsDir.mkdirs();
        this.outputsDir.mkdirs();
    }

    public File getModelsDir() { return modelsDir; }

    public int start() throws IOException {
        try {
            serverSocket = new ServerSocket(7860, 32, InetAddress.getByName("127.0.0.1"));
        } catch (IOException e) {
            serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
        }
        int boundPort = serverSocket.getLocalPort();
        alive = true;
        pool = Executors.newCachedThreadPool();
        pool.execute(() -> {
            while (alive) {
                try {
                    Socket s = serverSocket.accept();
                    pool.execute(() -> handleClient(s));
                } catch (IOException ignored) {
                    if (!alive) break;
                }
            }
        });
        return boundPort;
    }

    public void stop() {
        alive = false;
        dlCancel = true;
        stopEngine();
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) {}
        if (pool != null) pool.shutdownNow();
    }

    private void appendLog(String line) {
        synchronized (logLines) {
            logLines.add(line);
            while (logLines.size() > 250) logLines.removeFirst();
        }
    }

    private String getLogs() {
        synchronized (logLines) {
            if (logLines.isEmpty()) return "Ready.";
            StringBuilder sb = new StringBuilder();
            for (String l : logLines) sb.append(l).append("\n");
            return sb.toString();
        }
    }

    public void stopEngine() {
        synchronized (procLock) {
            if (sdProcess != null) {
                sdProcess.destroy();
                try { sdProcess.destroyForcibly(); } catch (Throwable ignored) {}
                sdProcess = null;
            }
        }
    }

    private boolean isEngineRunning() {
        synchronized (procLock) {
            if (sdProcess == null) return false;
            try {
                sdProcess.exitValue();
                sdProcess = null;
                return false;
            } catch (IllegalThreadStateException e) {
                return true;
            }
        }
    }

    private boolean isSdReady() {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress("127.0.0.1", sdPort), 250);
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private void startEngine(JSONObject cfg, boolean forceCpu) throws Exception {
        synchronized (procLock) {
            stopEngine();
            lastError = "";
            if (!forceCpu) {
                synchronized (logLines) { logLines.clear(); }
            }

            String nativeDir = context.getApplicationInfo().nativeLibraryDir;
            File bin = new File(nativeDir, "libsd_server.so");
            if (!bin.exists()) {
                lastError = "Native binary libsd_server.so not found in " + nativeDir;
                throw new IOException(lastError);
            }

            String modelPath = cfg.optString("modelPath", "").trim();
            if (!modelPath.isEmpty() && !new File(modelPath).exists()) {
                lastError = "Model file not found: " + modelPath;
                throw new IOException(lastError);
            }

            List<String> cmd = new ArrayList<>();
            cmd.add(bin.getAbsolutePath());
            cmd.add("--listen-ip"); cmd.add("127.0.0.1");
            cmd.add("--listen-port"); cmd.add(String.valueOf(sdPort));
            cmd.add("--model-dir"); cmd.add(modelsDir.getAbsolutePath());

            addArg(cmd, "-m", modelPath);
            addArg(cmd, "--diffusion-model", cfg.optString("diffusionModel", ""));
            addArg(cmd, "--vae", cfg.optString("vaePath", ""));
            addArg(cmd, "--clip_l", cfg.optString("clipLPath", ""));
            addArg(cmd, "--t5xxl", cfg.optString("t5Path", ""));
            addArg(cmd, "--lora-model-dir", cfg.optString("loraDir", ""));

            String backend = forceCpu ? "cpu" : cfg.optString("backend", "vulkan");
            if ("cpu".equals(backend)) {
                cmd.add("--backend"); cmd.add("cpu");
            }
            addArg(cmd, "--params-backend", cfg.optString("paramsBackend", ""));
            String seg = cfg.optString("segmentedCompute", "auto");
            if (!seg.isEmpty() && !"auto".equals(seg)) {
                cmd.add("--segmented-compute"); cmd.add(seg);
            }
            int maxVram = cfg.optInt("maxVram", 0);
            if (maxVram > 0) { cmd.add("--max-vram"); cmd.add(String.valueOf(maxVram)); }
            int maxRam = cfg.optInt("maxRam", 0);
            if (maxRam > 0) { cmd.add("--max-ram"); cmd.add(String.valueOf(maxRam)); }
            int threads = cfg.optInt("threads", 0);
            if (threads > 0) { cmd.add("-t"); cmd.add(String.valueOf(threads)); }

            if (cfg.optBoolean("offloadToCpu", true)) cmd.add("--offload-to-cpu");
            if (cfg.optBoolean("vaeTiling", true)) cmd.add("--vae-tiling");
            if (cfg.optBoolean("clipOnCpu", false)) cmd.add("--clip-on-cpu");
            if (cfg.optBoolean("vaeOnCpu", false)) cmd.add("--vae-on-cpu");
            if (cfg.optBoolean("mmap", true)) cmd.add("--mmap");

            appendLog("[LocalGen] Launching (" + backend + "): " + String.join(" ", cmd));
            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.redirectErrorStream(true);
            Map<String, String> env = pb.environment();
            String oldLd = env.get("LD_LIBRARY_PATH");
            env.put("LD_LIBRARY_PATH", (oldLd == null || oldLd.isEmpty()) ? nativeDir : (nativeDir + ":" + oldLd));
            pb.directory(context.getFilesDir());

            final long startedAt = System.currentTimeMillis();
            sdProcess = pb.start();
            activeModelPath = modelPath;
            final Process proc = sdProcess;
            final boolean canFallbackCpu = !forceCpu && !"cpu".equals(backend);

            pool.execute(() -> {
                String lastLine = "";
                try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream()))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        appendLog(line);
                        if (!line.trim().isEmpty()) lastLine = line.trim();
                    }
                } catch (IOException ignored) {}
                try {
                    int code = proc.waitFor();
                    appendLog("[LocalGen] sd-server exited (code " + code + ")");
                    long livedMs = System.currentTimeMillis() - startedAt;
                    if (code != 0 && canFallbackCpu && livedMs < 6000 && alive) {
                        appendLog("[LocalGen] Vulkan failed on this device — automatically falling back to CPU...");
                        try {
                            startEngine(cfg, true);
                            return;
                        } catch (Exception ex) {
                            lastError = "CPU fallback failed: " + ex.getMessage();
                        }
                    } else if (code != 0) {
                        lastError = lastLine.isEmpty() ? ("Backend exited with code " + code) : lastLine;
                    }
                } catch (InterruptedException ignored) {}
            });
        }
    }

    private void startStarterDownload(String urlStr, String filename) {
        synchronized (dlLock) {
            if (dlActive) return;
            dlActive = true;
            dlCancel = false;
            dlFilename = new File(filename).getName();
            dlDownloaded = 0;
            dlTotal = 0;
            dlError = "";
            dlDonePath = "";
        }
        pool.execute(() -> {
            File partFile = new File(modelsDir, dlFilename + ".part");
            File finalFile = new File(modelsDir, dlFilename);
            HttpURLConnection conn = null;
            try {
                String curUrl = urlStr;
                for (int hops = 0; hops < 6; hops++) {
                    conn = (HttpURLConnection) new URL(curUrl).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(60000);
                    conn.setRequestProperty("User-Agent", "LocalGenStudio/1.2");
                    int code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null) throw new IOException("Redirect missing Location");
                        curUrl = loc.startsWith("http") ? loc : new URL(new URL(curUrl), loc).toString();
                        continue;
                    }
                    if (code != 200) throw new IOException("HTTP " + code + " downloading model");
                    break;
                }
                long len = conn.getContentLengthLong();
                synchronized (dlLock) { dlTotal = len > 0 ? len : 0; }
                try (InputStream is = new BufferedInputStream(conn.getInputStream());
                     OutputStream os = new FileOutputStream(partFile)) {
                    byte[] buf = new byte[131072];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        if (dlCancel) {
                            os.close();
                            partFile.delete();
                            synchronized (dlLock) { dlActive = false; dlError = "Download cancelled"; }
                            return;
                        }
                        os.write(buf, 0, n);
                        synchronized (dlLock) { dlDownloaded += n; }
                    }
                }
                if (finalFile.exists()) finalFile.delete();
                if (!partFile.renameTo(finalFile)) throw new IOException("Could not save model file");
                synchronized (dlLock) {
                    dlDonePath = finalFile.getAbsolutePath();
                    dlActive = false;
                }
            } catch (Exception e) {
                partFile.delete();
                synchronized (dlLock) {
                    dlError = e.getMessage() != null ? e.getMessage() : "Download failed";
                    dlActive = false;
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private JSONArray buildStarterModelsJson() throws Exception {
        JSONArray arr = new JSONArray();
        arr.put(starterItem("counterfeit-v25", "Anime Fast (Counterfeit V2.5)", "Recommended for Phones", "2.0 GB", "sd15",
            "Fast SD 1.5 anime model. Runs smoothly on 4–8 GB Android phones & any PC.",
            "Counterfeit-V2.5_fp16.safetensors",
            "https://huggingface.co/gsdf/Counterfeit-V2.5/resolve/main/Counterfeit-V2.5_fp16.safetensors"));
        arr.put(starterItem("ssd-1b", "Compact SDXL (SSD-1B)", "8 GB+ Phones & PC", "4.2 GB", "sdxl",
            "Lighter, faster SDXL model with sharper detail than SD 1.5.",
            "SSD-1B.safetensors",
            "https://huggingface.co/segmind/SSD-1B/resolve/main/SSD-1B.safetensors"));
        arr.put(starterItem("illustrious-xl", "Illustrious XL v0.1", "NovelAI-Style Anime HQ", "6.5 GB", "sdxl",
            "High-detail Danbooru-tag anime SDXL model. Best on 12 GB+ phones & Windows PCs.",
            "Illustrious-XL-v0.1.safetensors",
            "https://huggingface.co/OnomaAIResearch/Illustrious-xl-early-release-v0/resolve/main/Illustrious-XL-v0.1.safetensors"));
        arr.put(starterItem("animagine-xl-4", "Animagine XL 4.0", "Anime HQ SDXL", "6.5 GB", "sdxl",
            "Crisp modern anime SDXL checkpoint. Best on 12 GB+ phones & Windows PCs.",
            "animagine-xl-4.0.safetensors",
            "https://huggingface.co/cagliostrolab/animagine-xl-4.0/resolve/main/animagine-xl-4.0.safetensors"));
        return arr;
    }

    private static JSONObject starterItem(String id, String name, String badge, String size, String family, String desc, String filename, String url) throws Exception {
        JSONObject o = new JSONObject();
        o.put("id", id); o.put("name", name); o.put("badge", badge); o.put("size", size);
        o.put("family", family); o.put("desc", desc); o.put("filename", filename); o.put("url", url);
        return o;
    }

    private static void addArg(List<String> cmd, String flag, String val) {
        if (val != null && !val.trim().isEmpty()) {
            cmd.add(flag);
            cmd.add(val.trim());
        }
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(30 * 60 * 1000);
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            String reqLine = readLine(in);
            if (reqLine == null || reqLine.isEmpty()) return;
            String[] parts = reqLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String fullPath = parts[1];
            String path = fullPath;
            String query = "";
            int qIdx = fullPath.indexOf('?');
            if (qIdx >= 0) {
                path = fullPath.substring(0, qIdx);
                query = fullPath.substring(qIdx);
            }

            Map<String, String> headers = new HashMap<>();
            String hLine;
            int contentLength = 0;
            while ((hLine = readLine(in)) != null && !hLine.isEmpty()) {
                int colon = hLine.indexOf(':');
                if (colon > 0) {
                    String k = hLine.substring(0, colon).trim().toLowerCase(Locale.US);
                    String v = hLine.substring(colon + 1).trim();
                    headers.put(k, v);
                    if ("content-length".equals(k)) {
                        try { contentLength = Integer.parseInt(v); } catch (NumberFormatException ignored) {}
                    }
                }
            }

            byte[] body = new byte[0];
            if (contentLength > 0 && contentLength <= 64 * 1024 * 1024) {
                body = new byte[contentLength];
                int read = 0;
                while (read < contentLength) {
                    int n = in.read(body, read, contentLength - read);
                    if (n < 0) break;
                    read += n;
                }
            }

            if (path.startsWith("/api/sd/")) {
                proxyToSd(method, path.substring("/api/sd".length()) + query, headers, body, out);
                return;
            }
            if ("/api/hardware".equals(path)) {
                sendJson(out, 200, buildHardwareJson().toString());
                return;
            }
            if ("/api/models".equals(path)) {
                sendJson(out, 200, buildModelsJson().toString());
                return;
            }
            if ("/api/starter-models".equals(path)) {
                JSONObject j = new JSONObject();
                j.put("models", buildStarterModelsJson());
                sendJson(out, 200, j.toString());
                return;
            }
            if ("/api/models/download".equals(path) && "POST".equals(method)) {
                JSONObject req = new JSONObject(new String(body, StandardCharsets.UTF_8));
                String u = req.optString("url", "");
                String fn = req.optString("filename", "");
                if (u.isEmpty() || fn.isEmpty()) {
                    sendJson(out, 400, "{\"error\":\"Missing url or filename\"}");
                    return;
                }
                startStarterDownload(u, fn);
                sendJson(out, 200, "{\"ok\":true}");
                return;
            }
            if ("/api/models/download/status".equals(path)) {
                JSONObject j = new JSONObject();
                synchronized (dlLock) {
                    j.put("active", dlActive);
                    j.put("filename", dlFilename);
                    j.put("downloadedBytes", dlDownloaded);
                    j.put("totalBytes", dlTotal);
                    int pct = (dlTotal > 0) ? (int) Math.min(100, (dlDownloaded * 100L) / dlTotal) : 0;
                    j.put("percent", pct);
                    j.put("error", dlError);
                    j.put("donePath", dlDonePath);
                }
                sendJson(out, 200, j.toString());
                return;
            }
            if ("/api/models/download/cancel".equals(path)) {
                dlCancel = true;
                sendJson(out, 200, "{\"ok\":true}");
                return;
            }
            if ("/api/engine/status".equals(path)) {
                JSONObject j = new JSONObject();
                boolean running = isEngineRunning();
                j.put("running", running);
                j.put("ready", running && isSdReady());
                j.put("modelPath", activeModelPath);
                j.put("lastError", lastError);
                j.put("logs", getLogs());
                sendJson(out, 200, j.toString());
                return;
            }
            if ("/api/engine/start".equals(path) && "POST".equals(method)) {
                try {
                    JSONObject cfg = new JSONObject(new String(body, StandardCharsets.UTF_8));
                    startEngine(cfg, false);
                    sendJson(out, 200, "{\"ok\":true}");
                } catch (Exception e) {
                    JSONObject err = new JSONObject();
                    err.put("error", e.getMessage() != null ? e.getMessage() : "Failed to start backend");
                    sendJson(out, 500, err.toString());
                }
                return;
            }
            if ("/api/engine/stop".equals(path)) {
                stopEngine();
                sendJson(out, 200, "{\"ok\":true}");
                return;
            }
            if ("/api/outputs".equals(path)) {
                sendJson(out, 200, buildOutputsJson().toString());
                return;
            }
            if ("/api/outputs/save".equals(path) && "POST".equals(method)) {
                try {
                    JSONObject req = new JSONObject(new String(body, StandardCharsets.UTF_8));
                    String raw = req.optString("image", "");
                    int comma = raw.indexOf(',');
                    if (comma >= 0) raw = raw.substring(comma + 1);
                    byte[] png = Base64.decode(raw, Base64.DEFAULT);
                    String mode = req.optString("mode", "gen").replaceAll("[^a-zA-Z0-9_-]", "");
                    String name = "localgen_" + mode + "_" + System.currentTimeMillis() + ".png";
                    try (FileOutputStream fos = new FileOutputStream(new File(outputsDir, name))) {
                        fos.write(png);
                    }
                    JSONObject res = new JSONObject();
                    res.put("ok", true);
                    res.put("name", name);
                    sendJson(out, 200, res.toString());
                } catch (Exception e) {
                    JSONObject err = new JSONObject();
                    err.put("error", e.getMessage());
                    sendJson(out, 400, err.toString());
                }
                return;
            }
            if (path.startsWith("/api/outputs/file/")) {
                String name = new File(URLDecoder.decode(path.substring("/api/outputs/file/".length()), "UTF-8")).getName();
                File f = new File(outputsDir, name);
                if (!f.exists()) { sendText(out, 404, "Not found"); return; }
                byte[] bytes = readAll(new FileInputStream(f));
                sendResponse(out, 200, "image/png", bytes);
                return;
            }

            if ("/favicon.ico".equals(path)) {
                sendResponse(out, 204, "image/x-icon", new byte[0]);
                return;
            }

            String assetPath = "/".equals(path) ? "www/index.html" : "www" + path;
            try (InputStream ais = context.getAssets().open(assetPath)) {
                byte[] data = readAll(ais);
                sendResponse(out, 200, guessMime(assetPath), data);
            } catch (IOException e) {
                sendText(out, 404, "Not found: " + assetPath);
            }
        } catch (Throwable ignored) {}
    }

    private void proxyToSd(String method, String targetPath, Map<String, String> headers, byte[] body, OutputStream out) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://127.0.0.1:" + sdPort + (targetPath.isEmpty() ? "/" : targetPath));
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30 * 60 * 1000);
            String ct = headers.get("content-type");
            if (ct != null) conn.setRequestProperty("Content-Type", ct);
            if ("POST".equals(method) || "PUT".equals(method)) {
                conn.setDoOutput(true);
                try (OutputStream os = conn.getOutputStream()) { os.write(body); }
            }
            int code = conn.getResponseCode();
            InputStream is = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
            byte[] respBytes = (is != null) ? readAll(is) : new byte[0];
            String respCt = conn.getContentType();
            if (respCt == null) respCt = "application/json";
            sendResponse(out, code, respCt, respBytes);
        } catch (IOException e) {
            sendJson(out, 502, "{\"error\":\"Model is still loading. Try again in a moment.\"}");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSONObject buildHardwareJson() throws Exception {
        ActivityManager am = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        long totalMB = 6144, freeMB = 2048;
        if (am != null) {
            am.getMemoryInfo(mi);
            totalMB = mi.totalMem / (1024L * 1024L);
            freeMB = mi.availMem / (1024L * 1024L);
        }
        String tier;
        if (totalMB <= 6400) tier = "android-lite";
        else if (totalMB <= 10500) tier = "android-balanced";
        else tier = "android-high";

        JSONObject j = new JSONObject();
        j.put("platform", "Android " + Build.VERSION.RELEASE + " (" + Build.MODEL + ")");
        j.put("isAndroid", true);
        j.put("arch", Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "arm64-v8a");
        j.put("totalRamMB", totalMB);
        j.put("freeRamMB", freeMB);
        j.put("gpuName", "Vulkan + CPU");
        j.put("vramMB", 0);
        j.put("recommendedTier", tier);
        j.put("modelsDir", modelsDir.getAbsolutePath());
        return j;
    }

    private JSONObject buildModelsJson() throws Exception {
        JSONArray arr = new JSONArray();
        List<File> dirs = new ArrayList<>();
        dirs.add(modelsDir);
        File pubDocs = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "LocalGen/models");
        if (pubDocs.exists() && pubDocs.isDirectory()) dirs.add(pubDocs);
        for (File dir : dirs) scanModels(dir, arr);
        JSONObject j = new JSONObject();
        j.put("models", arr);
        j.put("modelsDir", modelsDir.getAbsolutePath());
        return j;
    }

    private static void scanModels(File dir, JSONArray out) throws Exception {
        File[] files = dir.listFiles();
        if (files == null) return;
        Arrays.sort(files);
        for (File f : files) {
            if (f.isDirectory()) { scanModels(f, out); continue; }
            String low = f.getName().toLowerCase(Locale.US);
            if (low.endsWith(".safetensors") || low.endsWith(".ckpt") || low.endsWith(".gguf") || low.endsWith(".bin")) {
                JSONObject o = new JSONObject();
                o.put("name", f.getName());
                o.put("path", f.getAbsolutePath());
                o.put("sizeMB", f.length() / (1024.0 * 1024.0));
                out.put(o);
            }
        }
    }

    private JSONObject buildOutputsJson() throws Exception {
        JSONArray arr = new JSONArray();
        File[] files = outputsDir.listFiles();
        if (files != null) {
            List<File> list = new ArrayList<>();
            for (File f : files) {
                if (f.isFile() && f.getName().toLowerCase(Locale.US).endsWith(".png")) list.add(f);
            }
            Collections.sort(list, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            for (File f : list) {
                JSONObject o = new JSONObject();
                o.put("name", f.getName());
                o.put("time", f.lastModified() / 1000L);
                arr.put(o);
            }
        }
        JSONObject j = new JSONObject();
        j.put("files", arr);
        return j;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        int prev = -1, cur;
        while ((cur = in.read()) != -1) {
            if (cur == '\n') {
                byte[] b = baos.toByteArray();
                int len = (b.length > 0 && b[b.length - 1] == '\r') ? b.length - 1 : b.length;
                return new String(b, 0, len, StandardCharsets.UTF_8);
            }
            baos.write(cur);
            prev = cur;
        }
        if (baos.size() == 0 && prev == -1) return null;
        return baos.toString("UTF-8");
    }

    private static byte[] readAll(InputStream is) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) != -1) baos.write(buf, 0, n);
        return baos.toByteArray();
    }

    private static String guessMime(String path) {
        if (path.endsWith(".html")) return "text/html; charset=utf-8";
        if (path.endsWith(".css")) return "text/css; charset=utf-8";
        if (path.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    private static void sendJson(OutputStream out, int code, String json) throws IOException {
        sendResponse(out, code, "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8));
    }

    private static void sendText(OutputStream out, int code, String text) throws IOException {
        sendResponse(out, code, "text/plain; charset=utf-8", text.getBytes(StandardCharsets.UTF_8));
    }

    private static void sendResponse(OutputStream out, int code, String mime, byte[] body) throws IOException {
        String hdr = "HTTP/1.1 " + code + " OK\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }
}
