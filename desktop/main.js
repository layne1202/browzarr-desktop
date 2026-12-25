const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

const REPO_SLUG = "layne1202/pelagic";

function parseSemver(v) {
  const m = String(v || "").replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function isNewerVersion(latest, current) {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}

function fetchJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": `Pelagic/${app.getVersion()}`,
          Accept: "application/vnd.github+json",
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.on("data", (c) => { data += c.toString("utf8"); });
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
          } else {
            const err = new Error(`HTTP ${res.statusCode}`);
            err.statusCode = res.statusCode;
            reject(err);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.on("error", reject);
  });
}

function downloadFileWithRedirects(url, destPath, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error("Too many redirects"));
      return;
    }
    const req = https.get(
      url,
      { headers: { "User-Agent": `Pelagic/${app.getVersion()}` }, timeout: 60000 },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          downloadFileWithRedirects(res.headers.location, destPath, onProgress, redirects + 1).then(resolve, reject);
          return;
        }
        if (!res.statusCode || res.statusCode >= 400) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const total = Number(res.headers["content-length"] || 0);
        let received = 0;
        const out = fs.createWriteStream(destPath);
        res.on("data", (chunk) => {
          received += chunk.length;
          if (onProgress && total > 0) onProgress(received, total);
        });
        res.pipe(out);
        out.on("finish", () => {
          out.close(() => resolve({ path: destPath, bytes: received, expected: total }));
        });
        out.on("error", (err) => {
          try { fs.unlinkSync(destPath); } catch {}
          reject(err);
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("下载超时")));
    req.on("error", reject);
  });
}

