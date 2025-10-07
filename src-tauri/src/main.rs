//! main entry for PulseBar Tauri backend fetching real system metrics with persistent settings
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Instant;
use std::{fs, io::Write, path::PathBuf};
use sysinfo::System;
use tauri::{Manager, SystemTray, SystemTrayEvent, CustomMenuItem, SystemTrayMenu, PhysicalPosition, Position, WindowEvent};

// settings persisted to disk so app remembers user choices
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Settings {
    refresh_interval: u64, // seconds
    max_disk_speed: u64,   // MB/s
    show_cpu: bool,
    theme: String, // "light" | "dark"
    window_x: Option<i32>,
    window_y: Option<i32>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            refresh_interval: 3,
            max_disk_speed: 500,
            show_cpu: true,
            theme: "dark".into(),
            window_x: None,
            window_y: None,
        }
    }
}

// global instance holds current settings in memory
static SETTINGS: Lazy<Mutex<Settings>> = Lazy::new(|| Mutex::new(Settings::default()));

// compute path to `config.json` inside the app's config dir
fn settings_path(app: &tauri::AppHandle) -> PathBuf {
    let dir = app
        .path_resolver()
        .app_config_dir()
        .expect("app config dir");
    if !dir.exists() {
        fs::create_dir_all(&dir).expect("create config dir");
    }
    dir.join("config.json")
}

// tauri commands for loading and saving settings. Mark as callable using #[tauri::command] so they can be called from JS.
#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> Settings {
    let path = settings_path(&app);
    let settings = if path.exists() {
        match fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()) {
            Some(s) => s,
            None => {
                // malformed file replaced with defaults to avoid crashes
                let d = Settings::default();
                save_settings_to_disk(&path, &d);
                d
            }
        }
    } else {
        let d = Settings::default();
        save_settings_to_disk(&path, &d);
        d
    };

    // update global cache
    *SETTINGS.lock().expect("settings mutex") = settings.clone();

    settings
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    let path = settings_path(&app);
    save_settings_to_disk(&path, &settings);

    // update global cache
    *SETTINGS.lock().expect("settings mutex") = settings;
    Ok(())
}

fn save_settings_to_disk(path: &PathBuf, settings: &Settings) {
    match serde_json::to_string_pretty(settings) {
        Ok(json) => {
            if let Ok(mut file) = fs::File::create(path) {
                let _ = file.write_all(json.as_bytes());
            }
        }
        Err(err) => eprintln!("Failed to serialize settings: {err}")
    }
}

// payload types returned to the frontend
#[derive(Serialize, Clone)]
struct ProcessMetric {
    process: String,
    pid: u32,
    ram: String,
    io: String,
    cpu: String,
    path: String,
    status: String,
}

#[derive(Serialize, Clone)]
struct OverallMetric {
    ram_percent: u64,
    disk_percent: u64,
    alert: String,
    note: Option<String>,
}

#[derive(Serialize, Clone)]
struct Metrics {
    processes: Vec<ProcessMetric>,
    overall: OverallMetric,
}

#[derive(Serialize, Clone)]
struct MetricsSummary {
    top_processes: Vec<ProcessMetric>,
    overall: OverallMetric,
}

#[derive(Serialize, Clone)]
struct ProcessPage {
    items: Vec<ProcessMetric>,
    total: usize,
}

// shared sysinfo instance so we avoid re-allocating on every call
static SYSTEM: Lazy<Mutex<System>> = Lazy::new(|| {
    let sys = System::new();
    Mutex::new(sys)
});

static LAST_INSTANT: Lazy<Mutex<Instant>> = Lazy::new(|| Mutex::new(Instant::now()));

// compute elapsed time between polls so rates (like MB/s) are meaningful
fn compute_elapsed_and_optionally_reset(reset: bool) -> f64 {
    let now = Instant::now();
    let mut last = LAST_INSTANT.lock().expect("instant mutex");
    let elapsed_secs = now.duration_since(*last).as_secs_f64().max(0.001);
    if reset {
        *last = now;
    }
    elapsed_secs
}

