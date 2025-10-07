import { useEffect, useState, useRef, useLayoutEffect } from 'react';
import { register as registerShortcut, unregister as unregisterShortcut } from '@tauri-apps/api/globalShortcut';
import { invoke } from '@tauri-apps/api/tauri';
import { appWindow, PhysicalSize, PhysicalPosition, primaryMonitor } from '@tauri-apps/api/window';

// types mirror Rust backend payload so TypeScript stays in sync
interface ProcessMetric {
  process: string;
  pid: number;
  ram: string;
  io: string;
  cpu: string;
  path: string;
  status: 'green' | 'yellow' | 'red';
}

interface OverallMetric {
  ram_percent: number;
  disk_percent: number;
  alert: 'normal' | 'warning' | 'critical';
  note?: string;
}

interface MetricsResponse {
  processes: ProcessMetric[];
  overall: OverallMetric;
}

// small helpers for mapping backend values to CSS classes
function statusColor(status: ProcessMetric['status']) {
  switch (status) {
    case 'green':
      return 'bg-green-500';
    case 'yellow':
      return 'bg-yellow-500';
    case 'red':
      return 'bg-red-500';
    default:
      return 'bg-gray-500';
  }
}

function alertBarClass(alert: OverallMetric['alert']) {
  switch (alert) {
    case 'critical':
      return 'bg-red-600 text-white';
    case 'warning':
      return 'bg-yellow-400 text-black';
    default:
      return '';
  }
}

