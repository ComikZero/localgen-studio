(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);

  const PROMPT_PRESETS = {
    illustrious: {
      pos: "masterpiece, best quality, amazing quality, very aesthetic, absurdres, newest, ",
      neg: "lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, normal quality, jpeg artifacts, signature, watermark, username, blurry"
    },
    animagine: {
      pos: "masterpiece, high score, great score, absurdres, ",
      neg: "lowres, bad anatomy, bad hands, text, error, missing finger, extra digits, fewer digits, cropped, worst quality, low quality, low score, bad score, average score, signature, watermark, username, blurry"
    },
    sd15: {
      pos: "masterpiece, best quality, ultra-detailed, illustration, ",
      neg: "lowres, bad anatomy, bad hands, worst quality, low quality, normal quality, jpeg artifacts, blurry, watermark, text"
    },
    photo: {
      pos: "photorealistic, raw photo, 8k uhd, dslr, soft lighting, high quality, film grain, ",
      neg: "cartoon, anime, 3d render, illustration, painting, blurry, lowres, watermark, distorted"
    }
  };

  const TIER_PRESETS = {
    "android-lite": { label: "Android Lite", backend: "cpu", paramsBackend: "cpu", segmented: "on", offloadCpu: true, vaeTiling: true, clipOnCpu: true, vaeOnCpu: true, mmap: true, maxVram: 0, maxRam: 3, width: 512, height: 512, steps: 20 },
    "android-balanced": { label: "Android Balanced", backend: "vulkan", paramsBackend: "cpu", segmented: "auto", offloadCpu: true, vaeTiling: true, clipOnCpu: true, vaeOnCpu: true, mmap: true, maxVram: 0, maxRam: 5, width: 768, height: 768, steps: 22 },
    "android-high": { label: "Android High-Spec", backend: "vulkan", paramsBackend: "", segmented: "auto", offloadCpu: true, vaeTiling: true, clipOnCpu: false, vaeOnCpu: false, mmap: true, maxVram: 0, maxRam: 0, width: 1024, height: 1024, steps: 24 },
    "win-vram": { label: "Windows Max Speed", backend: "vulkan", paramsBackend: "", segmented: "auto", offloadCpu: false, vaeTiling: false, clipOnCpu: false, vaeOnCpu: false, mmap: true, maxVram: 0, maxRam: 0, width: 1024, height: 1024, steps: 26 },
    "win-combined": { label: "Windows Combined RAM+VRAM", backend: "vulkan", paramsBackend: "cpu", segmented: "auto", offloadCpu: true, vaeTiling: true, clipOnCpu: false, vaeOnCpu: false, mmap: true, maxVram: 0, maxRam: 0, width: 1024, height: 1024, steps: 26 },
    "win-ultra-low-vram": { label: "Windows Ultra Low-VRAM", backend: "vulkan", paramsBackend: "cpu", segmented: "on", offloadCpu: true, vaeTiling: true, clipOnCpu: true, vaeOnCpu: true, mmap: true, maxVram: 4, maxRam: 0, width: 832, height: 1216, steps: 24 }
  };

  const state = {
    view: "create",
    createMode: "txt",
    tier: "win-combined",
    recommendedTier: "win-combined",
    engineRunning: false,
    engineReady: false,
    generating: false,
    lastOutputDataUrl: null,
    img2imgDataUrl: null,
    inpaintLoaded: false,
    inpaintTool: "brush",
    brushSize: 36,
    maskColor: "#ff2d87",
    maskOpacity: 0.55,
    maskFeather: 6,
    drawing: false,
    lastPt: null,
    undoStack: [],
    redoStack: []
  };

  let toastTimer = null;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 2600);
  }

  // ---------- Navigation ----------
  function showView(view) {
    state.view = view;
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
    $("viewCreate").classList.toggle("hidden", view !== "create");
    $("viewInpaint").classList.toggle("hidden", view !== "inpaint");
    $("viewGallery").classList.toggle("hidden", view !== "gallery");
    if (view === "gallery") refreshGallery();
    window.scrollTo({ top: 0 });
  }
  document.querySelectorAll(".nav-btn").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));

  function setCreateMode(mode) {
    state.createMode = mode;
    $("modeTxt").classList.toggle("active", mode === "txt");
    $("modeImg").classList.toggle("active", mode === "img");
    $("img2imgSourceCard").classList.toggle("hidden", mode !== "img");
    $("btnGenerate").textContent = mode === "img" ? "Generate from image" : "Generate";
  }
  $("modeTxt").addEventListener("click", () => setCreateMode("txt"));
  $("modeImg").addEventListener("click", () => setCreateMode("img"));

  // ---------- Drawer ----------
  function openDrawer() {
    $("engineDrawer").classList.remove("hidden");
    $("drawerBackdrop").classList.remove("hidden");
    refreshEngineStatus();
  }
  function closeDrawer() {
    $("engineDrawer").classList.add("hidden");
    $("drawerBackdrop").classList.add("hidden");
  }
  $("btnOpenEngine").addEventListener("click", openDrawer);
  $("btnCloseEngine").addEventListener("click", closeDrawer);
  $("drawerBackdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });

  // ---------- Range labels ----------
  function bindRange(id, labelId, suffix, fn) {
    const el = $(id), out = $(labelId);
    const update = () => { out.textContent = el.value + (suffix || ""); if (fn) fn(Number(el.value)); };
    el.addEventListener("input", update);
    update();
  }
  bindRange("stepsInput", "stepsVal");
  bindRange("cfgInput", "cfgVal");
  bindRange("img2imgDenoise", "img2imgDenoiseVal");
  bindRange("inpaintDenoise", "inpaintDenoiseVal");
  bindRange("brushSize", "brushSizeVal", "", (v) => { state.brushSize = v; });
  bindRange("maskFeather", "maskFeatherVal", "", (v) => { state.maskFeather = v; });
  bindRange("maskOpacity", "maskOpacityVal", "%", (v) => { state.maskOpacity = v / 100; $("maskCanvas").style.opacity = String(state.maskOpacity); });
  bindRange("maxVramInput", "maxVramVal");
  bindRange("maxRamInput", "maxRamVal");

  // ---------- Presets ----------
  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = PROMPT_PRESETS[btn.dataset.preset];
      if (!p) return;
      const cur = $("promptInput").value.trim();
      if (!cur.startsWith(p.pos.trim())) $("promptInput").value = p.pos + cur;
      if (!$("negPromptInput").value.trim()) $("negPromptInput").value = p.neg;
    });
  });
  document.querySelectorAll(".size-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("widthInput").value = btn.dataset.w;
      $("heightInput").value = btn.dataset.h;
    });
  });

  // ---------- Tiers / engine config ----------
  function applyTier(tierKey, updateGenDefaults) {
    const preset = TIER_PRESETS[tierKey];
    if (!preset) return;
    state.tier = tierKey;
    $("backendSelect").value = preset.backend;
    $("paramsBackendSelect").value = preset.paramsBackend;
    $("segmentedSelect").value = preset.segmented;
    $("flagOffloadCpu").checked = preset.offloadCpu;
    $("flagVaeTiling").checked = preset.vaeTiling;
    $("flagClipCpu").checked = preset.clipOnCpu;
    $("flagVaeCpu").checked = preset.vaeOnCpu;
    $("flagMmap").checked = preset.mmap;
    $("maxVramInput").value = String(preset.maxVram);
    $("maxVramVal").textContent = String(preset.maxVram);
    $("maxRamInput").value = String(preset.maxRam);
    $("maxRamVal").textContent = String(preset.maxRam);
    if (updateGenDefaults) {
      $("widthInput").value = String(preset.width);
      $("heightInput").value = String(preset.height);
      $("stepsInput").value = String(preset.steps);
      $("stepsVal").textContent = String(preset.steps);
    }
    updateCmdPreview();
  }
  $("tierSelect").addEventListener("change", () => {
    const v = $("tierSelect").value;
    applyTier(v === "auto" ? state.recommendedTier : v, true);
  });

  function getEngineConfig() {
    const modelPath = ($("modelPathInput").value || $("modelSelect").value || "").trim();
    return {
      tier: state.tier,
      modelPath,
      diffusionModel: $("diffusionModelInput").value.trim(),
      vaePath: $("vaePathInput").value.trim(),
      clipLPath: $("clipLInput").value.trim(),
      t5Path: $("t5Input").value.trim(),
      loraDir: $("loraDirInput").value.trim(),
      backend: $("backendSelect").value,
      paramsBackend: $("paramsBackendSelect").value,
      segmentedCompute: $("segmentedSelect").value,
      maxVram: Number($("maxVramInput").value) || 0,
      maxRam: Number($("maxRamInput").value) || 0,
      threads: Number($("threadsInput").value) || 0,
      offloadToCpu: $("flagOffloadCpu").checked,
      vaeTiling: $("flagVaeTiling").checked,
      clipOnCpu: $("flagClipCpu").checked,
      vaeOnCpu: $("flagVaeCpu").checked,
      mmap: $("flagMmap").checked
    };
  }

  function buildCliArgs(cfg) {
    const args = ["sd-server", "--listen-ip", "127.0.0.1", "--listen-port", "8368"];
    if (cfg.modelPath) args.push("-m", cfg.modelPath);
    if (cfg.diffusionModel) args.push("--diffusion-model", cfg.diffusionModel);
    if (cfg.vaePath) args.push("--vae", cfg.vaePath);
    if (cfg.clipLPath) args.push("--clip_l", cfg.clipLPath);
    if (cfg.t5Path) args.push("--t5xxl", cfg.t5Path);
    if (cfg.loraDir) args.push("--lora-model-dir", cfg.loraDir);
    if (cfg.backend === "cpu") args.push("--backend", "cpu");
    if (cfg.paramsBackend) args.push("--params-backend", cfg.paramsBackend);
    if (cfg.segmentedCompute && cfg.segmentedCompute !== "auto") args.push("--segmented-compute", cfg.segmentedCompute);
    if (cfg.maxVram > 0) args.push("--max-vram", String(cfg.maxVram));
    if (cfg.maxRam > 0) args.push("--max-ram", String(cfg.maxRam));
    if (cfg.threads > 0) args.push("-t", String(cfg.threads));
    if (cfg.offloadToCpu) args.push("--offload-to-cpu");
    if (cfg.vaeTiling) args.push("--vae-tiling");
    if (cfg.clipOnCpu) args.push("--clip-on-cpu");
    if (cfg.vaeOnCpu) args.push("--vae-on-cpu");
    if (cfg.mmap) args.push("--mmap");
    return args;
  }
  function updateCmdPreview() { $("cmdPreview").textContent = buildCliArgs(getEngineConfig()).join(" "); }

  ["modelSelect", "modelPathInput", "diffusionModelInput", "vaePathInput", "clipLInput", "t5Input", "loraDirInput",
   "backendSelect", "paramsBackendSelect", "segmentedSelect", "maxVramInput", "maxRamInput", "threadsInput",
   "flagOffloadCpu", "flagVaeTiling", "flagClipCpu", "flagVaeCpu", "flagMmap"].forEach((id) => {
    $(id).addEventListener("input", updateCmdPreview);
    $(id).addEventListener("change", updateCmdPreview);
  });
  $("modelSelect").addEventListener("change", () => {
    $("modelPathInput").value = $("modelSelect").value;
    updateCmdPreview();
  });

  function shortName(p) {
    if (!p) return "";
    const parts = String(p).split(/[\\/]/);
    return parts[parts.length - 1];
  }

  async function loadHardware() {
    try {
      const hw = await (await fetch("/api/hardware")).json();
      const ramGb = (hw.totalRamMB / 1024).toFixed(1);
      const gpu = hw.gpuName ? " · " + hw.gpuName + (hw.vramMB ? " (" + (hw.vramMB / 1024).toFixed(1) + " GB VRAM)" : "") : "";
      state.recommendedTier = hw.recommendedTier && TIER_PRESETS[hw.recommendedTier] ? hw.recommendedTier : "win-combined";
      const tierLabel = TIER_PRESETS[state.recommendedTier].label;
      $("hwDetailsText").textContent = hw.platform + " · " + ramGb + " GB RAM" + gpu + " · Recommended: " + tierLabel;
      if (hw.modelsDir) $("modelsDirHint").textContent = "Models folder: " + hw.modelsDir;
      if ($("tierSelect").value === "auto") applyTier(state.recommendedTier, true);
    } catch (_) {
      $("hwDetailsText").textContent = "";
      applyTier("win-combined", false);
    }
  }

  async function refreshModels() {
    try {
      const data = await (await fetch("/api/models")).json();
      const sel = $("modelSelect");
      const prev = sel.value || $("modelPathInput").value;
      sel.innerHTML = '<option value="">-- Select a model --</option>';
      (data.models || []).forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.path;
        opt.textContent = m.name + " (" + (m.sizeMB || 0).toFixed(0) + " MB)";
        sel.appendChild(opt);
      });
      if (prev) {
        sel.value = prev;
        if (sel.value !== prev) {
          // manual path not in list: keep it in the manual field
          const opt = document.createElement("option");
          opt.value = prev; opt.textContent = shortName(prev);
          sel.appendChild(opt); sel.value = prev;
        }
      } else if (data.models && data.models.length > 0) {
        sel.value = data.models[0].path;
        $("modelPathInput").value = data.models[0].path;
      }
      updateCmdPreview();
    } catch (_) {}
  }
  $("btnRefreshModels").addEventListener("click", refreshModels);
  $("btnPickModelNative").addEventListener("click", async () => {
    if (window.AndroidBridge && typeof window.AndroidBridge.pickModelFile === "function") {
      window.AndroidBridge.pickModelFile();
      return;
    }
    try {
      const res = await fetch("/api/models/open-folder", { method: "POST" });
      if (res.ok) toast("Drop models into the models folder, then click Refresh.");
      else toast("Drop models into the models folder, then click Refresh.");
    } catch (_) { toast("Drop models into the models folder, then click Refresh."); }
  });
  window.__onAndroidModelPicked = (path) => {
    if (!path) return;
    $("modelPathInput").value = path;
    refreshModels();
    updateCmdPreview();
  };

  // ---------- Engine ----------
  async function refreshEngineStatus() {
    try {
      const st = await (await fetch("/api/engine/status")).json();
      state.engineRunning = !!st.running;
      state.engineReady = !!st.ready;
      const cls = st.running ? (st.ready ? "running" : "starting") : "stopped";
      $("engineDot").className = "dot " + cls;
      $("engineDot2").className = "dot " + cls;
      const txt = st.running ? (st.ready ? "Engine ready" : "Loading model...") : "Engine off";
      $("engineChipText").textContent = txt;
      $("engineStatusText").textContent = "Engine: " + (st.running ? (st.ready ? "Ready" : "Loading...") : "Stopped");
      $("btnEngineToggleMain").textContent = st.running ? "Stop Engine" : "Start Engine";
      if (st.logs) $("engineLogs").textContent = st.logs;
    } catch (_) {}
  }

  function engineError(msg) {
    $("engineErrorBanner").textContent = msg;
    $("engineErrorBanner").classList.toggle("hidden", !msg);
  }

  async function startEngine() {
    const cfg = getEngineConfig();
    engineError("");
    if (!cfg.modelPath && !cfg.diffusionModel) { engineError("Choose a model first."); return; }
    $("engineStatusText").textContent = "Engine: Starting...";
    $("btnEngineToggleMain").disabled = true;
    try {
      const res = await fetch("/api/engine/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cfg) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to start engine");
    } catch (err) {
      engineError("Engine start failed: " + err.message);
    } finally {
      $("btnEngineToggleMain").disabled = false;
      await refreshEngineStatus();
    }
  }
  async function stopEngine() {
    try { await fetch("/api/engine/stop", { method: "POST" }); } catch (_) {}
    await refreshEngineStatus();
  }
  $("btnEngineToggleMain").addEventListener("click", () => (state.engineRunning ? stopEngine() : startEngine()));
  $("btnRefreshLogs").addEventListener("click", refreshEngineStatus);

  // ---------- Img2Img source ----------
  function readFile(file, cb) {
    const reader = new FileReader();
    reader.onload = () => cb(reader.result);
    reader.readAsDataURL(file);
  }
  $("img2imgFileInput").addEventListener("change", (e) => { if (e.target.files[0]) readFile(e.target.files[0], setImg2ImgSource); });
  function setImg2ImgSource(src) {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0);
      state.img2imgDataUrl = c.toDataURL("image/png");
      $("img2imgPreviewBox").innerHTML = "";
      const el = document.createElement("img");
      el.src = state.img2imgDataUrl;
      $("img2imgPreviewBox").appendChild(el);
    };
    img.src = src;
  }

  // ---------- Inpaint editor ----------
  const baseCanvas = $("baseCanvas");
  const baseCtx = baseCanvas.getContext("2d");
  const maskCanvas = $("maskCanvas");
  const maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });
  maskCanvas.style.opacity = String(state.maskOpacity);

  function onInpaintFile(e) { if (e.target.files[0]) readFile(e.target.files[0], loadInpaintImage); e.target.value = ""; }
  $("inpaintFileInput").addEventListener("change", onInpaintFile);
  $("inpaintFileInput2").addEventListener("change", onInpaintFile);

  function loadInpaintImage(src) {
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth, h = img.naturalHeight;
      const maxDim = 1536;
      if (w > maxDim || h > maxDim) {
        const ratio = Math.min(maxDim / w, maxDim / h);
        w = Math.round(w * ratio); h = Math.round(h * ratio);
      }
      w = Math.max(64, Math.round(w / 8) * 8);
      h = Math.max(64, Math.round(h / 8) * 8);
      baseCanvas.width = w; baseCanvas.height = h;
      maskCanvas.width = w; maskCanvas.height = h;
      baseCtx.clearRect(0, 0, w, h);
      baseCtx.drawImage(img, 0, 0, w, h);
      maskCtx.clearRect(0, 0, w, h);
      state.inpaintLoaded = true;
      state.undoStack = []; state.redoStack = [];
      pushUndoSnapshot();
      $("inpaintEmpty").classList.add("hidden");
      $("canvasStack").classList.remove("hidden");
      $("inpaintDims").textContent = w + " × " + h + " px";
      $("inpaintResultStage").classList.add("hidden");
      $("inpaintResultActions").classList.add("hidden");
    };
    img.src = src;
  }

  function pushUndoSnapshot() {
    if (!state.inpaintLoaded) return;
    state.undoStack.push(maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height));
    if (state.undoStack.length > 30) state.undoStack.shift();
    state.redoStack = [];
  }
  function getCanvasPoint(evt) {
    const rect = maskCanvas.getBoundingClientRect();
    return { x: (evt.clientX - rect.left) * (maskCanvas.width / rect.width), y: (evt.clientY - rect.top) * (maskCanvas.height / rect.height) };
  }
  function drawStroke(from, to) {
    maskCtx.save();
    maskCtx.lineCap = "round"; maskCtx.lineJoin = "round";
    maskCtx.lineWidth = state.brushSize;
    if (state.inpaintTool === "eraser") {
      maskCtx.globalCompositeOperation = "destination-out";
      maskCtx.strokeStyle = "rgba(0,0,0,1)";
    } else {
      maskCtx.globalCompositeOperation = "source-over";
      maskCtx.strokeStyle = state.maskColor;
    }
    maskCtx.beginPath(); maskCtx.moveTo(from.x, from.y); maskCtx.lineTo(to.x, to.y); maskCtx.stroke();
    maskCtx.restore();
  }
  maskCanvas.addEventListener("pointerdown", (e) => {
    if (!state.inpaintLoaded) return;
    e.preventDefault();
    maskCanvas.setPointerCapture(e.pointerId);
    state.drawing = true;
    const pt = getCanvasPoint(e);
    state.lastPt = pt;
    drawStroke(pt, { x: pt.x + 0.1, y: pt.y + 0.1 });
  });
  maskCanvas.addEventListener("pointermove", (e) => {
    if (!state.drawing) return;
    e.preventDefault();
    const pt = getCanvasPoint(e);
    drawStroke(state.lastPt, pt);
    state.lastPt = pt;
  });
  const endStroke = () => { if (!state.drawing) return; state.drawing = false; state.lastPt = null; pushUndoSnapshot(); };
  maskCanvas.addEventListener("pointerup", endStroke);
  maskCanvas.addEventListener("pointercancel", endStroke);

  function setTool(tool) {
    state.inpaintTool = tool;
    $("toolBrush").classList.toggle("active-tool", tool === "brush");
    $("toolEraser").classList.toggle("active-tool", tool === "eraser");
  }
  $("toolBrush").addEventListener("click", () => setTool("brush"));
  $("toolEraser").addEventListener("click", () => setTool("eraser"));
  $("btnMaskMore").addEventListener("click", () => {
    const p = $("maskMorePanel");
    p.classList.toggle("hidden");
    $("btnMaskMore").classList.toggle("active-tool", !p.classList.contains("hidden"));
  });
  $("btnMaskUndo").addEventListener("click", () => {
    if (state.undoStack.length <= 1) return;
    state.redoStack.push(state.undoStack.pop());
    maskCtx.putImageData(state.undoStack[state.undoStack.length - 1], 0, 0);
  });
  $("btnMaskRedo").addEventListener("click", () => {
    if (!state.redoStack.length) return;
    const next = state.redoStack.pop();
    state.undoStack.push(next);
    maskCtx.putImageData(next, 0, 0);
  });
  $("btnMaskClear").addEventListener("click", () => {
    if (!state.inpaintLoaded) return;
    maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    pushUndoSnapshot();
  });
  function hexToRgb(hex) {
    const v = hex.replace("#", "");
    return { r: parseInt(v.substring(0, 2), 16), g: parseInt(v.substring(2, 4), 16), b: parseInt(v.substring(4, 6), 16) };
  }
  $("btnMaskInvert").addEventListener("click", () => {
    if (!state.inpaintLoaded) return;
    const imgData = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
    const d = imgData.data, rgb = hexToRgb(state.maskColor);
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 20) d[i + 3] = 0;
      else { d[i] = rgb.r; d[i + 1] = rgb.g; d[i + 2] = rgb.b; d[i + 3] = 255; }
    }
    maskCtx.putImageData(imgData, 0, 0);
    pushUndoSnapshot();
  });
  document.querySelectorAll(".swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      document.querySelectorAll(".swatch").forEach((s) => s.classList.remove("active"));
      sw.classList.add("active");
      state.maskColor = sw.dataset.color;
      if (!state.inpaintLoaded) return;
      const rgb = hexToRgb(state.maskColor);
      const imgData = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 0) { d[i] = rgb.r; d[i + 1] = rgb.g; d[i + 2] = rgb.b; } }
      maskCtx.putImageData(imgData, 0, 0);
    });
  });

  // White-on-black mask PNG (with optional feather blur), as expected by sd-server /sdapi/v1/img2img
  function exportBinaryMaskDataUrl() {
    const w = maskCanvas.width, h = maskCanvas.height;
    const raw = document.createElement("canvas");
    raw.width = w; raw.height = h;
    const rctx = raw.getContext("2d");
    const src = maskCtx.getImageData(0, 0, w, h);
    const out = rctx.createImageData(w, h);
    for (let i = 0; i < src.data.length; i += 4) {
      const v = src.data[i + 3] > 10 ? 255 : 0;
      out.data[i] = v; out.data[i + 1] = v; out.data[i + 2] = v; out.data[i + 3] = 255;
    }
    rctx.putImageData(out, 0, 0);
    const fin = document.createElement("canvas");
    fin.width = w; fin.height = h;
    const fctx = fin.getContext("2d");
    fctx.fillStyle = "#000000";
    fctx.fillRect(0, 0, w, h);
    if (state.maskFeather > 0) fctx.filter = "blur(" + state.maskFeather + "px)";
    fctx.drawImage(raw, 0, 0);
    return fin.toDataURL("image/png");
  }

  // ---------- Generation ----------
  function showError(bannerId, msg) { const b = $(bannerId); b.textContent = msg; b.classList.remove("hidden"); }
  function hideError(bannerId) { $(bannerId).classList.add("hidden"); }

  let progressTimer = null;
  function startProgressPoll() {
    $("progressWrap").classList.remove("hidden");
    $("progressFill").style.width = "5%";
    $("progressPct").textContent = "0%";
    $("progressText").textContent = "Generating...";
    progressTimer = setInterval(async () => {
      try {
        const res = await fetch("/api/sd/sdapi/v1/progress");
        if (!res.ok) return;
        const p = await res.json();
        const pct = Math.min(100, Math.round((p.progress || 0) * 100));
        $("progressFill").style.width = pct + "%";
        $("progressPct").textContent = pct + "%";
        if (p.state && p.state.sampling_steps > 0) $("progressText").textContent = "Step " + p.state.sampling_step + " / " + p.state.sampling_steps;
        if (p.current_image && state.view === "create") showResult("data:image/jpeg;base64," + p.current_image);
      } catch (_) {}
    }, 600);
  }
  function stopProgressPoll() {
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = null;
    $("progressWrap").classList.add("hidden");
  }

  function showResult(src) {
    state.lastOutputDataUrl = src;
    $("resultPlaceholder").classList.add("hidden");
    $("resultImage").src = src;
    $("resultImage").classList.remove("hidden");
    $("btnSendInpaint").disabled = false;
    $("btnSendImg2Img").disabled = false;
    $("btnDownloadOut").disabled = false;
  }

  function commonPayload(prompt) {
    return {
      prompt,
      negative_prompt: $("negPromptInput").value.trim(),
      width: Number($("widthInput").value) || 512,
      height: Number($("heightInput").value) || 512,
      steps: Number($("stepsInput").value) || 24,
      cfg_scale: Number($("cfgInput").value) || 6.5,
      sampler_name: $("samplerSelect").value,
      scheduler: $("schedulerSelect").value,
      seed: Number($("seedInput").value),
      clip_skip: Number($("clipSkipInput").value) || 2,
      batch_size: Number($("batchInput").value) || 1
    };
  }

  async function runGeneration(endpoint, payload, mode) {
    const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error(data.error || "Generation failed. Is the engine started with a model?");
    if (!data.images || !data.images.length) throw new Error("No image returned from the engine.");
    fetch("/api/outputs/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: data.images[0], prompt: payload.prompt, mode }) }).catch(() => {});
    return "data:image/png;base64," + data.images[0];
  }

  function needsEngine(bannerId) {
    if (state.engineReady) return false;
    showError(bannerId, state.engineRunning ? "The engine is still loading the model. Try again in a moment." : "Start the engine first: tap the status button at the top right, choose a model, then Start Engine.");
    return true;
  }

  $("btnGenerate").addEventListener("click", async () => {
    if (state.generating) return;
    hideError("errorBanner");
    const prompt = $("promptInput").value.trim();
    if (!prompt) { showError("errorBanner", "Enter a prompt first."); return; }
    const isImg = state.createMode === "img";
    if (isImg && !state.img2imgDataUrl) { showError("errorBanner", "Choose a reference image first."); return; }
    if (needsEngine("errorBanner")) return;

    const payload = commonPayload(prompt);
    let endpoint = "/api/sd/sdapi/v1/txt2img";
    if (isImg) {
      endpoint = "/api/sd/sdapi/v1/img2img";
      payload.init_images = [state.img2imgDataUrl];
      payload.denoising_strength = Number($("img2imgDenoise").value);
    }
    state.generating = true;
    $("btnGenerate").disabled = true;
    $("btnGenerate").textContent = "Generating...";
    startProgressPoll();
    try {
      showResult(await runGeneration(endpoint, payload, isImg ? "img2img" : "txt2img"));
    } catch (err) {
      showError("errorBanner", err.message);
    } finally {
      state.generating = false;
      $("btnGenerate").disabled = false;
      setCreateMode(state.createMode);
      stopProgressPoll();
    }
  });

  $("btnInpaint").addEventListener("click", async () => {
    if (state.generating) return;
    hideError("inpaintErrorBanner");
    if (!state.inpaintLoaded) { showError("inpaintErrorBanner", "Load an image first."); return; }
    const prompt = ($("inpaintPromptInput").value.trim() || $("promptInput").value.trim());
    if (!prompt) { showError("inpaintErrorBanner", "Describe what should appear in the painted area."); return; }
    if (needsEngine("inpaintErrorBanner")) return;

    const payload = commonPayload(prompt);
    payload.batch_size = 1;
    payload.init_images = [baseCanvas.toDataURL("image/png")];
    payload.mask = exportBinaryMaskDataUrl();
    payload.denoising_strength = Number($("inpaintDenoise").value);
    payload.inpainting_mask_invert = $("inpaintInvertFlag").checked ? 1 : 0;
    payload.width = baseCanvas.width;
    payload.height = baseCanvas.height;

    state.generating = true;
    $("btnInpaint").disabled = true;
    $("btnInpaint").textContent = "Inpainting...";
    try {
      const out = await runGeneration("/api/sd/sdapi/v1/img2img", payload, "inpaint");
      state.lastOutputDataUrl = out;
      showResult(out);
      $("inpaintResultImage").src = out;
      $("inpaintResultStage").classList.remove("hidden");
      $("inpaintResultActions").classList.remove("hidden");
      $("inpaintResultStage").scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showError("inpaintErrorBanner", err.message);
    } finally {
      state.generating = false;
      $("btnInpaint").disabled = false;
      $("btnInpaint").textContent = "Inpaint";
    }
  });

  $("btnInpaintAgain").addEventListener("click", () => { if (state.lastOutputDataUrl) loadInpaintImage(state.lastOutputDataUrl); });

  // ---------- Output actions ----------
  function saveImage(src) {
    if (!src) return;
    if (window.AndroidBridge && typeof window.AndroidBridge.saveImageToGallery === "function" && src.startsWith("data:")) {
      window.AndroidBridge.saveImageToGallery(src);
      return;
    }
    const a = document.createElement("a");
    a.href = src;
    a.download = "localgen-" + Date.now() + ".png";
    a.click();
    if (window.AndroidBridge && typeof window.AndroidBridge.saveImageToGallery === "function") toast("Open the image and save it from the result view.");
  }
  $("btnSendInpaint").addEventListener("click", () => { if (!state.lastOutputDataUrl) return; loadInpaintImage(state.lastOutputDataUrl); showView("inpaint"); });
  $("btnSendImg2Img").addEventListener("click", () => { if (!state.lastOutputDataUrl) return; setImg2ImgSource(state.lastOutputDataUrl); setCreateMode("img"); showView("create"); });
  $("btnDownloadOut").addEventListener("click", () => saveImage(state.lastOutputDataUrl));
  $("btnInpaintSave").addEventListener("click", () => saveImage(state.lastOutputDataUrl));

  // ---------- Gallery ----------
  async function refreshGallery() {
    try {
      const data = await (await fetch("/api/outputs")).json();
      const grid = $("galleryGrid");
      grid.innerHTML = "";
      const items = data.files || [];
      if (!items.length) { grid.innerHTML = '<p class="muted">No saved images yet.</p>'; return; }
      items.forEach((item) => {
        const card = document.createElement("div");
        card.className = "gallery-item";
        const url = "/api/outputs/file/" + encodeURIComponent(item.name);
        card.innerHTML = '<img alt="" loading="lazy" /><div class="gallery-item-bar"><button class="btn" data-act="inpaint" type="button">Inpaint</button><button class="btn" data-act="img2img" type="button">Img2Img</button></div>';
        card.querySelector("img").src = url;
        card.querySelector('[data-act="inpaint"]').addEventListener("click", () => { loadInpaintImage(url); showView("inpaint"); });
        card.querySelector('[data-act="img2img"]').addEventListener("click", () => { setImg2ImgSource(url); setCreateMode("img"); showView("create"); });
        card.querySelector("img").addEventListener("click", () => { showResult(url); showView("create"); });
        grid.appendChild(card);
      });
    } catch (_) {}
  }
  $("btnRefreshGallery").addEventListener("click", refreshGallery);

  // ---------- Init ----------
  setCreateMode("txt");
  loadHardware();
  refreshModels();
  refreshEngineStatus();
  setInterval(refreshEngineStatus, 4000);
})();
