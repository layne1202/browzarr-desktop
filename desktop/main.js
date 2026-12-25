const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PYTHON_CANDIDATES = [
  "E:\\Software\\Anaconda\\python.exe",
  "python",
];
const NC_EXT_RE = /\.(nc|nc3|nc4|netcdf)$/i;
const RECENT_FILE = path.join(app.getPath("userData"), "recent-files.json");
const LOG_FILE = path.join(app.getPath("userData"), "error.log");

// Keep hardware WebGPU acceleration enabled across Windows GPUs
app.commandLine.appendSwitch("ignore-gpu-blocklist");

function logError(msg) {
  try {
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`, "utf8");
  } catch {
    // ignore
  }
}

process.on("uncaughtException", (err) => {
  logError(`UNCAUGHT: ${err?.stack || err}`);
});
process.on("unhandledRejection", (err) => {
  logError(`UNHANDLED: ${err?.stack || err}`);
});

let backendProc = null;
let backendPort = null;
const apiToken = crypto.randomBytes(32).toString("hex");
let pendingFiles = [];
const windows = new Set();

function resolvePython() {
  for (const candidate of PYTHON_CANDIDATES) {
    if (candidate.includes("\\") && fs.existsSync(candidate)) return candidate;
  }
  return "python";
}

function resolveResource(relPath, devFallback) {
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, relPath);
    if (fs.existsSync(packaged)) return packaged;
  }
  return devFallback;
}

function getBackendPaths() {
  const outDir = resolveResource("out", path.resolve(__dirname, "..", "Browzarr", "out"));
  const serverPy = resolveResource(
    path.join("backend", "nc_server.py"),
    path.resolve(__dirname, "backend", "nc_server.py")
  );
  return { outDir, serverPy };
}

function extractFileArg(argv) {
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (!arg || arg.startsWith("-")) continue;
    const resolved = path.resolve(arg);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return resolved;
    }
  }
  return null;
}

function readRecentFiles() {
  try {
    const raw = JSON.parse(fs.readFileSync(RECENT_FILE, "utf8"));
    return Array.isArray(raw) ? raw.filter((p) => typeof p === "string" && fs.existsSync(p)).slice(0, 10) : [];
  } catch {
    return [];
  }
}

function addRecentFile(filePath) {
  const list = readRecentFiles().filter((p) => p.toLowerCase() !== filePath.toLowerCase());
  list.unshift(filePath);
  try {
    fs.mkdirSync(path.dirname(RECENT_FILE), { recursive: true });
    fs.writeFileSync(RECENT_FILE, JSON.stringify(list.slice(0, 10), null, 2), "utf8");
  } catch {
    // ignore
  }
  buildAppMenu();
}

function startBackend() {
  return new Promise((resolvePromise, rejectPromise) => {
    const pythonExe = resolvePython();
    const { outDir, serverPy } = getBackendPaths();
    if (!fs.existsSync(serverPy)) {
      rejectPromise(new Error(`Native NetCDF backend not found: ${serverPy}`));
      return;
    }
    if (!fs.existsSync(outDir)) {
      rejectPromise(new Error(`Browzarr frontend bundle not found: ${outDir}`));
      return;
    }

    const proc = spawn(pythonExe, [serverPy, "--out-dir", outDir, "--port", "3840", "--token", apiToken], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    backendProc = proc;

    let stdoutBuf = "";
    let stderrBuf = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        rejectPromise(new Error(`Timed out starting native NetCDF backend.\n${stderrBuf}`));
      }
    }, 15000);

    proc.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const m = /READY port=(\d+)/.exec(stdoutBuf);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        backendPort = Number(m[1]);
        resolvePromise(backendPort);
      }
    });

    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });

    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectPromise(err);
      }
    });

    proc.on("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectPromise(new Error(`Backend exited unexpectedly (code ${code}).\n${stderrBuf}`));
      }
      backendProc = null;
    });
  });
}

function stopBackend() {
  if (!backendProc) return;
  const proc = backendProc;
  backendProc = null;
  if (backendPort) {
    fetch(`http://127.0.0.1:${backendPort}/api/nc/shutdown`, {
      method: "POST",
      headers: { "X-Browzarr-Token": apiToken },
    }).catch(() => {});
  }
  setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, 150);
}

function createWindow(filePath = null) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    show: false,
    fullscreen: false,
    title: filePath ? `${path.basename(filePath)} — Browzarr` : "Browzarr Desktop",
    backgroundColor: "#0c0d10",
    icon: path.join(__dirname, "assets", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  windows.add(win);
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) {
      win.maximize();
      win.show();
    }
  });
  // Allow quick Escape to exit fullscreen (F11 toggles fullscreen on/off)
  win.webContents.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown" && input.key === "Escape" && win.isFullScreen()) {
      win.setFullScreen(false);
      win.maximize();
    }
  });
  win.on("closed", () => windows.delete(win));

  // Open external links (docs/GitHub) in system browser instead of inside app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://127.0.0.1")) return { action: "allow" };
    shell.openExternal(url);
    return { action: "deny" };
  });

  const baseUrl = `http://127.0.0.1:${backendPort}/`;
  if (filePath && NC_EXT_RE.test(filePath)) {
    addRecentFile(filePath);
    win.loadURL(`${baseUrl}?nativeFile=${encodeURIComponent(filePath)}&openVariables=true`);
  } else {
    win.loadURL(baseUrl);
  }
  return win;
}