fn gather_overall(sys: &System, elapsed_secs: f64) -> OverallMetric {
    let total_mem_kb = sys.total_memory() as f64;
    let used_mem_percent = if total_mem_kb > 0.0 {
        ((sys.used_memory() as f64 / total_mem_kb) * 100.0).round() as u64
    } else {
        0
    };

    let total_io_bytes: u64 = sys
        .processes()
        .values()
        .map(|p| {
            let d = p.disk_usage();
            d.read_bytes + d.written_bytes
        })
        .sum();
    let total_io_mb_s = total_io_bytes as f64 / elapsed_secs / 1_000_000.0;

    let baseline = SETTINGS.lock().expect("settings mutex").max_disk_speed as f64;
    let disk_percent = ((total_io_mb_s / baseline.max(1.0)) * 100.0)
        .round()
        .clamp(0.0, 100.0) as u64;

    let alert = if used_mem_percent > 90 || disk_percent > 95 {
        "critical"
    } else if used_mem_percent >= 80 || disk_percent >= 80 {
        "warning"
    } else {
        "normal"
    };

    let note = if sys.processes().is_empty() {
        Some("Limited metrics due to permissions.".into())
    } else {
        None
    };

    OverallMetric {
        ram_percent: used_mem_percent,
        disk_percent,
        alert: alert.into(),
        note,
    }
}

