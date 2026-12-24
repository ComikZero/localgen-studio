package main

import (
	"embed"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed ui/*
var uiFS embed.FS

type HardwareInfo struct {
	Platform        string `json:"platform"`
	Arch            string `json:"arch"`
	TotalRamMB      int64  `json:"totalRamMB"`
	FreeRamMB       int64  `json:"freeRamMB"`
	GpuName         string `json:"gpuName"`
	VramMB          int64  `json:"vramMB"`
	RecommendedTier string `json:"recommendedTier"`
	ModelsDir       string `json:"modelsDir"`
}

type ModelFile struct {
	Name   string  `json:"name"`
	Path   string  `json:"path"`
	SizeMB float64 `json:"sizeMB"`
}

type EngineConfig struct {
	Tier             string `json:"tier"`
	ModelPath        string `json:"modelPath"`
	DiffusionModel   string `json:"diffusionModel"`
	VaePath          string `json:"vaePath"`
	ClipLPath        string `json:"clipLPath"`
	T5Path           string `json:"t5Path"`
	LoraDir          string `json:"loraDir"`
	Backend          string `json:"backend"`
	ParamsBackend    string `json:"paramsBackend"`
	SegmentedCompute string `json:"segmentedCompute"`
	MaxVram          int    `json:"maxVram"`
	MaxRam           int    `json:"maxRam"`
	Threads          int    `json:"threads"`
	OffloadToCpu     bool   `json:"offloadToCpu"`
	VaeTiling        bool   `json:"vaeTiling"`
	ClipOnCpu        bool   `json:"clipOnCpu"`
	VaeOnCpu         bool   `json:"vaeOnCpu"`
	Mmap             bool   `json:"mmap"`
}

type LogBuffer struct {
	mu    sync.Mutex
	lines []string
}

func (lb *LogBuffer) Write(p []byte) (int, error) {
	lb.mu.Lock()
	defer lb.mu.Unlock()
	for _, line := range strings.Split(string(p), "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		lb.lines = append(lb.lines, line)
		if len(lb.lines) > 250 {
			lb.lines = lb.lines[len(lb.lines)-250:]
		}
	}
	return len(p), nil
}

func (lb *LogBuffer) String() string {
	lb.mu.Lock()
	defer lb.mu.Unlock()
	if len(lb.lines) == 0 {
		return "Engine not started yet."
	}
	return strings.Join(lb.lines, "\n")
}

func (lb *LogBuffer) Clear() {
	lb.mu.Lock()
	defer lb.mu.Unlock()
	lb.lines = nil
}

type App struct {
	baseDir    string
	modelsDir  string
	outputsDir string
	sdPort     int
	mu         sync.Mutex
	cmd        *exec.Cmd
	running    bool
	logs       LogBuffer
}

func detectHardware(modelsDir string) HardwareInfo {
	hw := HardwareInfo{
		Platform:  "Windows 11",
		Arch:      runtime.GOARCH,
		ModelsDir: modelsDir,
	}
	if runtime.GOOS != "windows" {
		hw.Platform = strings.ToUpper(runtime.GOOS[:1]) + runtime.GOOS[1:]
	}
	if runtime.GOOS == "windows" {
		ps := "$os=Get-CimInstance Win32_OperatingSystem; $gpu=Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1; " +
			"Write-Output ($os.TotalVisibleMemorySize.ToString() + '|' + $os.FreePhysicalMemory.ToString() + '|' + $gpu.Name + '|' + $gpu.AdapterRAM)"
		out, err := exec.Command("powershell", "-NoProfile", "-Command", ps).Output()
		if err == nil {
			parts := strings.Split(strings.TrimSpace(string(out)), "|")
			if len(parts) >= 2 {
				if v, e := strconv.ParseInt(strings.TrimSpace(parts[0]), 10, 64); e == nil {
					hw.TotalRamMB = v / 1024
				}
				if v, e := strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64); e == nil {
					hw.FreeRamMB = v / 1024
				}
			}
			if len(parts) >= 3 {
				hw.GpuName = strings.TrimSpace(parts[2])
			}
			if len(parts) >= 4 {
				if v, e := strconv.ParseInt(strings.TrimSpace(parts[3]), 10, 64); e == nil && v > 0 {
					hw.VramMB = v / (1024 * 1024)
				}
			}
		}
	} else {
		if data, err := os.ReadFile("/proc/meminfo"); err == nil {
			for _, line := range strings.Split(string(data), "\n") {
				fields := strings.Fields(line)
				if len(fields) < 2 {
					continue
				}
				kb, _ := strconv.ParseInt(fields[1], 10, 64)
				if fields[0] == "MemTotal:" {
					hw.TotalRamMB = kb / 1024
				} else if fields[0] == "MemAvailable:" {
					hw.FreeRamMB = kb / 1024
				}
			}
		}
	}
	if hw.TotalRamMB == 0 {
		hw.TotalRamMB = 16384
		hw.FreeRamMB = 8192
	}
	if hw.VramMB >= 12000 {
		hw.RecommendedTier = "win-vram"
	} else {
		hw.RecommendedTier = "win-combined"
	}
	return hw
}

func (a *App) resolveSdServerBinary(backend string) (string, error) {
	exeName := "sd-server"
	if runtime.GOOS == "windows" {
		exeName = "sd-server.exe"
	}
	candidates := []string{}
	switch backend {
	case "cpu":
		candidates = append(candidates,
			filepath.Join(a.baseDir, "backends", "cpu", exeName),
			filepath.Join(a.baseDir, "backends", "vulkan", exeName),
		)
	case "cuda":
		candidates = append(candidates,
			filepath.Join(a.baseDir, "backends", "cuda", exeName),
			filepath.Join(a.baseDir, "backends", "vulkan", exeName),
		)
	default:
		candidates = append(candidates,
			filepath.Join(a.baseDir, "backends", "vulkan", exeName),
			filepath.Join(a.baseDir, "backends", "cpu", exeName),
		)
	}
	candidates = append(candidates, filepath.Join(a.baseDir, exeName))
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c, nil
		}
	}
	if p, err := exec.LookPath(exeName); err == nil {
		return p, nil
	}
	return "", fmt.Errorf("sd-server binary not found in backends/%s/ or PATH", backend)
}

func (a *App) stopEngineLocked() {
	if a.cmd != nil && a.cmd.Process != nil {
		_ = a.cmd.Process.Kill()
		_, _ = a.cmd.Process.Wait()
	}
	a.cmd = nil
	a.running = false
}

func (a *App) startEngine(cfg EngineConfig) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.stopEngineLocked()
	a.logs.Clear()
	binPath, err := a.resolveSdServerBinary(cfg.Backend)
	if err != nil {
		return err
	}
	args := []string{
		"--listen-ip", "127.0.0.1",
		"--listen-port", strconv.Itoa(a.sdPort),
		"--model-dir", a.modelsDir,
	}
	if cfg.ModelPath != "" { args = append(args, "-m", cfg.ModelPath) }
	if cfg.DiffusionModel != "" { args = append(args, "--diffusion-model", cfg.DiffusionModel) }
	if cfg.VaePath != "" { args = append(args, "--vae", cfg.VaePath) }
	if cfg.ClipLPath != "" { args = append(args, "--clip_l", cfg.ClipLPath) }
	if cfg.T5Path != "" { args = append(args, "--t5xxl", cfg.T5Path) }
	if cfg.LoraDir != "" { args = append(args, "--lora-model-dir", cfg.LoraDir) }
	if cfg.Backend == "cpu" { args = append(args, "--backend", "cpu") }
	if cfg.ParamsBackend != "" { args = append(args, "--params-backend", cfg.ParamsBackend) }
	if cfg.SegmentedCompute != "" && cfg.SegmentedCompute != "auto" { args = append(args, "--segmented-compute", cfg.SegmentedCompute) }
	if cfg.MaxVram > 0 { args = append(args, "--max-vram", strconv.Itoa(cfg.MaxVram)) }
	if cfg.MaxRam > 0 { args = append(args, "--max-ram", strconv.Itoa(cfg.MaxRam)) }
	if cfg.Threads > 0 { args = append(args, "-t", strconv.Itoa(cfg.Threads)) }
	if cfg.OffloadToCpu { args = append(args, "--offload-to-cpu") }
	if cfg.VaeTiling { args = append(args, "--vae-tiling") }
	if cfg.ClipOnCpu { args = append(args, "--clip-on-cpu") }
	if cfg.VaeOnCpu { args = append(args, "--vae-on-cpu") }
	if cfg.Mmap { args = append(args, "--mmap") }
	fmt.Fprintf(&a.logs, "[LocalGen] Launching: %s %s\n", binPath, strings.Join(args, " "))
	cmd := exec.Command(binPath, args...)
	cmd.Dir = filepath.Dir(binPath)
	cmd.Stdout = &a.logs
	cmd.Stderr = &a.logs
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start sd-server: %w", err)
	}
	a.cmd = cmd
	a.running = true
	go func(c *exec.Cmd) {
		err := c.Wait()
		a.mu.Lock()
		if a.cmd == c {
			a.running = false
			a.cmd = nil
			fmt.Fprintf(&a.logs, "[LocalGen] sd-server exited (%v)\n", err)
		}
		a.mu.Unlock()
	}(cmd)
	return nil
}

func (a *App) isSdReady() bool {
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", a.sdPort), 250*time.Millisecond)
	if err != nil { return false }
	_ = conn.Close()
	return true
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func openDesktopWindow(targetURL string) {
	if runtime.GOOS != "windows" { return }
	edgePaths := []string{
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "Microsoft", "Edge", "Application", "msedge.exe"),
	}
	for _, p := range edgePaths {
		if _, err := os.Stat(p); err == nil {
			_ = exec.Command(p, "--app="+targetURL, "--window-size=1280,860").Start()
			return
		}
	}
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", targetURL).Start()
}

func main() {
	portFlag := flag.Int("port", 7860, "HTTP port for UI")
	headlessFlag := flag.Bool("headless", false, "Do not open desktop browser window")
	flag.Parse()

	exePath, err := os.Executable()
	if err != nil { exePath = "." }
	baseDir := filepath.Dir(exePath)
	if _, err := os.Stat(filepath.Join(baseDir, "backends")); err != nil {
		if wd, e := os.Getwd(); e == nil { baseDir = wd }
	}

	modelsDir := filepath.Join(baseDir, "models")
	outputsDir := filepath.Join(baseDir, "outputs")
	_ = os.MkdirAll(modelsDir, 0o755)
	_ = os.MkdirAll(outputsDir, 0o755)

	app := &App{baseDir: baseDir, modelsDir: modelsDir, outputsDir: outputsDir, sdPort: 8368}
	mux := http.NewServeMux()

	subUI, err := fs.Sub(uiFS, "ui")
	if err != nil { log.Fatal(err) }
	mux.Handle("/", http.FileServer(http.FS(subUI)))

	mux.HandleFunc("/api/hardware", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, detectHardware(app.modelsDir))
	})

	mux.HandleFunc("/api/models", func(w http.ResponseWriter, r *http.Request) {
		models := []ModelFile{}
		_ = filepath.WalkDir(app.modelsDir, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() { return nil }
			ext := strings.ToLower(filepath.Ext(d.Name()))
			if ext == ".safetensors" || ext == ".ckpt" || ext == ".gguf" || ext == ".bin" {
				info, _ := d.Info()
				var sz float64
				if info != nil { sz = float64(info.Size()) / (1024 * 1024) }
				rel, _ := filepath.Rel(app.modelsDir, path)
				models = append(models, ModelFile{Name: rel, Path: path, SizeMB: sz})
			}
			return nil
		})
		sort.Slice(models, func(i, j int) bool { return models[i].Name < models[j].Name })
		writeJSON(w, http.StatusOK, map[string]any{"models": models, "modelsDir": app.modelsDir})
	})

	mux.HandleFunc("/api/models/open-folder", func(w http.ResponseWriter, r *http.Request) {
		if runtime.GOOS == "windows" { _ = exec.Command("explorer", app.modelsDir).Start() }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": app.modelsDir})
	})

	mux.HandleFunc("/api/engine/status", func(w http.ResponseWriter, r *http.Request) {
		app.mu.Lock()
		running := app.running
		app.mu.Unlock()
		ready := running && app.isSdReady()
		writeJSON(w, http.StatusOK, map[string]any{"running": running, "ready": ready, "logs": app.logs.String()})
	})

	mux.HandleFunc("/api/engine/start", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost { writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"}); return }
		var cfg EngineConfig
		if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()}); return }
		if err := app.startEngine(cfg); err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()}); return }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("/api/engine/stop", func(w http.ResponseWriter, r *http.Request) {
		app.mu.Lock()
		app.stopEngineLocked()
		app.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	sdTarget, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", app.sdPort))
	proxy := httputil.NewSingleHostReverseProxy(sdTarget)
	proxy.Transport = &http.Transport{ResponseHeaderTimeout: 30 * time.Minute}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "sd-server is not responding yet. Start the engine with a model in Engine & Models."})
	}
	mux.HandleFunc("/api/sd/", func(w http.ResponseWriter, r *http.Request) {
		r.URL.Path = strings.TrimPrefix(r.URL.Path, "/api/sd")
		if r.URL.Path == "" { r.URL.Path = "/" }
		proxy.ServeHTTP(w, r)
	})

	mux.HandleFunc("/api/outputs", func(w http.ResponseWriter, r *http.Request) {
		entries, _ := os.ReadDir(app.outputsDir)
		type OutItem struct { Name string `json:"name"`; Time int64 `json:"time"` }
		list := []OutItem{}
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".png") { continue }
			info, _ := e.Info()
			var t int64
			if info != nil { t = info.ModTime().Unix() }
			list = append(list, OutItem{Name: e.Name(), Time: t})
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Time > list[j].Time })
		writeJSON(w, http.StatusOK, map[string]any{"files": list})
	})

	mux.HandleFunc("/api/outputs/save", func(w http.ResponseWriter, r *http.Request) {
		var body struct { Image string `json:"image"`; Mode string `json:"mode"` }
		if err := json.NewDecoder(io.LimitReader(r.Body, 50<<20)).Decode(&body); err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()}); return }
		raw := body.Image
		if idx := strings.Index(raw, ","); idx >= 0 { raw = raw[idx+1:] }
		data, err := base64.StdEncoding.DecodeString(raw)
		if err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid base64"}); return }
		name := fmt.Sprintf("localgen_%s_%d.png", body.Mode, time.Now().UnixMilli())
		if err := os.WriteFile(filepath.Join(app.outputsDir, name), data, 0o644); err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()}); return }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "name": name})
	})

	mux.HandleFunc("/api/outputs/file/", func(w http.ResponseWriter, r *http.Request) {
		name := filepath.Base(strings.TrimPrefix(r.URL.Path, "/api/outputs/file/"))
		full := filepath.Join(app.outputsDir, name)
		if _, err := os.Stat(full); err != nil { http.NotFound(w, r); return }
		http.ServeFile(w, r, full)
	})

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *portFlag))
	if err != nil {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
		if err != nil { log.Fatal(err) }
	}
	appURL := "http://" + ln.Addr().String()
	log.Printf("LocalGen Studio running at %s", appURL)

	if !*headlessFlag {
		go func() { time.Sleep(250 * time.Millisecond); openDesktopWindow(appURL) }()
	}

	srv := &http.Server{Handler: mux}
	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
		<-sig
		app.mu.Lock()
		app.stopEngineLocked()
		app.mu.Unlock()
		_ = srv.Close()
	}()

	if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
