const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PYTHON_CANDIDATES = [
  process.env.BROWZARR_PYTHON,
  "E:\\Software\\Anaconda\\python.exe",
  process.platform === "win32" ? "python" : "python3",
].filter(Boolean);
const NC_EXT_RE = /\.(nc|nc3|nc4|netcdf)$/i;
const BZPROJ_EXT_RE = /\.bzproj$/i;
const RECENT_FILE = path.join(app.getPath("userData"), "recent-files.json");
const LOG_FILE = path.join(app.getPath("userData"), "error.log");

// Keep hardware WebGPU acceleration enabled across Windows & macOS GPUs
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
    if (path.isAbsolute(candidate) && fs.existsSync(candidate)) return candidate;
  }
  return process.platform === "win32" ? "python" : "python3";
}

function resolveResource(relPath, devFallback) {
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, relPath);
    if (fs.existsSync(packaged)) return packaged;
  }
  return devFallback;
}

function getBackendPaths() {
  const outDir = resolveResource("out", path.resolve(__dirname, "..", "out"));
  const binName = process.platform === "win32" ? "nc_server.exe" : "nc_server";
  const bundledBin = resolveResource(
    path.join("backend", "bin", binName),
    path.resolve(__dirname, "backend", "bin", binName)
  );
  const serverPy = resolveResource(
    path.join("backend", "nc_server.py"),
    path.resolve(__dirname, "backend", "nc_server.py")
  );
  return { outDir, bundledBin, serverPy };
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
    const { outDir, bundledBin, serverPy } = getBackendPaths();
    if (!fs.existsSync(outDir)) {
      rejectPromise(new Error(`Browzarr frontend bundle not found: ${outDir}`));
      return;
    }

    // Prefer standalone PyInstaller binary (zero Python required on user PCs).
    // Always bind ephemeral port (--port 0) so multiple instances never collide with 403 Forbidden.
    let cmd;
    let args;
    if (fs.existsSync(bundledBin)) {
      cmd = bundledBin;
      args = ["--out-dir", outDir, "--port", "0", "--token", apiToken];
    } else if (fs.existsSync(serverPy)) {
      cmd = resolvePython();
      args = [serverPy, "--out-dir", outDir, "--port", "0", "--token", apiToken];
    } else {
      rejectPromise(new Error(`Native NetCDF backend not found (checked ${bundledBin} and ${serverPy})`));
      return;
    }

    const proc = spawn(cmd, args, {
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
    }, 20000);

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
  const pid = backendProc.pid;
  backendProc = null;
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      // Kill PyInstaller onefile bootloader + child nc_server.exe tree cleanly
      spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" });
    } else {
      process.kill(pid);
    }
  } catch {
    // ignore
  }
}

function getWindowIcon() {
  const iconFile = process.platform === "win32" ? "icon.ico" : "icon.png";
  const candidate = path.resolve(__dirname, "assets", iconFile);
  return fs.existsSync(candidate) ? candidate : undefined;
}

function createWindow(initialFile = null) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#14161a",
    title: "Browzarr Desktop",
    icon: getWindowIcon(),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  windows.add(win);
  win.on("closed", () => windows.delete(win));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  const isNcInit = initialFile && !BZPROJ_EXT_RE.test(initialFile);
  const url = isNcInit
    ? `http://127.0.0.1:${backendPort}/?nativeFile=${encodeURIComponent(initialFile)}`
    : `http://127.0.0.1:${backendPort}/`;
  win.loadURL(url);
  win.maximize();
  win.show();

  win.webContents.once("did-finish-load", () => {
    if (initialFile) {
      if (BZPROJ_EXT_RE.test(initialFile)) {
        try {
          const text = fs.readFileSync(initialFile, "utf8");
          win.webContents.send("browzarr:open-project", text, initialFile);
        } catch (err) {
          logError(`Failed to read project file: ${err}`);
        }
      } else {
        addRecentFile(initialFile);
        win.setTitle(`${path.basename(initialFile)} — Browzarr`);
      }
    }
  });

  return win;
}

