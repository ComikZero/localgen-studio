(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);

  const QUALITY_TAGS = {
    anime: {
      pos: "masterpiece, best quality, very aesthetic, absurdres, ",
      neg: "lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, jpeg artifacts, signature, watermark, blurry"
    },
    photo: {
      pos: "photorealistic, raw photo, 8k uhd, dslr, soft lighting, high quality, ",
      neg: "cartoon, anime, 3d render, illustration, blurry, lowres, watermark, distorted"
    }
  };

  const TIER_PRESETS = {
    "android-lite": { backend: "cpu", paramsBackend: "cpu", segmented: "on", offloadCpu: true, vaeTiling: true, clipOnCpu: true, vaeOnCpu: true, mmap: true, maxVram: 0, maxRam: 3 },
    "android-balanced": { backend: "vulkan", paramsBackend: "cpu", segmented: "auto", offloadCpu: true, vaeTiling: true, clipOnCpu: true, vaeOnCpu: true, mmap: true, maxVram: 0, maxRam: 5 },
    "android-high": { backend: "vulkan", paramsBackend: "", segmented: "auto", offloadCpu: true, vaeTiling: true, clipOnCpu: false, vaeOnCpu: false, mmap: true, maxVram: 0, maxRam: 0 },
    "win-vram": { backend: "vulkan", paramsBackend: "", segmented: "auto", offloadCpu: false, vaeTiling: false, clipOnCpu: false, vaeOnCpu: false, mmap: true, maxVram: 0, maxRam: 0 },
    "win-combined": { backend: "vulkan", paramsBackend: "cpu", segmented: "auto", offloadCpu: true, vaeTiling: true, clipOnCpu: false, vaeOnCpu: false, mmap: true, maxVram: 0, maxRam: 0 },
    "win-ultra-low-vram": { backend: "vulkan", paramsBackend: "cpu", segmented: "on", offloadCpu: true, vaeTiling: true, clipOnCpu: true, vaeOnCpu: true, mmap: true, maxVram: 4, maxRam: 0 }
  };

  // Smart resolution table per model family (SD1.5 vs SDXL)
  const RES_TABLE = {
    sd15: {
      small:  { landscape: [512, 384], portrait: [384, 512], square: [512, 512] },
      normal: { landscape: [768, 512], portrait: [512, 768], square: [512, 512] },
      large:  { landscape: [896, 640], portrait: [640, 896], square: [768, 768] }
    },
    sdxl: {
      small:  { landscape: [768, 512],  portrait: [512, 768],  square: [640, 640] },
      normal: { landscape: [1216, 832], portrait: [832, 1216], square: [1024, 1024] },
      large:  { landscape: [1408, 960], portrait: [960, 1408], square: [1152, 1152] }
    }
  };

  const state = {
    mode: "anime",
    qualityTags: true,
    orient: "portrait",
    resSize: "normal",
    batch: 1,
    models: [],
    selectedModel: "",
    tier: "win-combined",
    recommendedTier: "win-combined",
    isAndroid: false,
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

  function isSdxlModel(path) {
    const s = (path || "").toLowerCase();
    return /xl|illustrious|animagine|noob|ssd-1b|pony|flux/.test(s);
  }

  function getDimensions() {
    const fam = isSdxlModel(state.selectedModel) ? "sdxl" : "sd15";
    const [w, h] = RES_TABLE[fam][state.resSize][state.orient];
    return { w, h };
  }

  function updateResReadout() {
    const { w, h } = getDimensions();
    $("resReadout").textContent = w + " × " + h;
  }

  function updateSummaryStrip() {
    $("sumSteps").textContent = $("stepsInput").value;
    $("sumCfg").textContent = $("cfgInput").value;
    const seed = Number($("seedInput").value);
    $("sumSeed").textContent = (seed >= 0) ? String(seed) : "🎲";
    const sel = $("samplerSelect");
    $("sumSampler").textContent = sel.options[sel.selectedIndex].textContent;
  }

  function updateGenerateLabel() {
    const n = state.batch;
    $("btnGenerateText").textContent = n === 1 ? "Generate 1 Image" : ("Generate " + n + " Images");
  }

  // --- Prompt tabs & mode ---
  $("tabPrompt").addEventListener("click", () => {
    $("tabPrompt").classList.add("active");
    $("tabUndesired").classList.remove("active");
    $("promptInput").classList.remove("hidden");
    $("negPromptInput").classList.add("hidden");
  });
  $("tabUndesired").addEventListener("click", () => {
    $("tabUndesired").classList.add("active");
    $("tabPrompt").classList.remove("active");
    $("negPromptInput").classList.remove("hidden");
    $("promptInput").classList.add("hidden");
  });
  $("btnMode").addEventListener("click", () => {
    state.mode = state.mode === "anime" ? "photo" : "anime";
    $("modeLabel").textContent = state.mode === "anime" ? "★ Anime" : "📷 Photo";
  });
  $("btnQualityTags").addEventListener("click", () => {
    state.qualityTags = !state.qualityTags;
    $("qtagLabel").textContent = state.qualityTags ? "Standard" : "Off";
  });

  // --- Resolution, batch, sampler sheet ---
  $("resSizeSelect").addEventListener("change", () => { state.resSize = $("resSizeSelect").value; updateResReadout(); });
  document.querySelectorAll(".orient-btn").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".orient-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.orient = b.dataset.orient;
      updateResReadout();
    });
  });
  document.querySelectorAll(".batch-btn").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".batch-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.batch = Number(b.dataset.batch) || 1;
      updateGenerateLabel();
    });
  });
  $("btnToggleSamplerSheet").addEventListener("click", () => {
    const sh = $("samplerSheet");
    const open = sh.classList.toggle("hidden");
    $("sumArrow").textContent = open ? "▸" : "▾";
  });

  function bindRange(id, labelId, suffix, cb) {
    const el = $(id), out = $(labelId);
    const upd = () => { out.textContent = el.value + (suffix || ""); if (cb) cb(Number(el.value)); };
    el.addEventListener("input", upd);
    upd();
  }
  bindRange("stepsInput", "stepsVal", "", updateSummaryStrip);
  bindRange("cfgInput", "cfgVal", "", updateSummaryStrip);
  bindRange("img2imgDenoise", "img2imgDenoiseVal");
  bindRange("inpaintDenoise", "inpaintDenoiseVal");
  bindRange("brushSize", "brushSizeVal", "", (v) => { state.brushSize = v; });
  bindRange("maskFeather", "maskFeatherVal", "", (v) => { state.maskFeather = v; });
  bindRange("maskOpacity", "maskOpacityVal", "%", (v) => { state.maskOpacity = v / 100; $("maskCanvas").style.opacity = String(state.maskOpacity); });
  bindRange("maxVramInput", "maxVramVal");
  bindRange("maxRamInput", "maxRamVal");
  $("samplerSelect").addEventListener("change", updateSummaryStrip);
  $("seedInput").addEventListener("input", updateSummaryStrip);

  // --- Drawers ---
  function closeDrawers() {
    $("historyDrawer").classList.add("hidden");
    $("menuDrawer").classList.add("hidden");
    $("backdrop").classList.add("hidden");
  }
  $("btnHistory").addEventListener("click", () => {
    closeDrawers();
    $("historyDrawer").classList.remove("hidden");
    $("backdrop").classList.remove("hidden");
    refreshGallery();
  });
  $("btnMenu").addEventListener("click", () => {
    closeDrawers();
    $("menuDrawer").classList.remove("hidden");
    $("backdrop").classList.remove("hidden");
    pollLogsOnce();
  });
  $("btnCloseHistory").addEventListener("click", closeDrawers);
  $("btnCloseMenu").addEventListener("click", closeDrawers);
  $("backdrop").addEventListener("click", closeDrawers);

  // --- Hardware & automatic backend config ---
  function applyTier(tierKey) {
    const p = TIER_PRESETS[tierKey];
    if (!p) return;
    state.tier = tierKey;
    $("backendSelect").value = p.backend;
    $("paramsBackendSelect").value = p.paramsBackend;
    $("flagOffloadCpu").checked = p.offloadCpu;
    $("flagVaeTiling").checked = p.vaeTiling;
    $("flagClipCpu").checked = p.clipOnCpu;
    $("flagVaeCpu").checked = p.vaeOnCpu;
    $("flagMmap").checked = p.mmap;
    $("maxVramInput").value = String(p.maxVram); $("maxVramVal").textContent = String(p.maxVram);
    $("maxRamInput").value = String(p.maxRam); $("maxRamVal").textContent = String(p.maxRam);
  }
  $("tierSelect").addEventListener("change", () => {
    const v = $("tierSelect").value;
    applyTier(v === "auto" ? state.recommendedTier : v);
    if (state.selectedModel) warmUpBackend(state.selectedModel);
  });

  function buildEngineConfig(modelPath) {
    return {
      tier: state.tier,
      modelPath,
      vaePath: $("vaePathInput").value.trim(),
      loraDir: $("loraDirInput").value.trim(),
      backend: $("backendSelect").value,
      paramsBackend: $("paramsBackendSelect").value,
      segmentedCompute: "auto",
      maxVram: Number($("maxVramInput").value) || 0,
      maxRam: Number($("maxRamInput").value) || 0,
      threads: 0,
      offloadToCpu: $("flagOffloadCpu").checked,
      vaeTiling: $("flagVaeTiling").checked,
      clipOnCpu: $("flagClipCpu").checked,
      vaeOnCpu: $("flagVaeCpu").checked,
      mmap: $("flagMmap").checked
    };
  }

  async function loadHardware() {
    try {
      const hw = await (await fetch("/api/hardware")).json();
      state.isAndroid = !!hw.isAndroid;
      state.recommendedTier = (hw.recommendedTier && TIER_PRESETS[hw.recommendedTier]) ? hw.recommendedTier : "win-combined";
      const ramGb = (hw.totalRamMB / 1024).toFixed(1);
      const gpu = hw.gpuName ? " · " + hw.gpuName : "";
      $("hwDetailsText").textContent = hw.platform + " · " + ramGb + " GB RAM" + gpu;
      if (hw.modelsDir) $("modelsDirHint").textContent = "Models folder: " + hw.modelsDir;
      applyTier(state.recommendedTier);
    } catch (_) {
      applyTier("win-combined");
    }
  }

  // --- Silent Auto-Start & Ensure Ready (NO ENGINE BUTTON!) ---
  async function warmUpBackend(modelPath) {
    if (!modelPath) return;
    try {
      const st = await (await fetch("/api/engine/status")).json();
      if (st.running && st.modelPath === modelPath) return;
      $("modelStatusHint").textContent = "Loading model...";
      await fetch("/api/engine/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildEngineConfig(modelPath))
      });
    } catch (_) {}
  }

  async function ensureBackendReady(onStatus) {
    if (!state.selectedModel) {
      throw new Error("No model installed yet. Tap a starter model below to download one, or import a .safetensors / .gguf file.");
    }
    let st = await (await fetch("/api/engine/status")).json();
    if (!st.running || st.modelPath !== state.selectedModel) {
      if (onStatus) onStatus("Loading model...");
      const startRes = await fetch("/api/engine/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildEngineConfig(state.selectedModel))
      });
      if (!startRes.ok) {
        const d = await startRes.json().catch(() => ({}));
        throw new Error(d.error || "Could not load model.");
      }
    }
    // Wait up to 90s for sd-server to finish binding port 8368
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      st = await (await fetch("/api/engine/status")).json();
      if (st.logs) $("engineLogs").textContent = st.logs;
      if (st.ready) {
        $("modelStatusHint").textContent = "";
        return;
      }
      if (!st.running && st.lastError) {
        throw new Error(st.lastError);
      }
      if (onStatus) onStatus("Loading model into memory...");
      await new Promise((r) => setTimeout(r, 700));
    }
    throw new Error("Timed out loading model. Check that the model file is valid and fits in device RAM.");
  }

  async function pollLogsOnce() {
    try {
      const st = await (await fetch("/api/engine/status")).json();
      if (st.logs) $("engineLogs").textContent = st.logs;
    } catch (_) {}
  }

  // --- Models & Starter Downloads ---
  function triggerImportModel() {
    if (window.AndroidBridge && typeof window.AndroidBridge.pickModelFile === "function") {
      window.AndroidBridge.pickModelFile();
      return;
    }
    fetch("/api/models/open-folder", { method: "POST" })
      .then(() => toast("Drop your .safetensors or .gguf file into the models folder."))
      .catch(() => toast("Drop your .safetensors or .gguf file into the models folder."));
  }
  $("btnImportModelWelcome").addEventListener("click", triggerImportModel);
  $("btnMenuImport").addEventListener("click", () => { closeDrawers(); triggerImportModel(); });
  $("btnMenuDownload").addEventListener("click", () => {
    closeDrawers();
    $("previewWrap").classList.add("hidden");
    $("welcomeWrap").classList.remove("hidden");
    $("welcomeWrap").scrollIntoView({ behavior: "smooth" });
  });
  window.__onAndroidModelPicked = (path) => {
    if (!path) return;
    state.selectedModel = path;
    refreshModels(path);
  };

  async function refreshModels(preferPath) {
    try {
      const data = await (await fetch("/api/models")).json();
      state.models = data.models || [];
      const sel = $("modelSelect");
      sel.innerHTML = "";

      if (state.models.length === 0) {
        const opt = document.createElement("option");
        opt.value = ""; opt.textContent = "No model yet — Get one";
        sel.appendChild(opt);
      } else {
        state.models.forEach((m) => {
          const opt = document.createElement("option");
          opt.value = m.path;
          opt.textContent = m.name.replace(/\.(safetensors|ckpt|gguf|bin)$/i, "");
          sel.appendChild(opt);
        });
      }

      const optDl = document.createElement("option");
      optDl.value = "__download__"; optDl.textContent = "+ Download Starter Model...";
      sel.appendChild(optDl);
      const optImp = document.createElement("option");
      optImp.value = "__import__"; optImp.textContent = "+ Import Model File...";
      sel.appendChild(optImp);

      const target = preferPath || state.selectedModel || (state.models[0] ? state.models[0].path : "");
      if (target && state.models.some((m) => m.path === target)) {
        state.selectedModel = target;
        sel.value = target;
        updateResReadout();
        warmUpBackend(target);
      } else if (state.models.length > 0) {
        state.selectedModel = state.models[0].path;
        sel.value = state.selectedModel;
        updateResReadout();
        warmUpBackend(state.selectedModel);
      } else {
        state.selectedModel = "";
        sel.value = "";
        updateResReadout();
      }
    } catch (_) {}
  }

  $("modelSelect").addEventListener("change", () => {
    const val = $("modelSelect").value;
    if (val === "__download__") {
      $("modelSelect").value = state.selectedModel;
      $("previewWrap").classList.add("hidden");
      $("welcomeWrap").classList.remove("hidden");
      $("welcomeWrap").scrollIntoView({ behavior: "smooth" });
      return;
    }
    if (val === "__import__") {
      $("modelSelect").value = state.selectedModel;
      triggerImportModel();
      return;
    }
    state.selectedModel = val;
    updateResReadout();
    if (val) warmUpBackend(val);
  });

  async function loadStarterModels() {
    try {
      const data = await (await fetch("/api/starter-models")).json();
      const list = $("starterList");
      list.innerHTML = "";
      (data.models || []).forEach((m) => {
        const card = document.createElement("div");
        card.className = "starter-card";
        card.innerHTML =
          '<div class="starter-meta">' +
            '<div class="starter-title"><span></span><span class="starter-badge"></span></div>' +
            '<div class="starter-desc"></div>' +
          '</div>' +
          '<button class="btn-dl" type="button">Download</button>';
        card.querySelector(".starter-title span:first-child").textContent = m.name;
        card.querySelector(".starter-badge").textContent = m.size + " · " + m.badge;
        card.querySelector(".starter-desc").textContent = m.desc;
        card.querySelector(".btn-dl").addEventListener("click", () => startDownload(m));
        list.appendChild(card);
      });
    } catch (_) {}
  }

  let dlPoll = null;
  async function startDownload(m) {
    try {
      const res = await fetch("/api/models/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: m.url, filename: m.filename })
      });
      if (!res.ok) throw new Error("Failed to start download");
      $("dlProgressBox").classList.remove("hidden");
      $("dlProgressName").textContent = "Downloading " + m.name + "...";
      pollDownload();
    } catch (err) {
      toast(err.message);
    }
  }

  function pollDownload() {
    if (dlPoll) clearInterval(dlPoll);
    dlPoll = setInterval(async () => {
      try {
        const st = await (await fetch("/api/models/download/status")).json();
        if (st.active) {
          $("dlProgressBox").classList.remove("hidden");
          $("dlProgressName").textContent = "Downloading " + st.filename;
          $("dlProgressPct").textContent = st.percent + "%";
          $("dlProgressFill").style.width = st.percent + "%";
          const got = (st.downloadedBytes / (1024 * 1024)).toFixed(0);
          const tot = st.totalBytes > 0 ? (st.totalBytes / (1024 * 1024)).toFixed(0) + " MB" : "...";
          $("dlProgressBytes").textContent = got + " / " + tot;
          return;
        }
        clearInterval(dlPoll);
        dlPoll = null;
        $("dlProgressBox").classList.add("hidden");
        if (st.error) {
          toast("Download error: " + st.error);
        } else if (st.donePath) {
          toast("Model ready!");
          await refreshModels(st.donePath);
        }
      } catch (_) {}
    }, 800);
  }
  $("btnCancelDownload").addEventListener("click", () => {
    fetch("/api/models/download/cancel", { method: "POST" }).catch(() => {});
  });

  // --- Image2Image ---
  function readFile(file, cb) {
    const r = new FileReader();
    r.onload = () => cb(r.result);
    r.readAsDataURL(file);
  }
  $("img2imgFileInput").addEventListener("change", (e) => {
    if (e.target.files[0]) readFile(e.target.files[0], setImg2ImgSource);
    e.target.value = "";
  });
  function setImg2ImgSource(src) {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0);
      state.img2imgDataUrl = c.toDataURL("image/png");
      $("img2imgThumb").src = state.img2imgDataUrl;
      $("img2imgActive").classList.remove("hidden");
    };
    img.src = src;
  }
  $("btnClearImg2Img").addEventListener("click", () => {
    state.img2imgDataUrl = null;
    $("img2imgActive").classList.add("hidden");
  });

  // --- Inpaint Modal & Canvas ---
  const baseCanvas = $("baseCanvas");
  const baseCtx = baseCanvas.getContext("2d");
  const maskCanvas = $("maskCanvas");
  const maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });
  maskCanvas.style.opacity = String(state.maskOpacity);

  function openInpaintModal(src) {
    $("inpaintModal").classList.remove("hidden");
    $("inpaintErrorBanner").classList.add("hidden");
    if (src) loadInpaintImage(src);
    if (!$("inpaintPromptInput").value && $("promptInput").value) {
      $("inpaintPromptInput").value = $("promptInput").value;
    }
  }
  $("btnOpenInpaint").addEventListener("click", () => openInpaintModal(state.lastOutputDataUrl));
  $("btnCloseInpaint").addEventListener("click", () => $("inpaintModal").classList.add("hidden"));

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
    };
    img.src = src;
  }

  function pushUndoSnapshot() {
    if (!state.inpaintLoaded) return;
    state.undoStack.push(maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height));
    if (state.undoStack.length > 30) state.undoStack.shift();
    state.redoStack = [];
  }
  function getPt(e) {
    const r = maskCanvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (maskCanvas.width / r.width), y: (e.clientY - r.top) * (maskCanvas.height / r.height) };
  }
  function drawStroke(a, b) {
    maskCtx.save();
    maskCtx.lineCap = "round"; maskCtx.lineJoin = "round"; maskCtx.lineWidth = state.brushSize;
    if (state.inpaintTool === "eraser") {
      maskCtx.globalCompositeOperation = "destination-out";
      maskCtx.strokeStyle = "rgba(0,0,0,1)";
    } else {
      maskCtx.globalCompositeOperation = "source-over";
      maskCtx.strokeStyle = state.maskColor;
    }
    maskCtx.beginPath(); maskCtx.moveTo(a.x, a.y); maskCtx.lineTo(b.x, b.y); maskCtx.stroke();
    maskCtx.restore();
  }
  maskCanvas.addEventListener("pointerdown", (e) => {
    if (!state.inpaintLoaded) return;
    e.preventDefault();
    maskCanvas.setPointerCapture(e.pointerId);
    state.drawing = true;
    const pt = getPt(e); state.lastPt = pt;
    drawStroke(pt, { x: pt.x + 0.1, y: pt.y + 0.1 });
  });
  maskCanvas.addEventListener("pointermove", (e) => {
    if (!state.drawing) return;
    e.preventDefault();
    const pt = getPt(e); drawStroke(state.lastPt, pt); state.lastPt = pt;
  });
  const endStroke = () => { if (!state.drawing) return; state.drawing = false; state.lastPt = null; pushUndoSnapshot(); };
  maskCanvas.addEventListener("pointerup", endStroke);
  maskCanvas.addEventListener("pointercancel", endStroke);

  $("toolBrush").addEventListener("click", () => { state.inpaintTool = "brush"; $("toolBrush").classList.add("active-pill"); $("toolEraser").classList.remove("active-pill"); });
  $("toolEraser").addEventListener("click", () => { state.inpaintTool = "eraser"; $("toolEraser").classList.add("active-pill"); $("toolBrush").classList.remove("active-pill"); });
  $("btnMaskMore").addEventListener("click", () => {
    const p = $("maskMorePanel"); p.classList.toggle("hidden");
    $("btnMaskMore").classList.toggle("active-pill", !p.classList.contains("hidden"));
  });
  $("btnMaskUndo").addEventListener("click", () => {
    if (state.undoStack.length <= 1) return;
    state.redoStack.push(state.undoStack.pop());
    maskCtx.putImageData(state.undoStack[state.undoStack.length - 1], 0, 0);
  });
  $("btnMaskRedo").addEventListener("click", () => {
    if (!state.redoStack.length) return;
    const next = state.redoStack.pop(); state.undoStack.push(next);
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
    maskCtx.putImageData(imgData, 0, 0); pushUndoSnapshot();
  });
  document.querySelectorAll(".swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      document.querySelectorAll(".swatch").forEach((s) => s.classList.remove("active"));
      sw.classList.add("active");
      state.maskColor = sw.dataset.color;
      if (!state.inpaintLoaded) return;
      const rgb = hexToRgb(state.maskColor), imgData = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height), d = imgData.data;
      for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 0) { d[i] = rgb.r; d[i + 1] = rgb.g; d[i + 2] = rgb.b; } }
      maskCtx.putImageData(imgData, 0, 0);
    });
  });

  function exportBinaryMaskDataUrl() {
    const w = maskCanvas.width, h = maskCanvas.height;
    const raw = document.createElement("canvas"); raw.width = w; raw.height = h;
    const rctx = raw.getContext("2d"), src = maskCtx.getImageData(0, 0, w, h), out = rctx.createImageData(w, h);
    for (let i = 0; i < src.data.length; i += 4) {
      const v = src.data[i + 3] > 10 ? 255 : 0;
      out.data[i] = v; out.data[i + 1] = v; out.data[i + 2] = v; out.data[i + 3] = 255;
    }
    rctx.putImageData(out, 0, 0);
    const fin = document.createElement("canvas"); fin.width = w; fin.height = h;
    const fctx = fin.getContext("2d");
    fctx.fillStyle = "#000000"; fctx.fillRect(0, 0, w, h);
    if (state.maskFeather > 0) fctx.filter = "blur(" + state.maskFeather + "px)";
    fctx.drawImage(raw, 0, 0);
    return fin.toDataURL("image/png");
  }

  // --- Generation ---
  function showResult(src) {
    state.lastOutputDataUrl = src;
    $("resultImage").src = src;
    $("welcomeWrap").classList.add("hidden");
    $("previewWrap").classList.remove("hidden");
  }

  function buildFinalPrompt(rawPrompt) {
    const qt = QUALITY_TAGS[state.mode];
    const pos = (state.qualityTags && qt && !rawPrompt.toLowerCase().includes("masterpiece")) ? (qt.pos + rawPrompt) : rawPrompt;
    let neg = $("negPromptInput").value.trim();
    if (!neg && state.qualityTags && qt) neg = qt.neg;
    return { pos, neg };
  }

  let progressTimer = null;
  function startProgressPoll() {
    $("genProgressCard").classList.remove("hidden");
    $("progressFill").style.width = "6%";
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
        if (p.current_image) showResult("data:image/jpeg;base64," + p.current_image);
      } catch (_) {}
    }, 600);
  }
  function stopProgressPoll() {
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = null;
    $("genProgressCard").classList.add("hidden");
  }

  async function sendGenRequest(endpoint, payload, mode) {
    const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Generation failed.");
    if (!data.images || !data.images.length) throw new Error("No image returned.");
    for (const b64 of data.images) {
      fetch("/api/outputs/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: b64, mode }) }).catch(() => {});
    }
    return "data:image/png;base64," + data.images[0];
  }

  $("btnGenerate").addEventListener("click", async () => {
    if (state.generating) return;
    $("errorBanner").classList.add("hidden");
    const rawPrompt = $("promptInput").value.trim();
    if (!rawPrompt) {
      $("errorBanner").textContent = "Enter a prompt first.";
      $("errorBanner").classList.remove("hidden");
      return;
    }

    state.generating = true;
    $("btnGenerate").disabled = true;
    $("genProgressCard").classList.remove("hidden");
    $("progressText").textContent = "Loading model...";
    $("progressPct").textContent = "";
    $("progressFill").style.width = "10%";

    try {
      await ensureBackendReady((msg) => { $("progressText").textContent = msg; });
      const { pos, neg } = buildFinalPrompt(rawPrompt);
      const { w, h } = getDimensions();
      const payload = {
        prompt: pos,
        negative_prompt: neg,
        width: w,
        height: h,
        steps: Number($("stepsInput").value) || 23,
        cfg_scale: Number($("cfgInput").value) || 7,
        sampler_name: $("samplerSelect").value,
        scheduler: $("schedulerSelect").value,
        seed: Number($("seedInput").value),
        clip_skip: Number($("clipSkipInput").value) || 2,
        batch_size: state.batch
      };
      let endpoint = "/api/sd/sdapi/v1/txt2img";
      let mode = "txt2img";
      if (state.img2imgDataUrl) {
        endpoint = "/api/sd/sdapi/v1/img2img";
        mode = "img2img";
        payload.init_images = [state.img2imgDataUrl];
        payload.denoising_strength = Number($("img2imgDenoise").value);
      }
      startProgressPoll();
      const out = await sendGenRequest(endpoint, payload, mode);
      showResult(out);
      if (window.innerWidth <= 860) $("previewWrap").scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      $("errorBanner").textContent = err.message;
      $("errorBanner").classList.remove("hidden");
      if (!state.selectedModel && window.innerWidth <= 860) $("welcomeWrap").scrollIntoView({ behavior: "smooth" });
    } finally {
      state.generating = false;
      $("btnGenerate").disabled = false;
      stopProgressPoll();
    }
  });

  $("btnRunInpaint").addEventListener("click", async () => {
    if (state.generating) return;
    $("inpaintErrorBanner").classList.add("hidden");
    if (!state.inpaintLoaded) {
      $("inpaintErrorBanner").textContent = "Load an image first.";
      $("inpaintErrorBanner").classList.remove("hidden");
      return;
    }
    const rawPrompt = $("inpaintPromptInput").value.trim() || $("promptInput").value.trim();
    if (!rawPrompt) {
      $("inpaintErrorBanner").textContent = "Describe what should appear in the painted area.";
      $("inpaintErrorBanner").classList.remove("hidden");
      return;
    }
    state.generating = true;
    $("btnRunInpaint").disabled = true;
    $("btnRunInpaint").textContent = "Loading & Inpainting...";
    try {
      await ensureBackendReady((msg) => { $("btnRunInpaint").textContent = msg; });
      $("btnRunInpaint").textContent = "Inpainting...";
      const { pos, neg } = buildFinalPrompt(rawPrompt);
      const payload = {
        prompt: pos,
        negative_prompt: neg,
        width: baseCanvas.width,
        height: baseCanvas.height,
        steps: Number($("stepsInput").value) || 23,
        cfg_scale: Number($("cfgInput").value) || 7,
        sampler_name: $("samplerSelect").value,
        scheduler: $("schedulerSelect").value,
        seed: Number($("seedInput").value),
        clip_skip: Number($("clipSkipInput").value) || 2,
        batch_size: 1,
        init_images: [baseCanvas.toDataURL("image/png")],
        mask: exportBinaryMaskDataUrl(),
        denoising_strength: Number($("inpaintDenoise").value),
        inpainting_mask_invert: $("inpaintInvertFlag").checked ? 1 : 0
      };
      const out = await sendGenRequest("/api/sd/sdapi/v1/img2img", payload, "inpaint");
      showResult(out);
      $("inpaintModal").classList.add("hidden");
    } catch (err) {
      $("inpaintErrorBanner").textContent = err.message;
      $("inpaintErrorBanner").classList.remove("hidden");
    } finally {
      state.generating = false;
      $("btnRunInpaint").disabled = false;
      $("btnRunInpaint").textContent = "Inpaint Image";
    }
  });

  // --- Preview actions ---
  $("btnSendInpaint").addEventListener("click", () => { if (state.lastOutputDataUrl) openInpaintModal(state.lastOutputDataUrl); });
  $("btnSendImg2Img").addEventListener("click", () => { if (state.lastOutputDataUrl) { setImg2ImgSource(state.lastOutputDataUrl); toast("Loaded into Image2Image"); } });
  $("btnSaveOut").addEventListener("click", () => {
    const src = state.lastOutputDataUrl;
    if (!src) return;
    if (window.AndroidBridge && typeof window.AndroidBridge.saveImageToGallery === "function" && src.startsWith("data:")) {
      window.AndroidBridge.saveImageToGallery(src);
      return;
    }
    const a = document.createElement("a");
    a.href = src; a.download = "localgen-" + Date.now() + ".png"; a.click();
  });

  // --- History Gallery ---
  async function refreshGallery() {
    try {
      const data = await (await fetch("/api/outputs")).json();
      const grid = $("galleryGrid");
      grid.innerHTML = "";
      const files = data.files || [];
      if (!files.length) { grid.innerHTML = '<p class="muted">No images generated yet.</p>'; return; }
      files.forEach((item) => {
        const card = document.createElement("div");
        card.className = "gallery-item";
        const url = "/api/outputs/file/" + encodeURIComponent(item.name);
        card.innerHTML = '<img alt="" loading="lazy" /><div class="gallery-bar"><button class="act-btn" data-a="inpaint" type="button">Inpaint</button><button class="act-btn" data-a="img2img" type="button">Img2Img</button></div>';
        card.querySelector("img").src = url;
        card.querySelector("img").addEventListener("click", () => { showResult(url); closeDrawers(); });
        card.querySelector('[data-a="inpaint"]').addEventListener("click", () => { closeDrawers(); openInpaintModal(url); });
        card.querySelector('[data-a="img2img"]').addEventListener("click", () => { setImg2ImgSource(url); closeDrawers(); toast("Loaded into Image2Image"); });
        grid.appendChild(card);
      });
    } catch (_) {}
  }

  // --- Init ---
  updateSummaryStrip();
  updateGenerateLabel();
  updateResReadout();
  loadHardware().then(() => refreshModels());
  loadStarterModels();
})();
