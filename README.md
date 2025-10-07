# PulseBar

A tiny, always-on-top desktop widget that shows live system-usage stats.  
Built with **Tauri (Rust)** for the native shell and **React + Tailwind CSS** for the UI.

<p align="center">
  <img src="./visual_assets/PulseBar_icon.ico" alt="PulseBar icon" width="96"/>
</p>

---

## Features

* **Always on top** — floats above all other windows.
* **Compact** — ~240 × 170 px frameless panel you can drag anywhere.
* **Transparent & rounded** — blends nicely with any desktop theme.
* **Live metrics** — polls a Tauri command every 3 s using real system data via `sysinfo`.
* **Position persistence** — remembers window position across sessions.
* **Made with love** — Rust, React, Tailwind, Vite.

## Requirements

| Tool | Version |
| ---- | ------- |
| [Rust toolchain](https://www.rust-lang.org/tools/install) | stable (`rustup default stable`) |
| [Node.js](https://nodejs.org) | ≥ 18 |
| [Tauri CLI](https://tauri.app/) | `cargo install tauri-cli` |

## Getting started

```bash
# 1. Clone & install JS deps
npm install

# 2. Run in development mode (hot-reload)
npm run tauri
```

Two processes will start:

1. **Vite** (frontend dev server) on <http://localhost:5173>
2. **Tauri dev** which launches the native window and proxies to Vite

Make a change in `src/` and the UI reloads instantly.

## Building a production bundle

```bash
npm run build        # builds the React UI
npm run tauri build  # creates a native installer/binary for your OS
```

The final artefacts live in `src-tauri/target/release/bundle/`.

## Folder structure

```
PulseBar/
├─ src/                # React front-end
│  ├─ App.tsx          # PulseBar widget
│  ├─ main.tsx         # React entry
│  └─ …
├─ src-tauri/          # Rust back-end
│  ├─ src/main.rs      # Tauri commands / main() entry
│  ├─ Cargo.toml       # Rust manifest
│  └─ tauri.conf.json  # Window + build settings
├─ public/             # Static assets (optional)
├─ vite.config.ts      # Vite + React plugin
└─ package.json        # NPM scripts & deps
```

## How it works

1. **get_metrics** — a Tauri **command** exposed from Rust:
   ```rust
   #[tauri::command]
   fn get_metrics() -> Metrics { /* … */ }
   ```
   It returns JSON like:
   ```json
   {
     "processes": [
       { "process": "Chrome", "pid": 123, "ram": "1.2 GB", "io": "25 MB/s", "cpu": "12%", "path": "C:/.../chrome.exe", "status": "green" }
     ],
     "overall": { "ram_percent": 64, "disk_percent": 12, "alert": "normal", "note": null }
   }
   ```
2. The React widget calls it every **3 seconds** via Tauri’s JS API:
   ```ts
   import { invoke } from "@tauri-apps/api/tauri";
   invoke<MetricsResponse>("get_metrics").then(setData);
   ```
3. Tailwind utility classes render the sleek, semi-transparent panel.

## Customising / future work

* Return more than the top 3 processes (paging or virtualization in UI).
* Animate percentage bars or add CPU/GPU usage.
* Use IPC to expose settings (update interval, theme).

---

### License

MIT © 2024 TheGreatBey