async function promptOpenFile(win) {
  const target = win || BrowserWindow.getFocusedWindow() || windows.values().next().value;
  const res = await dialog.showOpenDialog(target, {
    title: "打开 NetCDF 文件",
    properties: ["openFile"],
    filters: [
      { name: "NetCDF 数据文件", extensions: ["nc", "nc3", "nc4", "netcdf"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const chosen = res.filePaths[0];
  addRecentFile(chosen);
  if (target) {
    target.webContents.send("browzarr:open-file", chosen);
  } else {
    createWindow(chosen);
  }
  return chosen;
}

async function promptOpenMultiFiles(win) {
  const target = win || BrowserWindow.getFocusedWindow() || windows.values().next().value;
  const res = await dialog.showOpenDialog(target, {
    title: "选择多个 NetCDF 文件（按时间维虚拟合并）",
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: "NetCDF 数据文件", extensions: ["nc", "nc3", "nc4", "netcdf"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  if (target) {
    target.webContents.send("browzarr:open-multi", res.filePaths);
  }
  return res.filePaths;
}

async function promptOpenProject(win) {
  const target = win || BrowserWindow.getFocusedWindow() || windows.values().next().value;
  const res = await dialog.showOpenDialog(target, {
    title: "打开 Browzarr 工程文件 (.bzproj)",
    properties: ["openFile"],
    filters: [{ name: "Browzarr 工程文件", extensions: ["bzproj", "json"] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  try {
    const content = fs.readFileSync(res.filePaths[0], "utf8");
    if (target) target.webContents.send("browzarr:open-project", content, res.filePaths[0]);
    return res.filePaths[0];
  } catch (err) {
    dialog.showErrorBox("打开工程失败", err instanceof Error ? err.message : String(err));
    return null;
  }
}

function openFileInApp(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return;
  if (!backendPort) {
    pendingFiles.push(filePath);
    return;
  }
  if (NC_EXT_RE.test(filePath) || BZPROJ_EXT_RE.test(filePath)) {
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
          label: "多文件合并时间维(&M)...",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => promptOpenMultiFiles(),
        },
        { type: "separator" },
        {
          label: "打开工程 (.bzproj)...",
          click: () => promptOpenProject(),
        },
        {
          label: "保存工程 (.bzproj)...",
          accelerator: "CmdOrCtrl+S",
          click: () => {
            const win = BrowserWindow.getFocusedWindow() || windows.values().next().value;
            win?.webContents.send("browzarr:trigger-save-project");
          },
        },
        { type: "separator" },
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
          accelerator: process.platform === "darwin" ? "Cmd+Q" : "Alt+F4",
          role: "quit",
        },
      ],
    },
    {
      label: "视图(&V)",
      submenu: [
        { label: "刷新", accelerator: "CmdOrCtrl+R", role: "reload" },
        { label: "强制刷新", accelerator: "CmdOrCtrl+Shift+R", role: "forceReload" },
        { label: "开发者工具", accelerator: process.platform === "darwin" ? "Alt+Cmd+I" : "F12", role: "toggleDevTools" },
        { type: "separator" },
        { label: "实际大小", role: "resetZoom" },
        { label: "放大", role: "zoomIn" },
        { label: "缩小", role: "zoomOut" },
        { type: "separator" },
        { label: "全屏", accelerator: process.platform === "darwin" ? "Ctrl+Cmd+F" : "F11", role: "togglefullscreen" },
      ],
    },
    {
      label: "帮助(&H)",
      submenu: [
        {
          label: "本仓库 GitHub",
          click: () => shell.openExternal("https://github.com/layne1202/browzarr-desktop"),
        },
        {
          label: "原始上游仓库",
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
              message: "Browzarr Desktop v0.10.0",
              detail:
                "合著者 / 桌面版维护：layne1202\n" +
                "仓库：https://github.com/layne1202/browzarr-desktop\n\n" +
                "基于原始开源项目 EarthyScience/Browzarr v0.9 (Jeran Poehls, Apache-2.0) " +
                "与原生 Python netCDF4/HDF5/cftime 独立后端引擎构建。\n" +
                "免环境开箱即用，支持 Windows 64 位安装版与 macOS 构建。",
            });
          },
        },
      ],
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
ipcMain.handle("browzarr:open-multi-dialog", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return promptOpenMultiFiles(win);
});
ipcMain.handle("browzarr:open-project-dialog", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return promptOpenProject(win);
});
ipcMain.handle("browzarr:save-file-dialog", async (event, opts) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showSaveDialog(win, {
    title: opts?.title || "保存文件",
    defaultPath: opts?.defaultPath || "workspace.bzproj",
    filters: opts?.filters || [{ name: "All Files", extensions: ["*"] }],
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, String(opts?.content ?? ""), "utf8");
  return res.filePath;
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
ipcMain.on("browzarr:dropped-files", (event, filePaths) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed() && Array.isArray(filePaths) && filePaths.length > 0) {
    const valid = filePaths.filter((p) => p && fs.existsSync(p));
    if (valid.length === 1) {
      addRecentFile(valid[0]);
      win.webContents.send("browzarr:open-file", valid[0]);
    } else if (valid.length > 1) {
      win.webContents.send("browzarr:open-multi", valid);
    }
  }
});

// macOS Finder double-click support
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  openFileInApp(filePath);
});

// Single-instance lock: double-clicking another .nc opens a new window in the
// same process, sharing the single fast native NetCDF backend.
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
    if (process.platform !== "darwin") {
      stopBackend();
      app.quit();
    }
  });

  app.on("activate", () => {
    if (windows.size === 0 && backendPort) createWindow(null);
  });

  app.on("before-quit", () => {
    stopBackend();
  });

  process.on("exit", () => {
    stopBackend();
  });
}