// main widget component
export default function App() {
  // live metrics state
  const [data, setData] = useState<MetricsResponse | null>(null);

  // ui + theme state
  const [darkMode, setDarkMode] = useState<boolean>(true);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [page, setPage] = useState<number>(0);

  // user settings (saved to disk)
  const [refreshInterval, setRefreshInterval] = useState<number>(3); // seconds
  const [maxDiskSpeed, setMaxDiskSpeed] = useState<number>(500); // MB/s
  const [showCpu, setShowCpu] = useState<boolean>(true);
  // overlay ui settings (local only)
  const [overlaySide, setOverlaySide] = useState<'left' | 'right'>('left');
  const [minimizeAction, setMinimizeAction] = useState<'hide' | 'minimize'>('hide');
  const overlayOpenRef = useRef<boolean>(false);
  const overlaySideRef = useRef<'left' | 'right'>('left');
  const allProcessesRef = useRef<HTMLDivElement | null>(null);
  const settingsPanelRef = useRef<HTMLDivElement | null>(null);
  const [allProcessesHeight, setAllProcessesHeight] = useState<number>(340);
  const [settingsHeight, setSettingsHeight] = useState<number>(380);

  // helpers to apply/save settings so UI and disk stay consistent
  type Settings = {
    refresh_interval: number;
    max_disk_speed: number;
    show_cpu: boolean;
    theme: 'light' | 'dark';
    window_x?: number;
    window_y?: number;
  };

  const applySettings = (s: Settings) => {
    setRefreshInterval(s.refresh_interval);
    setMaxDiskSpeed(s.max_disk_speed);
    setShowCpu(s.show_cpu);
    setDarkMode(s.theme === 'dark');
  };

  const saveSettings = (partial: Partial<Settings>) => {
    const full: Settings = {
      refresh_interval: refreshInterval,
      max_disk_speed: maxDiskSpeed,
      show_cpu: showCpu,
      theme: darkMode ? 'dark' : 'light',
      ...partial,
    };
    invoke('save_settings', { settings: full }).catch((err) =>
      console.error('Failed to save settings', err)
    );
    applySettings(full);
  };

  // load settings once on startup, then position window near bottom-right
  useEffect(() => {
    invoke<Settings>('load_settings')
      .then(applySettings)
      .catch((err) => console.error('Failed to load settings', err));

    // Load UI-only settings from localStorage
    try {
      const storedSide = localStorage.getItem('pb_overlay_side');
      if (storedSide === 'left' || storedSide === 'right') setOverlaySide(storedSide);
      const storedMin = localStorage.getItem('pb_minimize_action');
      if (storedMin === 'hide' || storedMin === 'minimize') setMinimizeAction(storedMin);
    } catch {}

    // snap near bottom-right above the Windows taskbar on first load
    (async () => {
      try {
        const monitor = await primaryMonitor();
        if (!monitor) return;
        const winSize = await appWindow.outerSize();
        const mPos = monitor.position as any;
        const mSize = monitor.size as any;
        const scale = (monitor as any).scaleFactor ?? 1;
        const taskbarEstimate = Math.round(80 * scale); // px, scaled for DPI
        const margin = 10; // px
        const x = mPos.x + (mSize.width - winSize.width - margin);
        const y = mPos.y + (mSize.height - winSize.height - taskbarEstimate - margin);
        await appWindow.setPosition(new PhysicalPosition(x, y));
      } catch {}
    })();

    return () => { };
  }, []);

  // fetch metrics on an interval
  const refresh = () => {
    invoke<MetricsResponse>('get_metrics')
      .then((res) => setData(res))
      .catch((err) => console.error('Failed to fetch metrics', err));
  };

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, refreshInterval * 1000);
    return () => clearInterval(id);
  }, [refreshInterval]);

  // compute simple derived values for rendering
  const processes = data?.processes ?? [];
  const overall = data?.overall ?? ({} as OverallMetric);

  // classes and urls that depend on state
  const rootClasses = `${darkMode ? 'dark' : ''}`;
  const iconUrl = new URL('../visual_assets/PulseBar_icon.ico', import.meta.url).href;

  // Ensure dark mode class applies globally as well
  useEffect(() => {
    try {
      document.documentElement.classList.toggle('dark', darkMode);
    } catch { }
  }, [darkMode]);

  // esc closes settings for quick exit
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, []);

  // global Alt+M hotkey to hide/minimize quickly
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await unregisterShortcut('Alt+M').catch(() => {});
        await registerShortcut('Alt+M', async () => {
          if (!active) return;
          try {
            if (minimizeAction === 'hide') {
              await appWindow.hide();
            } else {
              await appWindow.minimize();
            }
          } catch {
            try { await appWindow.minimize(); } catch {}
          }
        });
      } catch {}
    })();
    return () => {
      active = false;
      unregisterShortcut('Alt+M').catch(() => {});
    };
  }, [minimizeAction]);

  // local Alt+M fallback when global shortcut is unavailable
  useEffect(() => {
    const onAltM = async (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        try {
          if (minimizeAction === 'hide') {
            await appWindow.hide();
          } else {
            await appWindow.minimize();
          }
        } catch {
          try { await appWindow.minimize(); } catch {}
        }
      }
    };
    window.addEventListener('keydown', onAltM);
    return () => window.removeEventListener('keydown', onAltM);
  }, [minimizeAction]);

  // resize/move window when overlays open so panels don't cover apps
  useEffect(() => {
    const open = expanded || drawerOpen;
    const prevOpen = overlayOpenRef.current;
    const prevSide = overlaySideRef.current;
    const side = overlaySide;
    const delta = 260 + 8; // panel width + gap

    (async () => {
      try {
        const size = await appWindow.outerSize();
        const pos = await appWindow.outerPosition();
        if (open && !prevOpen) {
          await appWindow.setSize(new PhysicalSize(size.width + delta, size.height));
          if (side === 'left') {
            await appWindow.setPosition(new PhysicalPosition(pos.x - delta, pos.y));
          }
        } else if (!open && prevOpen) {
          if (prevSide === 'left') {
            await appWindow.setPosition(new PhysicalPosition(pos.x + delta, pos.y));
          }
          await appWindow.setSize(new PhysicalSize(Math.max(240, size.width - delta), size.height));
        } else if (open && prevOpen && side !== prevSide) {
          // Switch sides while open: shift window accordingly
          if (prevSide === 'left' && side === 'right') {
            await appWindow.setPosition(new PhysicalPosition(pos.x + delta, pos.y));
          } else if (prevSide === 'right' && side === 'left') {
            await appWindow.setPosition(new PhysicalPosition(pos.x - delta, pos.y));
          }
        }

        // keep overlays fully visible vertically
        if (open && rootRef.current) {
          const monitor = await primaryMonitor();
          if (monitor) {
            const mPos = monitor.position as any;
            const mSize = monitor.size as any;
            const topMargin = 8;
            const scale = (monitor as any).scaleFactor ?? 1;
            const bottomSafety = Math.round(80 * scale); // estimated taskbar height (scaled)
            const cssPanelHeight = Math.max(
              expanded ? allProcessesHeight : 0,
              drawerOpen ? settingsHeight : 0
            );
            const panelHeight = Math.round(cssPanelHeight * scale); // convert CSS px -> physical px
            const rect = rootRef.current.getBoundingClientRect();
            const overlayTopScreen = pos.y + Math.floor(rect.top * scale);
            const overlayBottomScreen = overlayTopScreen + panelHeight + bottomSafety;
            const limitBottom = mPos.y + mSize.height - topMargin;
            const neededUp = Math.max(0, overlayBottomScreen - limitBottom);
            const newY = Math.max(mPos.y + topMargin, pos.y - neededUp);
            if (newY !== pos.y) {
              await appWindow.setPosition(new PhysicalPosition(pos.x, newY));
            }
          }
        }
      } catch {}
      overlayOpenRef.current = open;
      overlaySideRef.current = side;
    })();
  }, [expanded, drawerOpen, overlaySide, allProcessesHeight, settingsHeight]);

  // measure All Processes overlay when visible
  useLayoutEffect(() => {
    if (expanded && allProcessesRef.current) {
      const h = Math.ceil(allProcessesRef.current.getBoundingClientRect().height);
      if (h > 0) setAllProcessesHeight(h);
    }
  }, [expanded, processes.length, showCpu]);

  // measure Settings overlay when visible
  useLayoutEffect(() => {
    if (drawerOpen && settingsPanelRef.current) {
      const h = Math.ceil(settingsPanelRef.current.getBoundingClientRect().height);
      if (h > 0) setSettingsHeight(h);
    }
  }, [drawerOpen, refreshInterval, maxDiskSpeed, showCpu, overlaySide, minimizeAction]);

  // compact list shows first 8 processes
  const compactProcesses = processes.slice(0, 8);

  // expand/collapse to allocate space for the side panel
  const toggleExpanded = async () => {
    const gap = 8; // px
    const panelWidth = 240; // px
    try {
      const size = await appWindow.outerSize();
      const pos = await appWindow.outerPosition();
      if (!expanded) {
        await appWindow.setSize(new PhysicalSize(size.width + panelWidth + gap, size.height));
        await appWindow.setPosition(new PhysicalPosition(pos.x - (panelWidth + gap), pos.y));
        setPage(0);
        setExpanded(true);
      } else {
        await appWindow.setPosition(new PhysicalPosition(pos.x + (panelWidth + gap), pos.y));
        await appWindow.setSize(new PhysicalSize(Math.max(240, size.width - (panelWidth + gap)), size.height));
        setExpanded(false);
      }
    } catch (e) {
      setExpanded((v) => !v);
    }
  };

  // ref to widget DOM for positioning math
  const rootRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className={`${rootClasses} bg-slate-100 dark:bg-gray-900`}>
      <div id="pb-root" ref={rootRef} className="relative inline-block">
        {/* main widget */}
        <div
          className="select-none text-xs text-gray-800 dark:text-gray-200 p-2 bg-white dark:bg-gray-900 rounded-lg overflow-hidden ring-1 ring-gray-300 dark:ring-gray-700 shadow-lg w-[240px] h-[260px] flex flex-col justify-between font-sans relative"
        >
          {/* (no summary error banner in simple flow) */}
          {/* Header */}
          <div className="flex items-center text-center font-bold tracking-wide h-6" style={{ WebkitAppRegion: 'drag' } as any}>
            <div className="flex items-center gap-2">
              <img src={iconUrl} alt="PulseBar" className="w-4 h-4" />
              <span>PulseBar</span>
            </div>
            <div className="flex items-center gap-2 ml-auto">
              <button
                className="text-lg"
                style={{ WebkitAppRegion: 'no-drag' } as any}
                onClick={() => {
                  const next = !darkMode;
                  setDarkMode(next);
                  saveSettings({ theme: next ? 'dark' : 'light' });
                }}
                title="Toggle light/dark theme"
              >
                {darkMode ? '☀️' : '🌙'}
              </button>
              <button
                className="text-lg"
                style={{ WebkitAppRegion: 'no-drag' } as any}
                onClick={() => setDrawerOpen(true)}
                title="Settings"
              >
                ⚙️
              </button>
            </div>
          </div>

          {/* process list */}
          <div className="flex-1 space-y-1 mt-1 overflow-hidden pr-1">
            {compactProcesses.map((m: ProcessMetric) => (
              <div
                key={m.pid}
                className="flex items-center justify-between whitespace-nowrap"
                title={`PID: ${m.pid}\n${m.path}\nCPU: ${m.cpu}`}
              >
                <div
                  className={`w-2 h-2 ${statusColor(m.status)} rounded-sm mr-1 flex-shrink-0`}
                />
                <span className="flex-grow overflow-hidden text-ellipsis pr-1">
                  {m.process}
                </span>
                <span className="tabular-nums flex-shrink-0">{m.ram}</span>
                <span className="ml-1 tabular-nums flex-shrink-0">{m.io}</span>
                {showCpu && (
                  <span className="ml-1 tabular-nums flex-shrink-0">{m.cpu}</span>
                )}
              </div>
            ))}
          </div>

          {/* footer summary */}
          <div
            className={`flex justify-between text-[10px] pt-1 border-t border-gray-400 dark:border-gray-700`}
          >
            <span>RAM: {overall.ram_percent ?? 0}%</span>
            <span>Disk: {overall.disk_percent ?? 0}%</span>
          </div>

          {/* note banner (permissions) */}
          {overall.note && (
            <div className="text-xs text-gray-400 text-center pt-1">
              Limited metrics due to permissions
            </div>
          )}

          {/* expand / collapse button */}
          <button
            className="mt-1 bg-gray-600 hover:bg-gray-500 text-white text-xs rounded py-1"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? 'Hide ▲' : 'View All ▼'}
          </button>
        </div>

        {/* expanded panel beside widget */}
        {expanded && rootRef.current && (
          <div
            className="fixed z-[9998]"
            style={{
              position: 'fixed',
              left: (() => {
                const el = rootRef.current!;
                const rect = el.getBoundingClientRect();
                const panelW = 260; const gap = 8;
                const leftPos = Math.max(8, rect.left - panelW - gap);
                const rightPos = Math.min(window.innerWidth - panelW - gap, rect.right + gap);
                // If both overlays are open, keep All Processes on the selected side strictly
                if (drawerOpen) {
                  return overlaySide === 'left' ? leftPos : rightPos;
                }
                // Otherwise, place to the requested side, but fall back if there isn't enough room
                if (overlaySide === 'left') {
                  return (rect.left - (panelW + gap) >= 8) ? leftPos : rightPos;
                }
                return (rect.right + (panelW + gap) <= window.innerWidth - 8) ? rightPos : leftPos;
              })(),
              top: (() => {
                const el = rootRef.current!;
                const rect = el.getBoundingClientRect();
                const panelH = allProcessesHeight; // measured css height
                const bottomGap = 8; // minimal gap
                const limit = window.innerHeight - (panelH + bottomGap);
                return Math.max(8, Math.min(limit, rect.top));
              })(),
            } as any}
          >
            <div ref={allProcessesRef} className="w-[260px] max-h-[340px] bg-white dark:bg-gray-900 rounded-lg overflow-hidden ring-1 ring-gray-300 dark:ring-gray-700 p-2 text-xs text-gray-800 dark:text-gray-200 shadow-lg flex flex-col">
              <div className="flex items-center justify-between mb-1">
                <div className="font-semibold text-center w-full">All Processes</div>
                <button className="absolute right-2 top-1" onClick={() => setExpanded(false)} title="Close">×</button>
              </div>
              {(() => {
                const pageSize = 12;
                const total = processes.length;
                const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);
                const safePage = Math.min(page, maxPage);
                const start = safePage * pageSize;
                const end = Math.min(total, start + pageSize);
                const visible = processes.slice(start, end);
                if (visible.length === 0) {
                  return <div className="text-center text-gray-500 py-4">No processes</div>;
                }
                return (
                  <>
                    <div className="flex-1 space-y-0.5 overflow-y-auto pr-1">
                      {visible.map((m) => (
                        <div
                          key={m.pid}
                          className="flex items-center justify-between whitespace-nowrap"
                          title={`PID: ${m.pid}\n${m.path}\nCPU: ${m.cpu}`}
                        >
                          <div className={`w-3 h-3 ${statusColor(m.status)} rounded-sm mr-1 flex-shrink-0`} />
            <span className="flex-grow overflow-hidden text-ellipsis pr-1">{m.process}</span>
            <span className="tabular-nums flex-shrink-0">{m.ram}</span>
            <span className="ml-1 tabular-nums flex-shrink-0">{m.io}</span>
                          {showCpu && <span className="ml-1 tabular-nums flex-shrink-0">{m.cpu}</span>}
          </div>
        ))}
      </div>
                    <div className="flex items-center justify-between pt-2">
                      <button className="px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-700 disabled:opacity-50" disabled={safePage === 0} onClick={() => setPage(Math.max(0, safePage - 1))}>Prev</button>
                      <span>{safePage + 1} / {Math.max(1, Math.ceil(total / pageSize))}</span>
                      <button className="px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-700 disabled:opacity-50" disabled={safePage >= maxPage} onClick={() => setPage(Math.min(maxPage, safePage + 1))}>Next</button>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        )}
      </div>

      {/* settings panel beside widget */}
      {drawerOpen && rootRef.current && (
        <div
          className="fixed z-[9999]"
          onClick={() => setDrawerOpen(false)}
          style={{
            position: 'fixed',
            left: (() => {
              const el = rootRef.current!;
              const rect = el.getBoundingClientRect();
              const panelW = 260; const gap = 8;
              const leftPos = Math.max(8, rect.left - panelW - gap);
              const rightPos = Math.min(window.innerWidth - panelW - gap, rect.right + gap);
              // If All Processes is open too, force Settings to the opposite side so they don't overlap
              if (expanded) {
                const side = overlaySide === 'left' ? 'right' : 'left';
                return side === 'left' ? leftPos : rightPos;
              }
              // Otherwise, place to the requested side, but fall back if there isn't enough room
              if (overlaySide === 'left') {
                return (rect.left - (panelW + gap) >= 8) ? leftPos : rightPos;
              }
              return (rect.right + (panelW + gap) <= window.innerWidth - 8) ? rightPos : leftPos;
            })(),
            top: (() => {
              const el = rootRef.current!;
              const rect = el.getBoundingClientRect();
              const panelH = settingsHeight; // measured height
              const bottomGap = 8; // minimal gap from bottom edge
              return Math.max(8, Math.min(window.innerHeight - (panelH + bottomGap), Math.floor(rect.top)));
            })(),
          } as any}
        >
          <div
            ref={settingsPanelRef}
            className="w-[260px] max-h-[340px] bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100 p-4 shadow-lg rounded-lg ring-1 ring-gray-300 dark:ring-gray-700 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-bold">Settings</h2>
              <button className="text-lg" style={{ WebkitAppRegion: 'no-drag' } as any} onClick={() => setDrawerOpen(false)} title="Close">×</button>
            </div>

            {/* Refresh interval */}
            <label className="block mb-2">
              <span className="block mb-1">Refresh interval (s)</span>
              <input
                type="number"
                min={1}
                value={refreshInterval}
                onChange={(e) => {
                  const v = parseInt(e.target.value) || 1;
                  setRefreshInterval(v);
                  saveSettings({ refresh_interval: v });
                }}
                className="w-full border border-gray-300 dark:border-gray-600 bg-transparent px-1 py-0.5 rounded"
              />
            </label>

            {/* Max disk speed */}
            <label className="block mb-2">
              <span className="block mb-1">Max Disk Speed (MB/s)</span>
              <input
                type="number"
                min={1}
                value={maxDiskSpeed}
                onChange={(e) => {
                  const v = parseInt(e.target.value) || 1;
                  setMaxDiskSpeed(v);
                  saveSettings({ max_disk_speed: v });
                }}
                className="w-full border border-gray-300 dark:border-gray-600 bg-transparent px-1 py-0.5 rounded"
              />
            </label>

            {/* CPU column visibility */}
            <label className="flex items-center space-x-2 mb-2">
              <input
                type="checkbox"
                checked={showCpu}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setShowCpu(checked);
                  saveSettings({ show_cpu: checked });
                }}
              />
              <span>Show CPU column</span>
            </label>

            {/* Overlay side toggle (local) */}
            <label className="block mb-2">
              <span className="block mb-1">Overlay side</span>
              <select
                className="w-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 px-1 py-0.5 rounded"
                value={overlaySide}
                onChange={(e) => {
                  const v = (e.target.value === 'right') ? 'right' : 'left';
                  setOverlaySide(v);
                  try { localStorage.setItem('pb_overlay_side', v); } catch {}
                }}
              >
                <option value="left">Left of widget</option>
                <option value="right">Right of widget</option>
              </select>
            </label>

            {/* Minimize/Hide hotkey behavior (local) */}
            <label className="block">
              <span className="block mb-1">Alt+M behavior</span>
              <select
                className="w-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 px-1 py-0.5 rounded"
                value={minimizeAction}
                onChange={(e) => {
                  const v = (e.target.value === 'minimize') ? 'minimize' : 'hide';
                  setMinimizeAction(v);
                  try { localStorage.setItem('pb_minimize_action', v); } catch {}
                }}
              >
                <option value="hide">Hide to tray (Alt+M)</option>
                <option value="minimize">Minimize to taskbar (Alt+M)</option>
              </select>
            </label>
      </div>
        </div>
      )}
    </div>
  );
}