async function promptOpenFile(targetWin) {
  const parent = targetWin || BrowserWindow.getFocusedWindow() || undefined;
  const result = await dialog.showOpenDialog(parent, {
    title: "打开 NetCDF 数据集",
    properties: ["openFile"],
    filters: [
      { name: "NetCDF 文件 (*.nc, *.nc4, *.nc3, *.netcdf)", extensions: ["nc", "nc4", "nc3", "netcdf"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const chosen = result.filePaths[0];
  addRecentFile(chosen);
  if (parent && !parent.isDestroyed()) {
    parent.webContents.send("browzarr:open-file", chosen);
  } else {
    createWindow(chosen);
  }
  return chosen;
}

function openFileInApp(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return;
  if (!backendPort) {
    pendingFiles.push(filePath);
    return;
  }
  if (NC_EXT_RE.test(filePath)) {
    createWindow(filePath);
  } else {
    createWindow(null);
  }
}

function buildAppMenu() {
  const recents = readRecentFiles();
  const recentItems = recents.length
    ? [
        ...recents.map((p) => ({
          label: `${path.basename(p)}  (${path.dirname(p)})`,
          click: () => openFileInApp(p),
        })),
        { type: "separator" },
        {
          label: "清空最近记录",
          click: () => {
            try {
              fs.unlinkSync(RECENT_FILE);
            } catch {
              // ignore
            }
            buildAppMenu();
          },
        },
      ]
    : [{ label: "（无）", enabled: false }];

  const template = [
    {
      label: "文件(&F)",
      submenu: [
        {
          label: "打开 NetCDF 文件(&O)...",
          accelerator: "CmdOrCtrl+O",
          click: () => promptOpenFile(),
        },
        {
          label: "新建窗口(&N)",
          accelerator: "CmdOrCtrl+N",
          click: () => createWindow(null),
        },
        {
          label: "最近打开",
          submenu: recentItems,
        },
        { type: "separator" },
        {
          label: "退出(&Q)",
          accelerator: "Alt+F4",
          role: "quit",
        },
      ],
    },
    {
      label: "视图(&V)",
      submenu: [
        { label: "刷新", accelerator: "CmdOrCtrl+R", role: "reload" },
        { label: "强制刷新", accelerator: "CmdOrCtrl+Shift+R", role: "forceReload" },
        { label: "开发者工具", accelerator: "F12", role: "toggleDevTools" },
        { type: "separator" },
        { label: "实际大小", role: "resetZoom" },
        { label: "放大", role: "zoomIn" },
        { label: "缩小", role: "zoomOut" },
        { type: "separator" },
        { label: "全屏", accelerator: "F11", role: "togglefullscreen" },
      ],
    },
    {
      label: "帮助(&H)",
      submenu: [
        {
          label: "本仓库 GitHub (layne1202/browzarr-desktop)",
          click: () => shell.openExternal("https://github.com/layne1202/browzarr-desktop"),
        },
        {
          label: "原始上游仓库 (EarthyScience/Browzarr)",
          click: () => shell.openExternal("https://github.com/EarthyScience/Browzarr"),
        },
        {
          label: "Browzarr 上游文档",
          click: () => shell.openExternal("https://browzarr.io/docs"),
        },
        { type: "separator" },
        {
          label: "关于 Browzarr Desktop",
          click: () => {
            dialog.showMessageBox({
              type: "info",
              title: "关于 Browzarr Desktop",
              message: "Browzarr Desktop v0.9.0",
              detail:
                "合著者 / 桌面版维护：layne1202\n" +
                "仓库：https://github.com/layne1202/browzarr-desktop\n\n" +
                "基于原始开源项目 EarthyScience/Browzarr v0.9 (Jeran Poehls, Apache-2.0) " +
                "与原生 Python netCDF4/HDF5 引擎构建。\n" +
                "本地 .nc 文件通过原生 C 库直接解码并流式传输二进制切片给 WebGPU 渲染。",
            });
          },
        },
      ],
    },
    {
      label: "合著者：layne1202",
      click: () => shell.openExternal("https://github.com/layne1202/browzarr-desktop"),
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// IPC handlers
ipcMain.on("browzarr:get-token", (event) => {
  event.returnValue = apiToken;
});
ipcMain.handle("browzarr:open-dialog", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return promptOpenFile(win);
});
ipcMain.on("browzarr:set-title", (event, title) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) win.setTitle(title);
});
ipcMain.on("browzarr:dropped-file", (event, filePath) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed() && filePath && fs.existsSync(filePath)) {
    addRecentFile(filePath);
    win.webContents.send("browzarr:open-file", filePath);
  }
});

// Single-instance lock: double-clicking another .nc opens a new window in the
// same process, sharing the single fast Python NetCDF backend.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const file = extractFileArg(argv);
    if (file) {
      openFileInApp(file);
    } else {
      const existing = windows.values().next().value;
      if (existing) {
        if (existing.isMinimized()) existing.restore();
        existing.focus();
      } else {
        createWindow(null);
      }
    }
  });

  app.whenReady().then(async () => {
    buildAppMenu();
    const initialFile = extractFileArg(process.argv);
    try {
      await startBackend();
    } catch (err) {
      logError(`backend ERROR: ${err?.stack || err}`);
      dialog.showErrorBox("Browzarr 启动失败", err instanceof Error ? err.message : String(err));
      app.quit();
      return;
    }

    if (initialFile) {
      createWindow(initialFile);
    } else if (pendingFiles.length > 0) {
      for (const f of pendingFiles.splice(0)) createWindow(f);
    } else {
      createWindow(null);
    }
  });

  app.on("window-all-closed", () => {
    stopBackend();
    app.quit();
  });

  app.on("before-quit", () => {
    stopBackend();
  });

  process.on("exit", () => {
    stopBackend();
  });
}
