# LocalGen Studio

**Unified, MIT-licensed local AI image generation & inpainting app** for **Android (APK)** and **Windows 11 (EXE)** powered by [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp).

- **Same dark-mode UI & workflow** on Android phones and Windows 11 PCs.
- **Full interactive Inpainting Canvas** (mouse & touch): brush, eraser, undo/redo stack, clear, invert, overlay color/opacity, mask feather blur, denoise strength, and one-click *Send to Inpaint* from any generated image or gallery item.
- **Zero artificial NSFW filter** — runs 100% locally with your own `.safetensors`, `.ckpt`, or `.gguf` weights (Illustrious XL, NoobAI XL, Animagine XL 4.0, SDXL, Anima, SD 1.5).
- **Hardware-Adaptive Tiers**:
  - **Android Lite (4–6 GB RAM):** SD 1.5 (512x512), `--vae-tiling`, `--clip-on-cpu`, `--vae-on-cpu`, `--mmap`.
  - **Android Balanced (6–8 GB RAM):** SD 1.5 + Q4 GGUF SDXL, Vulkan GPU + CPU offloading.
  - **Android High-Spec (12+ GB RAM):** Full SDXL / Illustrious / NoobAI / Animagine XL & Anima on Vulkan GPU + CPU fallback.
  - **Windows 11 Combined RAM + VRAM Mode:** Works across **NVIDIA, AMD, and Intel** GPUs via Vulkan (plus optional CUDA/CPU), tapping system RAM + GPU VRAM simultaneously (`--offload-to-cpu`, `--params-backend cpu`, `--max-vram`, `--max-ram`, `--segmented-compute`, `--vae-tiling`).

## Downloads

Grab the precompiled binaries from the [Releases](https://github.com/ComikZero/localgen-studio/releases) page:
- **Android 9+ (ARM64):** `LocalGenStudio-Android-arm64.apk` (includes Vulkan GPU + CPU OpenMP `sd-server`)
- **Windows 11 (x64 Portable):** `LocalGenStudio-Windows11-x64.zip` (includes `LocalGenStudio.exe` + Vulkan & CPU `sd-server.exe` backends)

## Quick Start

### Android
1. Download and install `LocalGenStudio-Android-arm64.apk` (enable *Install unknown apps* if prompted).
2. Tap the status button (top right) to open **Models & Engine**, then tap **Import Model** to pick any `.safetensors`, `.ckpt`, or `.gguf` file from your phone storage (or copy models into `Android/data/com.comikzero.localgen/files/models/` or `Documents/LocalGen/models/`).
3. Your phone's RAM tier is auto-selected on launch. Tap **Start Engine**, then generate or inpaint!

### Windows 11
1. Extract `LocalGenStudio-Windows11-x64.zip` anywhere on your PC.
2. Drop your `.safetensors`, `.ckpt`, or `.gguf` models into the `models/` folder.
3. Double-click `LocalGenStudio.exe`.
4. Open **Models & Engine** (status button, top right), select your model, pick **Win11 Combined RAM+VRAM** (or **Max Speed VRAM-Only**), and click **Start Engine**.

## Project Structure
- `shared-ui/` — Shared HTML5/CSS/JS studio interface & touch/mouse inpainting canvas
- `windows/` — Native Go Windows 11 desktop launcher, hardware detector, `sd-server.exe` process manager & reverse proxy
- `android/` — Native Android WebView + local HTTP server + SAF model importer + `libsd_server.so` runner (`build-apk.sh`)

## License
MIT License — see [LICENSE](LICENSE). Bundled `stable-diffusion.cpp` binaries are MIT-licensed.

## v1.1.0 UI
Simplified layout: three tabs (**Create**, **Inpaint**, **Gallery**), with models, engine start/stop and performance profiles in a **Models & Engine** panel opened from the status button at the top right. Advanced options are collapsed by default.
