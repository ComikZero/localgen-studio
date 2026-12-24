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
    "android-lite": {
      label: "Android Lite (4-6 GB)",
      backend: "cpu",
      paramsBackend: "cpu",
      segmented: "on",
      offloadCpu: true,
      vaeTiling: true,
      clipOnCpu: true,
      vaeOnCpu: true,
      mmap: true,
      maxVram: 0,
      maxRam: 3,
      width: 512,
      height: 512,
      steps: 20
    },
    "android-balanced": {
      label: "Android Balanced (6-8 GB)",
      backend: "vulkan",
      paramsBackend: "cpu",
      segmented: "auto",
      offloadCpu: true,
      vaeTiling: true,
      clipOnCpu: true,
      vaeOnCpu: true,
      mmap: true,
      maxVram: 0,
      maxRam: 5,
      width: 768,
      height: 768,
      steps: 22
    },
    "android-high": {
      label: "Android High-Spec (12+ GB)",
      backend: "vulkan",
      paramsBackend: "",
      segmented: "auto",
      offloadCpu: true,
      vaeTiling: true,
      clipOnCpu: false,
      vaeOnCpu: false,
      mmap: true,
      maxVram: 0,
      maxRam: 0,
      width: 1024,
      height: 1024,
      steps: 24
    },
    "win-vram": {
      label: "Win11 Max Speed (VRAM)",
      backend: "vulkan",
      paramsBackend: "",
      segmented: "auto",
      offloadCpu: false,
      vaeTiling: false,
      clipOnCpu: false,
      vaeOnCpu: false,
      mmap: true,
      maxVram: 0,
      maxRam: 0,
      width: 1024,
      height: 1024,
      steps: 26
    },
    "win-combined": {
      label: "Win11 Combined RAM+VRAM",
      backend: "vulkan",
      paramsBackend: "cpu",
      segmented: "auto",
      offloadCpu: true,
      vaeTiling: true,
      clipOnCpu: false,
      vaeOnCpu: false,
      mmap: true,
      maxVram: 0,
      maxRam: 0,
      width: 1024,
      height: 1024,
      steps: 26
    },
    "win-ultra-low-vram": {
      label: "Win11 Ultra Low-VRAM",
      backend: "vulkan",
      paramsBackend: "cpu",
      segmented: "on",
      offloadCpu: true,
      vaeTiling: true,
      clipOnCpu: true,
      vaeOnCpu: true,
      mmap: true,
      maxVram: 4,
      maxRam: 0,
      width: 832,
      height: 1216,
      steps: 24
    }
  };

  let state = {
    tab: "txt2img",
    tier: "win-combined",
    hw: null,
    engineRunning: false,
    generating: false,
    lastOutputDataUrl: null,
    img2imgDataUrl: null,
    // Inpaint editor state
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

  // --- Tabs ---
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    const isStudio = tab === "txt2img" || tab === "img2img" || tab === "inpaint";
    $("studioView").classList.toggle("hidden", !isStudio);
    $("engineView").classList.toggle("hidden", tab !== "engine");
    $("galleryView").classList.toggle("hidden", tab !== "gallery");

    $("img2imgSourceCard").classList.toggle("hidden", tab !== "img2img");
    $("inpaintToolbarCard").classList.toggle("hidden", tab !== "inpaint");
    $("inpaintCanvasCard").classList.toggle("hidden", tab !== "inpaint");

    const genBtn = $("btnGenerate");
    if (tab === "txt2img") genBtn.textContent = "Generate Image (txt2img)";
    else if (tab === "img2img") genBtn.textContent = "Transform Image (img2img)";
    else if (tab === "inpaint") genBtn.textContent = "Inpaint Masked Region";

    if (tab === "gallery") refreshGallery();
    if (tab === "engine") refreshEngineStatus();
  }

  // --- Range Value Labels ---
  function bindRange(id, labelId, suffix = "") {
    const el = $(id);
    const out = $(labelId);
    const update = () => { out.textContent = el.value + suffix; };
    el.addEventListener("input", update);
    update();
  }
  bindRange("stepsInput", "stepsVal");
  bindRange("cfgInput", "cfgVal");
  bindRange("img2imgDenoise", "img2imgDenoiseVal");
  bindRange("inpaintDenoise", "inpaintDenoiseVal");
  bindRange("brushSize", "brushSizeVal");
  bindRange("maskFeather", "maskFeatherVal");
  bindRange("maskOpacity", "maskOpacityVal", "%");
  bindRange("maxVramInput", "maxVramVal");
  bindRange("maxRamInput", "maxRamVal");

  $("brushSize").addEventListener("input", (e) => { state.brushSize = Number(e.target.value); });
  $("maskFeather").addEventListener("input", (e) => { state.maskFeather = Number(e.target.value); });
  $("maskOpacity").addEventListener("input", (e) => {
    state.maskOpacity = Number(e.target.value) / 100;
    $("maskCanvas").style.opacity = String(state.maskOpacity);
  });

  // --- Prompt & Size Presets ---
  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = PROMPT_PRESETS[btn.dataset.preset];
      if (!p) return;
      const cur = $("promptInput").value.trim();
      if (!cur.startsWith(p.pos.trim())) {
        $("promptInput").value = p.pos + cur;
      }
      if (!$("negPromptInput").value.trim()) {
        $("negPromptInput").value = p.neg;
      }
    });
  });

  document.querySelectorAll(".size-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("widthInput").value = btn.dataset.w;
      $("heightInput").value = btn.dataset.h;
    });
  });

  // --- Hardware Tier Cards ---
  document.querySelectorAll(".tier-card").forEach((card) => {
    card.addEventListener("click", () => applyTier(card.dataset.tier, true));
  });

  function applyTier(tierKey, updateGenDefaults = false) {
    const preset = TIER_PRESETS[tierKey];
    if (!preset) return;
    state.tier = tierKey;
    document.querySelectorAll(".tier-card").forEach((c) => {
      c.classList.toggle("selected", c.dataset.tier === tierKey);
    });
    $("tierBadge").textContent = "Tier: " + preset.label;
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

  function updateCmdPreview() {
    $("cmdPreview").textContent = buildCliArgs(getEngineConfig()).join(" ");
  }

  [
    "modelSelect", "modelPathInput", "diffusionModelInput", "vaePathInput",
    "clipLInput", "t5Input", "loraDirInput", "backendSelect", "paramsBackendSelect",
    "segmentedSelect", "maxVramInput", "maxRamInput", "threadsInput",
    "flagOffloadCpu", "flagVaeTiling", "flagClipCpu", "flagVaeCpu", "flagMmap"
  ].forEach((id) => {
    $(id).addEventListener("input", updateCmdPreview);
    $(id).addEventListener("change", updateCmdPreview);
  });

  $("modelSelect").addEventListener("change", () => {
    if ($("modelSelect").value) {
      $("modelPathInput").value = $("modelSelect").value;
      updateCmdPreview();
    }
  });

  // --- Hardware & Model Discovery ---
  async function loadHardware() {
    try {
      const res = await fetch("/api/hardware");
      const hw = await res.json();
      state.hw = hw;
      const ramGb = (hw.totalRamMB / 1024).toFixed(1);
      const gpuText = hw.gpuName ? ` | GPU: ${hw.gpuName}${hw.vramMB ? " (" + (hw.vramMB / 1024).toFixed(1) + " GB VRAM)" : ""}` : "";
      $("hwSummary").textContent = `${hw.platform} • ${ramGb} GB RAM${gpuText}`;
      $("hwDetailsText").textContent = `Detected ${hw.platform} (${hw.arch || "64-bit"}) with ${ramGb} GB total RAM (${(hw.freeRamMB / 1024).toFixed(1)} GB free)${gpuText}. Recommended tier: ${hw.recommendedTier}.`;
      if (hw.modelsDir) $("modelsDirHint").textContent = "Models directory: " + hw.modelsDir;
      applyTier(hw.recommendedTier || "win-combined", true);
    } catch (err) {
      $("hwSummary").textContent = "Local mode";
      applyTier("win-combined", false);
    }
  }

  async function refreshModels() {
    try {
      const res = await fetch("/api/models");
      const data = await res.json();
      const sel = $("modelSelect");
      const prev = sel.value;
      sel.innerHTML = '<option value="">-- Select a local model (.safetensors / .gguf / .ckpt) --</option>';
      (data.models || []).forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.path;
        opt.textContent = `${m.name} (${(m.sizeMB || 0).toFixed(0)} MB)`;
        sel.appendChild(opt);
      });
      if (prev) sel.value = prev;
      else if (data.models && data.models.length > 0 && !$("modelPathInput").value) {
        sel.value = data.models[0].path;
        $("modelPathInput").value = data.models[0].path;
      }
      updateCmdPreview();
    } catch (_) {}
  }

  $("btnRefreshModels").addEventListener("click", refreshModels);
  $("btnAutoDetect").addEventListener("click", loadHardware);
  $("btnPickModelNative").addEventListener("click", async () => {
    if (window.AndroidBridge && typeof window.AndroidBridge.pickModelFile === "function") {
      window.AndroidBridge.pickModelFile();
      return;
    }
    try {
      const res = await fetch("/api/models/open-folder", { method: "POST" });
      if (!res.ok) alert("Drop your .safetensors, .ckpt, or .gguf files into the models/ folder and click Refresh List.");
    } catch (_) {
      alert("Drop your .safetensors, .ckpt, or .gguf files into the models/ folder and click Refresh List.");
    }
  });
  window.__onAndroidModelPicked = (path) => {
    if (path) {
      $("modelPathInput").value = path;
      refreshModels();
      updateCmdPreview();
    }
  };

  // --- Engine Lifecycle ---
  async function refreshEngineStatus() {
    try {
      const res = await fetch("/api/engine/status");
      const st = await res.json();
      state.engineRunning = !!st.running;
      const pill = $("engineStatus");
      pill.className = "status-pill " + (st.running ? (st.ready ? "running" : "starting") : "stopped");
      pill.textContent = st.running ? (st.ready ? "Engine: Ready" : "Engine: Loading...") : "Engine: Stopped";
      $("btnToggleEngine").textContent = st.running ? "Stop Engine" : "Start Engine";
      if (st.logs) $("engineLogs").textContent = st.logs;
    } catch (_) {}
  }

  async function startEngine() {
    const cfg = getEngineConfig();
    if (!cfg.modelPath && !cfg.diffusionModel) {
      showError("Please select or enter a model file (.safetensors / .gguf) in Engine & Models first.");
      switchTab("engine");
      return;
    }
    hideError();
    $("engineStatus").className = "status-pill starting";
    $("engineStatus").textContent = "Engine: Starting...";
    try {
      const res = await fetch("/api/engine/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to start engine");
      await refreshEngineStatus();
    } catch (err) {
      showError("Engine start failed: " + err.message);
      await refreshEngineStatus();
    }
  }

  async function stopEngine() {
    try {
      await fetch("/api/engine/stop", { method: "POST" });
    } catch (_) {}
    await refreshEngineStatus();
  }

  $("btnToggleEngine").addEventListener("click", () => state.engineRunning ? stopEngine() : startEngine());
  $("btnStartEngineMain").addEventListener("click", startEngine);
  $("btnStopEngineMain").addEventListener("click", stopEngine);
  $("btnRefreshLogs").addEventListener("click", refreshEngineStatus);

  // --- Img2Img Loader ---
  $("img2imgFileInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setImg2ImgSource(reader.result);
    reader.readAsDataURL(file);
  });

  function setImg2ImgSource(dataUrl) {
    state.img2imgDataUrl = dataUrl;
    $("img2imgPreviewBox").innerHTML = "";
    const img = document.createElement("img");
    img.src = dataUrl;
    $("img2imgPreviewBox").appendChild(img);
  }

  // --- INPAINTING CANVAS EDITOR (Mouse + Touch PointerEvents) ---
  const baseCanvas = $("baseCanvas");
  const baseCtx = baseCanvas.getContext("2d");
  const maskCanvas = $("maskCanvas");
  const maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });
  maskCanvas.style.opacity = String(state.maskOpacity);

  $("inpaintFileInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadInpaintImage(reader.result);
    reader.readAsDataURL(file);
  });

  function loadInpaintImage(dataUrl) {
    const img = new Image();
    img.onload = () => {
      // Snap dimensions to multiples of 64 (or keep original up to 1536)
      let w = img.naturalWidth;
      let h = img.naturalHeight;
      const maxDim = 1536;
      if (w > maxDim || h > maxDim) {
        const ratio = Math.min(maxDim / w, maxDim / h);
        w = Math.round(w * ratio);
        h = Math.round(h * ratio);
      }
      w = Math.max(64, Math.round(w / 8) * 8);
      h = Math.max(64, Math.round(h / 8) * 8);

      baseCanvas.width = w;
      baseCanvas.height = h;
      maskCanvas.width = w;
      maskCanvas.height = h;
      baseCtx.clearRect(0, 0, w, h);
      baseCtx.drawImage(img, 0, 0, w, h);
      maskCtx.clearRect(0, 0, w, h);

      state.inpaintLoaded = true;
      state.undoStack = [];
      state.redoStack = [];
      pushUndoSnapshot();

      $("inpaintEmpty").classList.add("hidden");
      $("canvasStack").classList.remove("hidden");
      $("inpaintDims").textContent = `${w} × ${h} px`;
      $("widthInput").value = String(w);
      $("heightInput").value = String(h);
    };
    img.src = dataUrl;
  }

  function pushUndoSnapshot() {
    if (!state.inpaintLoaded) return;
    state.undoStack.push(maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height));
    if (state.undoStack.length > 30) state.undoStack.shift();
    state.redoStack = [];
  }

  function getCanvasPoint(evt) {
    const rect = maskCanvas.getBoundingClientRect();
    const scaleX = maskCanvas.width / rect.width;
    const scaleY = maskCanvas.height / rect.height;
    return {
      x: (evt.clientX - rect.left) * scaleX,
      y: (evt.clientY - rect.top) * scaleY
    };
  }

  function drawStroke(from, to) {
    maskCtx.save();
    maskCtx.lineCap = "round";
    maskCtx.lineJoin = "round";
    maskCtx.lineWidth = state.brushSize;
    if (state.inpaintTool === "eraser") {
      maskCtx.globalCompositeOperation = "destination-out";
      maskCtx.strokeStyle = "rgba(0,0,0,1)";
    } else {
      maskCtx.globalCompositeOperation = "source-over";
      maskCtx.strokeStyle = state.maskColor;
    }
    maskCtx.beginPath();
    maskCtx.moveTo(from.x, from.y);
    maskCtx.lineTo(to.x, to.y);
    maskCtx.stroke();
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

  const endStroke = (e) => {
    if (!state.drawing) return;
    state.drawing = false;
    state.lastPt = null;
    pushUndoSnapshot();
  };
  maskCanvas.addEventListener("pointerup", endStroke);
  maskCanvas.addEventListener("pointercancel", endStroke);

  $("toolBrush").addEventListener("click", () => {
    state.inpaintTool = "brush";
    $("toolBrush").classList.add("active-tool");
    $("toolEraser").classList.remove("active-tool");
  });
  $("toolEraser").addEventListener("click", () => {
    state.inpaintTool = "eraser";
    $("toolEraser").classList.add("active-tool");
    $("toolBrush").classList.remove("active-tool");
  });
  $("btnMaskUndo").addEventListener("click", () => {
    if (state.undoStack.length <= 1) return;
    const cur = state.undoStack.pop();
    state.redoStack.push(cur);
    const prev = state.undoStack[state.undoStack.length - 1];
    maskCtx.putImageData(prev, 0, 0);
  });
  $("btnMaskRedo").addEventListener("click", () => {
    if (state.redoStack.length === 0) return;
    const next = state.redoStack.pop();
    state.undoStack.push(next);
    maskCtx.putImageData(next, 0, 0);
  });
  $("btnMaskClear").addEventListener("click", () => {
    if (!state.inpaintLoaded) return;
    maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    pushUndoSnapshot();
  });
  $("btnMaskInvert").addEventListener("click", () => {
    if (!state.inpaintLoaded) return;
    const imgData = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
    const d = imgData.data;
    const rgb = hexToRgb(state.maskColor);
    for (let i = 0; i < d.length; i += 4) {
      const painted = d[i + 3] > 20;
      if (painted) {
        d[i + 3] = 0;
      } else {
        d[i] = rgb.r; d[i + 1] = rgb.g; d[i + 2] = rgb.b; d[i + 3] = 255;
      }
    }
    maskCtx.putImageData(imgData, 0, 0);
    pushUndoSnapshot();
  });

  document.querySelectorAll(".swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      document.querySelectorAll(".swatch").forEach((s) => s.classList.remove("active"));
      sw.classList.add("active");
      state.maskColor = sw.dataset.color;
      recolorExistingMask(state.maskColor);
    });
  });

  function hexToRgb(hex) {
    const v = hex.replace("#", "");
    return {
      r: parseInt(v.substring(0, 2), 16),
      g: parseInt(v.substring(2, 4), 16),
      b: parseInt(v.substring(4, 6), 16)
    };
  }

  function recolorExistingMask(hex) {
    if (!state.inpaintLoaded) return;
    const rgb = hexToRgb(hex);
    const imgData = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0) {
        d[i] = rgb.r; d[i + 1] = rgb.g; d[i + 2] = rgb.b;
      }
    }
    maskCtx.putImageData(imgData, 0, 0);
  }

  // Export exact white-on-black mask PNG (with optional Gaussian feather blur) for sd-server
  function exportBinaryMaskDataUrl() {
    const w = maskCanvas.width;
    const h = maskCanvas.height;
    const raw = document.createElement("canvas");
    raw.width = w; raw.height = h;
    const rctx = raw.getContext("2d");
    const src = maskCtx.getImageData(0, 0, w, h);
    const out = rctx.createImageData(w, h);
    for (let i = 0; i < src.data.length; i += 4) {
      const a = src.data[i + 3];
      const v = a > 10 ? 255 : 0;
      out.data[i] = v; out.data[i + 1] = v; out.data[i + 2] = v; out.data[i + 3] = 255;
    }
    rctx.putImageData(out, 0, 0);

    const finalC = document.createElement("canvas");
    finalC.width = w; finalC.height = h;
    const fctx = finalC.getContext("2d");
    fctx.fillStyle = "#000000";
    fctx.fillRect(0, 0, w, h);
    if (state.maskFeather > 0) {
      fctx.filter = `blur(${state.maskFeather}px)`;
    }
    fctx.drawImage(raw, 0, 0);
    return finalC.toDataURL("image/png");
  }

  // --- Generation & Progress Polling ---
  function showError(msg) {
    $("errorBanner").textContent = msg;
    $("errorBanner").classList.remove("hidden");
  }
  function hideError() {
    $("errorBanner").classList.add("hidden");
  }

  let progressTimer = null;
  function startProgressPoll() {
    $("progressWrap").classList.remove("hidden");
    $("progressFill").style.width = "5%";
    $("progressPct").textContent = "0%";
    $("progressText").textContent = "Sampling...";
    progressTimer = setInterval(async () => {
      try {
        const res = await fetch("/api/sd/sdapi/v1/progress");
        if (!res.ok) return;
        const p = await res.json();
        const pct = Math.min(100, Math.round((p.progress || 0) * 100));
        $("progressFill").style.width = pct + "%";
        $("progressPct").textContent = pct + "%";
        if (p.state && p.state.sampling_steps > 0) {
          $("progressText").textContent = `Step ${p.state.sampling_step} / ${p.state.sampling_steps}`;
        }
        if (p.current_image) {
          $("resultPlaceholder").classList.add("hidden");
          $("resultImage").src = "data:image/jpeg;base64," + p.current_image;
          $("resultImage").classList.remove("hidden");
        }
      } catch (_) {}
    }, 600);
  }
  function stopProgressPoll() {
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = null;
    $("progressWrap").classList.add("hidden");
  }

  $("btnGenerate").addEventListener("click", async () => {
    if (state.generating) return;
    hideError();

    const prompt = $("promptInput").value.trim();
    if (!prompt) { showError("Enter a prompt first."); return; }

    let endpoint = "/api/sd/sdapi/v1/txt2img";
    const payload = {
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

    if (state.tab === "img2img") {
      if (!state.img2imgDataUrl) { showError("Load a source image for Img2Img first."); return; }
      endpoint = "/api/sd/sdapi/v1/img2img";
      payload.init_images = [state.img2imgDataUrl];
      payload.denoising_strength = Number($("img2imgDenoise").value);
    } else if (state.tab === "inpaint") {
      if (!state.inpaintLoaded) { showError("Load an image into the Inpaint editor first."); return; }
      endpoint = "/api/sd/sdapi/v1/img2img";
      payload.init_images = [baseCanvas.toDataURL("image/png")];
      payload.mask = exportBinaryMaskDataUrl();
      payload.denoising_strength = Number($("inpaintDenoise").value);
      payload.inpainting_mask_invert = $("inpaintInvertFlag").checked ? 1 : 0;
      payload.width = baseCanvas.width;
      payload.height = baseCanvas.height;
    }

    state.generating = true;
    $("btnGenerate").disabled = true;
    startProgressPoll();

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Generation failed (is the engine started with a model?)");
      if (!data.images || !data.images.length) throw new Error("No image returned from sd-server.");

      const dataUrl = "data:image/png;base64," + data.images[0];
      state.lastOutputDataUrl = dataUrl;
      $("resultPlaceholder").classList.add("hidden");
      $("resultImage").src = dataUrl;
      $("resultImage").classList.remove("hidden");
      $("btnSendInpaint").disabled = false;
      $("btnSendImg2Img").disabled = false;
      $("btnDownloadOut").disabled = false;

      // Save to local outputs folder
      fetch("/api/outputs/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: data.images[0], prompt, mode: state.tab })
      }).catch(() => {});
    } catch (err) {
      showError(err.message);
    } finally {
      state.generating = false;
      $("btnGenerate").disabled = false;
      stopProgressPoll();
    }
  });

  // --- Output Actions ---
  $("btnSendInpaint").addEventListener("click", () => {
    if (!state.lastOutputDataUrl) return;
    loadInpaintImage(state.lastOutputDataUrl);
    switchTab("inpaint");
  });
  $("btnSendImg2Img").addEventListener("click", () => {
    if (!state.lastOutputDataUrl) return;
    setImg2ImgSource(state.lastOutputDataUrl);
    switchTab("img2img");
  });
  $("btnDownloadOut").addEventListener("click", () => {
    if (!state.lastOutputDataUrl) return;
    if (window.AndroidBridge && typeof window.AndroidBridge.saveImageToGallery === "function") {
      window.AndroidBridge.saveImageToGallery(state.lastOutputDataUrl);
      return;
    }
    const a = document.createElement("a");
    a.href = state.lastOutputDataUrl;
    a.download = "localgen-" + Date.now() + ".png";
    a.click();
  });

  // --- Gallery ---
  async function refreshGallery() {
    try {
      const res = await fetch("/api/outputs");
      const data = await res.json();
      const grid = $("galleryGrid");
      grid.innerHTML = "";
      const items = data.files || [];
      if (!items.length) {
        grid.innerHTML = '<p class="muted">No saved images yet.</p>';
        return;
      }
      items.forEach((item) => {
        const card = document.createElement("div");
        card.className = "gallery-item";
        const url = "/api/outputs/file/" + encodeURIComponent(item.name);
        card.innerHTML = `
          <img src="${url}" alt="${item.name}" loading="lazy" />
          <div class="gallery-item-bar">
            <button class="btn btn-sm" data-act="inpaint">Inpaint</button>
            <button class="btn btn-sm" data-act="img2img">Img2Img</button>
          </div>
        `;
        card.querySelector('[data-act="inpaint"]').addEventListener("click", () => {
          loadInpaintImage(url);
          switchTab("inpaint");
        });
        card.querySelector('[data-act="img2img"]').addEventListener("click", () => {
          setImg2ImgSource(url);
          switchTab("img2img");
        });
        card.querySelector("img").addEventListener("click", () => {
          state.lastOutputDataUrl = url;
          $("resultPlaceholder").classList.add("hidden");
          $("resultImage").src = url;
          $("resultImage").classList.remove("hidden");
          $("btnSendInpaint").disabled = false;
          $("btnSendImg2Img").disabled = false;
          $("btnDownloadOut").disabled = false;
          switchTab("txt2img");
        });
        grid.appendChild(card);
      });
    } catch (_) {}
  }
  $("btnRefreshGallery").addEventListener("click", refreshGallery);

  // --- Init ---
  loadHardware();
  refreshModels();
  refreshEngineStatus();
  setInterval(refreshEngineStatus, 4000);
})();