async function checkForUpdates(parentWin) {
  const currentVer = app.getVersion();
  const en = currentLang === "en";
  const win = parentWin || BrowserWindow.getFocusedWindow() || windows.values().next().value;
  try {
    let latestTag = null;
    let htmlUrl = `https://github.com/${REPO_SLUG}/releases`;
    let notes = "";
    let assets = [];

    try {
      const rel = await fetchJson(`https://api.github.com/repos/${REPO_SLUG}/releases/latest`);
      if (rel?.tag_name) {
        latestTag = String(rel.tag_name).replace(/^v/i, "");
        htmlUrl = rel.html_url || htmlUrl;
        notes = rel.body ? String(rel.body).slice(0, 320) : "";
        assets = Array.isArray(rel.assets) ? rel.assets : [];
      }
    } catch (e) {
      if (e?.statusCode === 404) {
        const tags = await fetchJson(`https://api.github.com/repos/${REPO_SLUG}/tags?per_page=10`);
        if (Array.isArray(tags) && tags.length > 0 && tags[0]?.name) {
          latestTag = String(tags[0].name).replace(/^v/i, "");
          htmlUrl = `https://github.com/${REPO_SLUG}`;
        }
      } else {
        throw e;
      }
    }

    if (!latestTag || !isNewerVersion(latestTag, currentVer)) {
      await dialog.showMessageBox(win, {
        type: "info",
        title: en ? "Check for Updates" : "检查更新",
        message: en ? `You're up to date (v${currentVer})` : `当前已是最新版本 (v${currentVer})`,
        buttons: [en ? "OK" : "确定"],
      });
      return;
    }

    const wantExt = process.platform === "win32" ? ".exe" : process.platform === "darwin" ? ".dmg" : "";
    const installerAsset = wantExt
      ? assets.find((a) => typeof a?.name === "string" && a.name.toLowerCase().endsWith(wantExt) && a.browser_download_url)
      : null;

    if (!installerAsset) {
      const resp = await dialog.showMessageBox(win, {
        type: "info",
        title: en ? "Update Available" : "发现新版本",
        message: en ? `New version v${latestTag} available (current v${currentVer})` : `发现新版本 v${latestTag}（当前 v${currentVer}）`,
        detail: notes || (en ? "Open GitHub Releases to download." : "点击「前往下载」打开 GitHub 发布页面。"),
        buttons: [en ? "Download Page" : "前往下载", en ? "Later" : "稍后"],
        defaultId: 0,
        cancelId: 1,
      });
      if (resp.response === 0) shell.openExternal(htmlUrl);
      return;
    }

    const resp = await dialog.showMessageBox(win, {
      type: "info",
      title: en ? "Update Available" : "发现新版本",
      message: en ? `New version v${latestTag} available (current v${currentVer})` : `发现新版本 v${latestTag}（当前 v${currentVer}）`,
      detail: `${notes ? notes + "\n\n" : ""}${en ? "Download and install automatically now?" : "是否立即自动下载并安装更新？"}`,
      buttons: [en ? "Download & Install" : "立即下载并安装", en ? "Release Page" : "前往网页", en ? "Later" : "稍后"],
      defaultId: 0,
      cancelId: 2,
    });
    if (resp.response === 1) {
      shell.openExternal(htmlUrl);
      return;
    }
    if (resp.response !== 0) return;

    const dest = path.join(app.getPath("temp"), installerAsset.name);
    const origTitle = win?.getTitle() || "Pelagic";
    let lastPct = -1;
    const dl = await downloadFileWithRedirects(installerAsset.browser_download_url, dest, (recv, total) => {
      const pct = Math.floor((recv / total) * 100);
      if (pct !== lastPct && win && !win.isDestroyed()) {
        lastPct = pct;
        win.setProgressBar(recv / total);
        win.setTitle(en ? `Downloading update ${pct}% — Pelagic` : `正在下载更新 ${pct}% — Pelagic`);
      }
    });
    if (win && !win.isDestroyed()) {
      win.setProgressBar(-1);
      win.setTitle(origTitle);
    }
    if (installerAsset.size && dl.bytes !== installerAsset.size) {
      throw new Error(en ? "Downloaded installer size mismatch" : "安装包下载不完整，请重试");
    }

    if (process.platform === "win32") {
      const installDir = path.dirname(process.execPath);
      const child = spawn(dest, ["/S", `/D=${installDir}`], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      app.quit();
    } else {
      await shell.openPath(dest);
    }
  } catch (err) {
    if (win && !win.isDestroyed()) win.setProgressBar(-1);
    await dialog.showMessageBox(win, {
      type: "warning",
      title: en ? "Update Check Failed" : "检查更新失败",
      message: en ? "Unable to reach GitHub update server" : "暂时无法完成更新检测或下载",
      detail: err instanceof Error ? err.message : String(err),
      buttons: [en ? "OK" : "确定"],
    });
  }
}

function sendAction(action) {
  const win = BrowserWindow.getFocusedWindow() || windows.values().next().value;
  win?.webContents.send("browzarr:action", action);
}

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

function writeLog(level, msg) {
  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, "pelagic.log");
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      const oldPath = path.join(logDir, "pelagic.old.log");
      try { fs.rmSync(oldPath, { force: true }); } catch {}
      fs.renameSync(logPath, oldPath);
    }
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] [${level}] ${msg}\n`, "utf8");
  } catch {
    // ignore logging failure
  }
}

function getBackendPaths() {
  const outDir = resolveResource("out", path.resolve(__dirname, "..", "out"));
  const binName = process.platform === "win32" ? "nc_server.exe" : "nc_server";
  // Prefer --onedir layout (instant cold start, zero temp extraction) over legacy --onefile
  const onedirBin = resolveResource(
    path.join("backend", "bin", "nc_server", binName),
    path.resolve(__dirname, "backend", "bin", "nc_server", binName)
  );
  const onefileBin = resolveResource(
    path.join("backend", "bin", binName),
    path.resolve(__dirname, "backend", "bin", binName)
  );
  const isOnedir = fs.existsSync(onedirBin);
  const bundledBin = isOnedir ? onedirBin : onefileBin;
  const serverPy = resolveResource(
    path.join("backend", "nc_server.py"),
    path.resolve(__dirname, "backend", "nc_server.py")
  );
  return { outDir, bundledBin, serverPy, isOnedir };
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

let backendTempDir = null;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function getBackendTempBase() {
  // Prefer a folder next to the executable (keeps extraction off C: when installed on E:/D:),
  // falling back to OS temp under a dedicated pelagic_pyi directory.
  if (app.isPackaged && process.platform === "win32") {
    const appTmp = path.join(path.dirname(process.execPath), "_pyi_tmp");
    try {
      fs.mkdirSync(appTmp, { recursive: true });
      const probe = path.join(appTmp, `.w_${process.pid}`);
      fs.writeFileSync(probe, "");
      fs.unlinkSync(probe);
      return appTmp;
    } catch {
      // Program Files / read-only install dir: fall back to user temp
    }
  }
  const fallback = path.join(app.getPath("temp"), "pelagic_pyi");
  try {
    fs.mkdirSync(fallback, { recursive: true });
  } catch {}
  return fallback;
}

function cleanupStaleBackendTemps(baseDir) {
  try {
    if (!baseDir || !fs.existsSync(baseDir)) return;
    for (const name of fs.readdirSync(baseDir)) {
      const m = /^p_(\d+)$/.exec(name);
      if (!m) continue;
      const ownerPid = Number(m[1]);
      if (ownerPid !== process.pid && !isPidAlive(ownerPid)) {
        try {
          fs.rmSync(path.join(baseDir, name), { recursive: true, force: true });
        } catch {}
      }
    }
  } catch {}
}

function startBackend() {
  return new Promise((resolvePromise, rejectPromise) => {
    const { outDir, bundledBin, serverPy, isOnedir } = getBackendPaths();
    if (!fs.existsSync(outDir)) {
      const msg = `Pelagic frontend bundle not found: ${outDir}`;
      writeLog("ERROR", msg);
      rejectPromise(new Error(msg));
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
      const msg = `Native NetCDF backend not found (checked ${bundledBin} and ${serverPy})`;
      writeLog("ERROR", msg);
      rejectPromise(new Error(msg));
      return;
    }

    const childEnv = { ...process.env };
    // Only allocate _pyi_tmp extraction dir for legacy --onefile binaries
    if (!isOnedir && fs.existsSync(bundledBin) && process.platform === "win32") {
      const tempBase = getBackendTempBase();
      cleanupStaleBackendTemps(tempBase);
      backendTempDir = path.join(tempBase, `p_${process.pid}`);
      try {
        fs.mkdirSync(backendTempDir, { recursive: true });
      } catch {}
      childEnv.TEMP = backendTempDir;
      childEnv.TMP = backendTempDir;
    }

    writeLog("INFO", `Starting backend (${isOnedir ? "onedir" : "legacy"}): ${cmd}`);
    const proc = spawn(cmd, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: childEnv,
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
    }, 45000);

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
  const proc = backendProc;
  const pid = proc?.pid;
  const tmpDir = backendTempDir;
  backendProc = null;
  backendTempDir = null;
  if (pid) {
    try {
      if (process.platform === "win32") {
        // Kill PyInstaller onefile bootloader + child nc_server.exe tree cleanly
        const killer = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" });
        if (tmpDir) {
          killer.once("exit", () => {
            try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
          });
        }
      } else {
        process.kill(pid);
      }
    } catch {
      // ignore
    }
  }
  if (tmpDir && process.platform !== "win32") {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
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
    title: "Pelagic",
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
        win.setTitle(`${path.basename(initialFile)} — Pelagic`);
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
    title: "打开 Pelagic 工程文件 (.bzproj)",
    properties: ["openFile"],
    filters: [{ name: "Pelagic 工程文件", extensions: ["bzproj", "json"] }],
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

let currentLang = "zh";

function buildAppMenu() {
  const en = currentLang === "en";
  const recents = readRecentFiles();
  const recentItems = recents.length
    ? [
        ...recents.map((p) => ({
          label: `${path.basename(p)}  (${path.dirname(p)})`,
          click: () => openFileInApp(p),
        })),
        { type: "separator" },
        {
          label: en ? "Clear Recent Files" : "清空最近记录",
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
    : [{ label: en ? "(None)" : "（无）", enabled: false }];

  const template = [
    {
      label: en ? "File(&F)" : "文件(&F)",
      submenu: [
        {
          label: en ? "Open NetCDF File(&O)..." : "打开 NetCDF 文件(&O)...",
          accelerator: "CmdOrCtrl+O",
          click: () => promptOpenFile(),
        },
        {
          label: en ? "Merge Multi-File Time Series(&M)..." : "多文件合并时间维(&M)...",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => promptOpenMultiFiles(),
        },
        { type: "separator" },
        {
          label: en ? "Open Project (.bzproj)..." : "打开工程 (.bzproj)...",
          click: () => promptOpenProject(),
        },
        {
          label: en ? "Save Project (.bzproj)..." : "保存工程 (.bzproj)...",
          accelerator: "CmdOrCtrl+S",
          click: () => {
            const win = BrowserWindow.getFocusedWindow() || windows.values().next().value;
            win?.webContents.send("browzarr:trigger-save-project");
          },
        },
        { type: "separator" },
        {
          label: en ? "New Window(&N)" : "新建窗口(&N)",
          accelerator: "CmdOrCtrl+N",
          click: () => createWindow(null),
        },
        {
          label: en ? "Open Recent" : "最近打开",
          submenu: recentItems,
        },
        { type: "separator" },
        {
          label: en ? "Quit(&Q)" : "退出(&Q)",
          accelerator: process.platform === "darwin" ? "Cmd+Q" : "Alt+F4",
          role: "quit",
        },
      ],
    },
    {
      label: en ? "View(&V)" : "视图(&V)",
      submenu: [
        { label: en ? "Sphere Globe" : "球面地球", click: () => sendAction("view-sphere") },
        { label: en ? "Flat Map" : "平面地图", click: () => sendAction("view-flat") },
        { label: en ? "3D Volume" : "3D 体渲染", click: () => sendAction("view-volume") },
        {
          label: en ? "Camera Angles" : "视角",
          submenu: [
            {
              label: en ? "Flat Map" : "平面视图",
              submenu: [
                { label: en ? "Default (Native)" : "默认视角", click: () => sendAction("cam-flat-default") },
                { label: en ? "North Polar" : "北极俯视", click: () => sendAction("cam-flat-npole") },
                { label: en ? "South Polar" : "南极俯视", click: () => sendAction("cam-flat-spole") },
              ],
            },
            {
              label: en ? "Sphere Globe" : "球面视图",
              submenu: [
                { label: en ? "Default (Prime Meridian)" : "默认视角", click: () => sendAction("cam-sphere-default") },
                { label: en ? "East Asia / China" : "东亚 · 中国", click: () => sendAction("cam-sphere-china") },
                { label: en ? "North Pole" : "北极", click: () => sendAction("cam-sphere-north") },
                { label: en ? "South Pole" : "南极", click: () => sendAction("cam-sphere-south") },
              ],
            },
            {
              label: en ? "3D Volume" : "体渲染",
              submenu: [
                { label: en ? "Isometric 3/4 (Default)" : "等轴测 3/4（默认）", click: () => sendAction("cam-vol-iso") },
                { label: en ? "Top (Map Surface)" : "俯视（顶面）", click: () => sendAction("cam-vol-top") },
                { label: en ? "Front (Lon–Depth)" : "正视（经度-深度）", click: () => sendAction("cam-vol-front") },
                { label: en ? "Side (Lat–Depth)" : "侧视（纬度-深度）", click: () => sendAction("cam-vol-side") },
                { label: en ? "Bottom (Seafloor)" : "仰视（海底）", click: () => sendAction("cam-vol-bottom") },
                { label: en ? "Back" : "背视", click: () => sendAction("cam-vol-back") },
              ],
            },
          ],
        },
        { type: "separator" },
        { label: en ? "Reload" : "刷新", accelerator: "CmdOrCtrl+R", role: "reload" },
        { label: en ? "Force Reload" : "强制刷新", accelerator: "CmdOrCtrl+Shift+R", role: "forceReload" },
        { label: en ? "Developer Tools" : "开发者工具", accelerator: process.platform === "darwin" ? "Alt+Cmd+I" : "F12", role: "toggleDevTools" },
        { type: "separator" },
        { label: en ? "Actual Size" : "实际大小", role: "resetZoom" },
        { label: en ? "Zoom In" : "放大", role: "zoomIn" },
        { label: en ? "Zoom Out" : "缩小", role: "zoomOut" },
        { type: "separator" },
        { label: en ? "Toggle Full Screen" : "全屏", accelerator: process.platform === "darwin" ? "Ctrl+Cmd+F" : "F11", role: "togglefullscreen" },
      ],
    },
    {
      label: en ? "Tools(&T)" : "工具(&T)",
      submenu: [
        { label: en ? "Stats & Compute" : "统计与运算", click: () => sendAction("tool-stats") },
        { type: "separator" },
        { label: en ? "Array Grid" : "数组表格", accelerator: "CmdOrCtrl+G", click: () => sendAction("tool-grid") },
        { label: en ? "Split Compare" : "分屏对比", click: () => sendAction("tool-split") },
        { label: en ? "Dual-File Diff" : "双文件差值", click: () => sendAction("tool-diff") },
        { label: en ? "Vector Overlay" : "矢量场叠加", click: () => sendAction("tool-vector") },
        { label: en ? "T-S Diagram" : "T-S 图", click: () => sendAction("tool-ts") },
        { type: "separator" },
        { label: en ? "Dataset Metadata" : "数据集元数据", click: () => sendAction("tool-meta") },
        { label: en ? "Export Python Script" : "导出 Python 脚本", click: () => sendAction("tool-python") },
        { type: "separator" },
        { label: en ? "Command Palette" : "命令面板", accelerator: "CmdOrCtrl+K", click: () => sendAction("tool-cmd") },
      ],
    },
    {
      label: en ? "Help(&H)" : "帮助(&H)",
      submenu: [
        {
          label: en ? "Send Feedback" : "用户反馈",
          click: () => sendAction("tool-feedback"),
        },
        {
          label: en ? "Check for Updates" : "检查更新",
          click: () => checkForUpdates(),
        },
        {
          label: en ? "About Pelagic" : "关于 Pelagic",
          click: () => {
            dialog.showMessageBox({
              type: "info",
              title: en ? "About Pelagic" : "关于 Pelagic",
              message: `Pelagic v${app.getVersion()}`,
              detail: en
                ? "Author: layne\n\n© 2026 layne · Powered by WebGPU and native netCDF4/HDF5 engine."
                : "作者：layne\n\n© 2026 layne · 基于 WebGPU 与独立原生 netCDF4/HDF5 引擎构建。",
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
ipcMain.on("browzarr:get-total-mem-gb", (event) => {
  event.returnValue = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
});
ipcMain.on("pelagic:set-lang", (_event, lang) => {
  const next = lang === "en" ? "en" : "zh";
  if (next !== currentLang) {
    currentLang = next;
    buildAppMenu();
  }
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
ipcMain.handle("pelagic:submit-feedback", async (_event, payload) => {
  try {
    const queuePath = path.join(app.getPath("userData"), "feedback_queue.jsonl");
    fs.mkdirSync(path.dirname(queuePath), { recursive: true });
    const record = {
      id: crypto.randomBytes(6).toString("hex"),
      timestamp: new Date().toISOString(),
      username: String(payload?.username || "").trim().slice(0, 80),
      message: String(payload?.message || "").trim().slice(0, 4000),
      email: String(payload?.email || payload?.contact || "").trim().slice(0, 200),
      appVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
    };
    if (!record.message) return { ok: false, error: "empty" };
    fs.appendFileSync(queuePath, JSON.stringify(record) + "\n", "utf8");
    return { ok: true, id: record.id, queuePath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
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
      dialog.showErrorBox("Pelagic 启动失败", err instanceof Error ? err.message : String(err));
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