fn gather_process_metrics(sys: &System, elapsed_secs: f64) -> Vec<ProcessMetric> {
    let total_mem_kb = sys.total_memory() as f64;
    let total_mem_gb = total_mem_kb / 1_048_576.0;
    let mut processes: Vec<_> = sys.processes().values().collect();
    processes.sort_by(|a, b| b.memory().cmp(&a.memory()));

    processes
        .into_iter()
        .map(|p| {
            let mem_gb = p.memory() as f64 / 1_048_576.0;
            let disk_usage = p.disk_usage();
            let io_bytes = disk_usage.read_bytes + disk_usage.written_bytes;
            let io_mb_s = io_bytes as f64 / elapsed_secs / 1_000_000.0;
            let cpu_usage = p.cpu_usage();

            let ram_ratio = if total_mem_gb > 0.0 { mem_gb / total_mem_gb } else { 0.0 };
            let status = if ram_ratio < 0.7 {
                "green"
            } else if ram_ratio < 0.9 {
                "yellow"
            } else {
                "red"
            };

            ProcessMetric {
                process: p.name().to_string(),
                pid: p.pid().as_u32(),
                ram: format!("{:.1} GB", mem_gb),
                io: format!("{:.0} MB/s", io_mb_s),
                cpu: format!("{:.0}%", cpu_usage),
                path: p
                    .exe()
                    .map(|pp| pp.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                status: status.to_string(),
            }
        })
        .collect()
}

#[tauri::command]
fn get_metrics() -> Metrics {
    let mut sys = SYSTEM.lock().expect("system mutex");
    sys.refresh_processes();
    sys.refresh_memory();

    let elapsed_secs = compute_elapsed_and_optionally_reset(true);
    let overall = gather_overall(&sys, elapsed_secs);
    // Return ALL processes; the frontend decides how many to show in compact view
    let items = gather_process_metrics(&sys, elapsed_secs);
    Metrics { processes: items, overall }
}

#[tauri::command]
fn get_metrics_summary() -> MetricsSummary {
    let mut sys = SYSTEM.lock().expect("system mutex");
    sys.refresh_processes();
    sys.refresh_memory();

    let elapsed_secs = compute_elapsed_and_optionally_reset(true);
    let overall = gather_overall(&sys, elapsed_secs);
    let mut items = gather_process_metrics(&sys, elapsed_secs);
    items.truncate(3);
    MetricsSummary { top_processes: items, overall }
}

#[tauri::command]
fn list_processes_page(offset: usize, limit: usize, sort_by: Option<String>, order: Option<String>) -> ProcessPage {
    let mut sys = SYSTEM.lock().expect("system mutex");
    sys.refresh_processes();
    sys.refresh_memory();

    // Do not reset the timing baseline on listing to avoid skewing summary rate
    let elapsed_secs = compute_elapsed_and_optionally_reset(false);
    let mut items = gather_process_metrics(&sys, elapsed_secs);

    // Sorting
    let sort_key = sort_by.as_deref().unwrap_or("memory");
    let descending = order.as_deref().unwrap_or("desc").eq_ignore_ascii_case("desc");
    match sort_key {
        "cpu" => {
            items.sort_by(|a, b| {
                let pa = a.cpu.trim_end_matches('%').parse::<f64>().unwrap_or(0.0);
                let pb = b.cpu.trim_end_matches('%').parse::<f64>().unwrap_or(0.0);
                if descending { pb.partial_cmp(&pa).unwrap() } else { pa.partial_cmp(&pb).unwrap() }
            });
        }
        _ => {
            items.sort_by(|a, b| {
                let pa = a.ram.replace(" GB", "").parse::<f64>().unwrap_or(0.0);
                let pb = b.ram.replace(" GB", "").parse::<f64>().unwrap_or(0.0);
                if descending { pb.partial_cmp(&pa).unwrap() } else { pa.partial_cmp(&pb).unwrap() }
            });
        }
    }

    let total = items.len();
    let start = offset.min(total);
    let end = (start + limit).min(total);
    let page_items = items[start..end].to_vec();

    ProcessPage { items: page_items, total }
}

// smart default positioning for the widget window
fn position_window(window: &tauri::Window) {
    let Ok(monitor) = window.primary_monitor() else { return };
    let monitor = match monitor { Some(m) => m, None => return };

    let monitor_pos = monitor.position();
    let monitor_size = monitor.size();

    let Ok(win_size) = window.outer_size() else { return };

    let (x, y) = match std::env::consts::OS {
        "windows" => {
            let taskbar_h = 40i32;
            (
                monitor_pos.x + (monitor_size.width as i32 - win_size.width as i32 - 10),
                monitor_pos.y + (monitor_size.height as i32 - win_size.height as i32 - taskbar_h - 10),
            )
        }
        _ => (
            monitor_pos.x + (monitor_size.width as i32 - win_size.width as i32 - 10),
            monitor_pos.y + 10,
        ),
    };

    let _ = window.set_position(Position::Physical(PhysicalPosition { x, y }));
}

// program entry wiring tray menu, events, window, and commands
fn main() {
    let show_item = CustomMenuItem::new("show", "Show PulseBar");
    let quit_item = CustomMenuItem::new("quit", "Quit");
    let tray_menu = SystemTrayMenu::new().add_item(show_item).add_item(quit_item);
    let system_tray = SystemTray::new().with_menu(tray_menu);

    tauri::Builder::default()
        .system_tray(system_tray)
        .on_system_tray_event(|app, event| match event {
            SystemTrayEvent::MenuItemClick { id, .. } => match id.as_str() {
                "show" => {
                    if let Some(w) = app.get_window("main") {
                        let _ = w.unminimize();
                        let _ = w.show();
                        #[cfg(target_os = "windows")]
                        {
                            // On Windows, ensure the window is foreground
                            let _ = w.set_always_on_top(true);
                            let _ = w.set_always_on_top(false);
                        }
                        let _ = w.set_focus();
                    }
                }
                "quit" => {
                    std::process::exit(0);
                }
                _ => {}
            },
            SystemTrayEvent::LeftClick { .. } => {
                if let Some(w) = app.get_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            _ => {}
        })
        .on_window_event(|event| match event.event() {
            WindowEvent::Moved(position) => {
                let mut settings = SETTINGS.lock().unwrap();
                settings.window_x = Some(position.x);
                settings.window_y = Some(position.y);
                let path = settings_path(&event.window().app_handle());
                save_settings_to_disk(&path, &settings);
            }
            _ => {}
        })
        .setup(|app| {
            if let Some(window) = app.get_window("main") {
                // default position
                position_window(&window);
                // override with saved position if available (and on-screen)
                let settings = SETTINGS.lock().unwrap();
                if let (Some(x), Some(y)) = (settings.window_x, settings.window_y) {
                    // clamp to current primary monitor so window isn't lost off-screen
                    if let Ok(Some(mon)) = window.primary_monitor() {
                        let pos = mon.position();
                        let size = mon.size();
                        let min_x = pos.x;
                        let min_y = pos.y;
                        let max_x = pos.x + size.width as i32 - 10; // leave small margin
                        let max_y = pos.y + size.height as i32 - 10;
                        let clamped_x = x.clamp(min_x, max_x);
                        let clamped_y = y.clamp(min_y, max_y);
                        let _ = window.set_position(Position::Physical(PhysicalPosition { x: clamped_x, y: clamped_y }));
                    } else {
                        let _ = window.set_position(Position::Physical(PhysicalPosition { x, y }));
                    }
                }

                // ensure the window is visible and focused on startup
                let _ = window.show();
                #[cfg(target_os = "windows")]
                {
                    // briefly toggle always-on-top to bring to foreground
                    let _ = window.set_always_on_top(true);
                    let _ = window.set_always_on_top(false);
                }
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_metrics, get_metrics_summary, list_processes_page, load_settings, save_settings])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
