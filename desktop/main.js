const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const { execFileSync, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

const REPO_SLUG = "layne1202/pelagic";
const ALLOWED_UPDATE_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

function isAllowedUpdateUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ""));
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_UPDATE_HOSTS.has(host)) return false;
    if (host === "github.com") {
      return parsed.pathname.toLowerCase().startsWith(`/${REPO_SLUG.toLowerCase()}/`);
    }
    return true;
  } catch {
    return false;
  }
}

function isAllowedInstallerName(name) {
  const low = String(name || "").toLowerCase();
  if (process.platform === "win32") return low.endsWith(".exe");
  if (process.platform === "darwin") return low.endsWith(".dmg");
  return false;
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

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

function downloadUpdateFile(url, destPath, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error("Too many redirects"));
      return;
    }
    if (!isAllowedUpdateUrl(url)) {
      reject(new Error(`Blocked untrusted update URL: ${url}`));
      return;
    }
    let settled = false;
    let out = null;
    const fail = (err, resStream) => {
      if (settled) return;
      settled = true;
      try { if (resStream) resStream.destroy(); } catch {}
      try { if (out) out.destroy(); } catch {}
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}
      reject(err);
    };

    const req = https.get(
      url,
      { headers: { "User-Agent": `Pelagic/${app.getVersion()}` }, timeout: 60000 },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          let nextUrl = "";
          try {
            nextUrl = new URL(res.headers.location, url).href;
          } catch {
            res.resume();
            fail(new Error("Invalid redirect URL"), res);
            return;
          }
          res.resume();
          if (!isAllowedUpdateUrl(nextUrl)) {
            fail(new Error(`Blocked untrusted redirect URL: ${nextUrl}`), res);
            return;
          }
          settled = true;
          downloadUpdateFile(nextUrl, destPath, onProgress, redirects + 1).then(resolve, reject);
          return;
        }
        if (!res.statusCode || res.statusCode >= 400) {
          res.resume();
          fail(new Error(`HTTP ${res.statusCode}`), res);
          return;
        }
        const total = Number(res.headers["content-length"] || 0);
        let received = 0;
        out = fs.createWriteStream(destPath);
        const MAX_UPDATE_BYTES = 1024 * 1024 * 1024; // 1 GB safety cap
        res.on("data", (chunk) => {
          received += chunk.length;
          if (received > MAX_UPDATE_BYTES) {
            fail(new Error("Installer exceeds maximum allowed size"), res);
            return;
          }
          if (onProgress && total > 0) onProgress(received, total);
        });
        res.on("error", (err) => fail(err, res));
        out.on("error", (err) => fail(err, res));
        res.pipe(out);
        out.on("finish", () => {
          out.close((closeErr) => {
            if (settled) return;
            if (closeErr) {
              fail(closeErr, res);
              return;
            }
            settled = true;
            resolve({ path: destPath, bytes: received, expected: total });
          });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("下载超时")));
    req.on("error", (err) => fail(err, null));
  });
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
// Keep hardware WebGPU acceleration enabled across Windows & macOS GPUs
app.commandLine.appendSwitch("ignore-gpu-blocklist");

function logError(msg) {
  writeLog("ERROR", msg);
}

process.on("uncaughtException", (err) => {
  logError(`UNCAUGHT: ${err?.stack || err}`);
});
process.on("unhandledRejection", (err) => {
  logError(`UNHANDLED: ${err?.stack || err}`);
});

let backendProc = null;
let backendPort = null;
let stoppingBackend = false;
let shutdownInProgress = false;
const apiToken = crypto.randomBytes(32).toString("hex");
let pendingFiles = [];
const windows = new Set();

function isLocalBackendOrigin(urlStr) {
  if (!backendPort || typeof urlStr !== "string" || !urlStr) return false;
  try {
    return new URL(urlStr).origin === `http://127.0.0.1:${backendPort}`;
  } catch {
    return false;
  }
}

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
      if (stderrBuf.length > 65536) {
        stderrBuf = stderrBuf.slice(-65536);
      }
    });

    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectPromise(err);
      }
    });

    proc.on("exit", (code, sig) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectPromise(new Error(`Backend exited unexpectedly (code ${code}, signal ${sig}).\n${stderrBuf}`));
      } else if (!stoppingBackend) {
        const msg = `Native NetCDF backend exited unexpectedly (code ${code}, signal ${sig}).`;
        writeLog("ERROR", `${msg}\n${stderrBuf.slice(-2048)}`);
        const win = BrowserWindow.getFocusedWindow() || windows.values().next().value;
        if (win && !win.isDestroyed()) {
          const en = currentLang === "en";
          dialog.showMessageBox(win, {
            type: "error",
            title: en ? "Backend Crashed" : "数据引擎异常退出",
            message: en ? "The native NetCDF backend stopped unexpectedly." : "本地 NetCDF 数据引擎意外退出。",
            detail: en
              ? `Exit code: ${code}. Please restart Pelagic to resume loading datasets.`
              : `退出码：${code}。请重启 Pelagic 以继续读取数据文件。`,
          }).catch(() => {});
        }
      }
      backendProc = null;
    });
  });
}

function requestBackendShutdown(timeoutMs = 700) {
  return new Promise((resolve) => {
    if (!backendPort || !backendProc) {
      resolve();
      return;
    }
    let finished = false;
    const done = () => {
      if (!finished) {
        finished = true;
        resolve();
      }
    };
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: backendPort,
        path: "/api/nc/shutdown",
        method: "POST",
        headers: {
          "X-Browzarr-Token": apiToken,
          "Content-Length": "2",
          "Content-Type": "application/json",
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        res.on("end", done);
      }
    );
    req.on("timeout", () => { req.destroy(); done(); });
    req.on("error", done);
    req.write("{}");
    req.end();
  });
}

function stopBackend() {
  stoppingBackend = true;
  const proc = backendProc;
  const pid = proc?.pid;
  const tmpDir = backendTempDir;
  backendProc = null;
  backendTempDir = null;
  if (pid) {
    try {
      if (process.platform === "win32") {
        // Synchronous kill guarantees no orphan nc_server.exe processes survive app exit
        execFileSync("taskkill", ["/F", "/T", "/PID", String(pid)], {
          windowsHide: true,
          stdio: "ignore",
          timeout: 3000,
        });
      } else {
        process.kill(pid);
      }
    } catch {
      // process may already have exited cleanly
    }
  }
  if (tmpDir) {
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

  win.webContents.on("will-navigate", (event, navUrl) => {
    if (!isLocalBackendOrigin(navUrl)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(navUrl)) {
        shell.openExternal(navUrl);
      }
    }
  });

  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return; // ERR_ABORTED
    writeLog("ERROR", `did-fail-load (${errorCode}): ${errorDescription} url=${validatedURL}`);
    if (!win.isDestroyed()) {
      const en = currentLang === "en";
      dialog.showMessageBox(win, {
        type: "error",
        title: en ? "Page Load Failed" : "界面加载失败",
        message: en ? "Failed to load Pelagic UI." : "无法加载 Pelagic 界面。",
        detail: `${errorDescription} (${errorCode})`,
      }).catch(() => {});
    }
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
          label: en ? "Keyboard Shortcuts (?)" : "快捷键速查 (?)",
          click: () => sendAction("tool-shortcuts"),
        },
        {
          label: en ? "Send Feedback" : "用户反馈",
          click: () => sendAction("tool-feedback"),
        },
        {
          label: en ? "Check for Updates" : "检查更新",
          click: () => sendAction("tool-updates"),
        },
        { type: "separator" },
        {
          label: en ? "About Pelagic" : "关于 Pelagic",
          click: () => sendAction("tool-about"),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// IPC handlers
ipcMain.on("browzarr:get-token", (event) => {
  const frameUrl = event.senderFrame?.url || event.sender?.getURL?.() || "";
  event.returnValue = isLocalBackendOrigin(frameUrl) ? apiToken : "";
});
ipcMain.on("browzarr:get-total-mem-gb", (event) => {
  event.returnValue = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
});
ipcMain.on("pelagic:set-lang", (event, lang) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return;
  const next = lang === "en" ? "en" : "zh";
  if (next !== currentLang) {
    currentLang = next;
    buildAppMenu();
  }
});
ipcMain.handle("browzarr:open-dialog", (event) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return null;
  const win = BrowserWindow.fromWebContents(event.sender);
  return promptOpenFile(win);
});
ipcMain.handle("browzarr:open-multi-dialog", (event) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return null;
  const win = BrowserWindow.fromWebContents(event.sender);
  return promptOpenMultiFiles(win);
});
ipcMain.handle("browzarr:open-project-dialog", (event) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return null;
  const win = BrowserWindow.fromWebContents(event.sender);
  return promptOpenProject(win);
});
ipcMain.handle("browzarr:save-file-dialog", async (event, opts) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return null;
  const win = BrowserWindow.fromWebContents(event.sender);
  const content = String(opts?.content ?? "");
  if (Buffer.byteLength(content, "utf8") > 16 * 1024 * 1024) {
    throw new Error("File content exceeds maximum allowed size");
  }
  const res = await dialog.showSaveDialog(win, {
    title: String(opts?.title || "保存文件").slice(0, 120),
    defaultPath: String(opts?.defaultPath || "workspace.bzproj").slice(0, 260),
    filters: Array.isArray(opts?.filters) ? opts.filters : [{ name: "All Files", extensions: ["*"] }],
  });
  if (res.canceled || !res.filePath) return null;
  if (!opts?.skipWrite) {
    fs.writeFileSync(res.filePath, content, "utf8");
  }
  return res.filePath;
});
ipcMain.handle("pelagic:check-updates", async (event) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return { ok: false, error: "unauthorized" };
  const currentVer = app.getVersion();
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
        notes = rel.body ? String(rel.body).slice(0, 1200) : "";
        assets = Array.isArray(rel.assets) ? rel.assets : [];
      }
    } catch (e) {
      if (e?.statusCode === 404) {
        const tags = await fetchJson(`https://api.github.com/repos/${REPO_SLUG}/tags?per_page=10`);
        if (Array.isArray(tags) && tags.length > 0 && tags[0]?.name) {
          latestTag = String(tags[0].name).replace(/^v/i, "");
          htmlUrl = `https://github.com/${REPO_SLUG}/releases`;
        }
      } else {
        throw e;
      }
    }
    const hasUpdate = Boolean(latestTag && isNewerVersion(latestTag, currentVer));
    const wantExt = process.platform === "win32" ? ".exe" : process.platform === "darwin" ? ".dmg" : "";
    const installerAsset = wantExt
      ? assets.find((a) => typeof a?.name === "string" && a.name.toLowerCase().endsWith(wantExt) && a.browser_download_url)
      : null;
    return {
      ok: true,
      hasUpdate,
      currentVersion: currentVer,
      latestVersion: latestTag || currentVer,
      releaseUrl: htmlUrl,
      notes,
      assetName: installerAsset?.name || null,
      assetUrl: installerAsset?.browser_download_url || null,
      assetSize: installerAsset?.size || 0,
      assetDigest: typeof installerAsset?.digest === "string" ? installerAsset.digest : null,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("pelagic:download-update", async (event, payload) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) {
    return { ok: false, error: "unauthorized" };
  }
  const win = BrowserWindow.fromWebContents(event.sender);
  const requestedName = path.basename(String(payload?.name || ""));
  let dlDir = null;
  try {
    // Re-fetch authoritative release metadata directly in main process (never trust renderer URL/size/digest)
    const rel = await fetchJson(`https://api.github.com/repos/${REPO_SLUG}/releases/latest`);
    const assets = Array.isArray(rel?.assets) ? rel.assets : [];
    const wantExt = process.platform === "win32" ? ".exe" : process.platform === "darwin" ? ".dmg" : "";
    const installerAsset = assets.find(
      (a) =>
        typeof a?.name === "string" &&
        a.name.toLowerCase().endsWith(wantExt) &&
        (!requestedName || a.name === requestedName) &&
        typeof a.browser_download_url === "string"
    );
    if (!installerAsset) {
      return { ok: false, error: "No matching release installer found" };
    }
    const url = String(installerAsset.browser_download_url);
    const name = path.basename(String(installerAsset.name));
    const expectedSize = Number(installerAsset.size || 0);
    const expectedDigest = typeof installerAsset.digest === "string" ? installerAsset.digest.trim() : "";
    if (!isAllowedUpdateUrl(url) || !isAllowedInstallerName(name)) {
      return { ok: false, error: "Untrusted update download URL or filename" };
    }
    // Fail closed if release asset has no verified SHA-256 digest
    if (!/^sha256:[0-9a-f]{64}$/i.test(expectedDigest)) {
      return { ok: false, error: "Release asset is missing a required SHA-256 digest" };
    }
    dlDir = fs.mkdtempSync(path.join(app.getPath("temp"), "pelagic-update-"));
    const dest = path.join(dlDir, name);
    let lastPct = -1;
    const dl = await downloadUpdateFile(url, dest, (recv, total) => {
      const pct = total > 0 ? Math.floor((recv / total) * 100) : 0;
      if (pct !== lastPct && win && !win.isDestroyed()) {
        lastPct = pct;
        win.setProgressBar(total > 0 ? recv / total : -1);
        win.webContents.send("pelagic:update-progress", { pct, received: recv, total });
      }
    });
    if (win && !win.isDestroyed()) win.setProgressBar(-1);
    if (expectedSize && dl.bytes !== expectedSize) {
      try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch {}
      return { ok: false, error: "Downloaded installer size mismatch" };
    }
    const actualHex = await computeFileSha256(dest);
    if (`sha256:${actualHex}`.toLowerCase() !== expectedDigest.toLowerCase()) {
      try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch {}
      return { ok: false, error: "Downloaded installer SHA-256 verification failed" };
    }
    if (process.platform === "win32") {
      const installDir = path.dirname(process.execPath);
      if (/["\r\n]/.test(installDir)) {
        return { ok: false, error: "Invalid installation directory path" };
      }
      const child = spawn(dest, ["/S", `/D=${installDir}`], { detached: true, stdio: "ignore" });
      child.unref();
      setTimeout(() => app.quit(), 250);
    } else {
      await shell.openPath(dest);
    }
    return { ok: true };
  } catch (err) {
    if (win && !win.isDestroyed()) win.setProgressBar(-1);
    if (dlDir) {
      try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch {}
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("pelagic:load-prefs", (event) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return null;
  const prefsPath = path.join(app.getPath("userData"), "preferences.json");
  try {
    if (!fs.existsSync(prefsPath)) return null;
    const raw = fs.readFileSync(prefsPath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch (err) {
    try {
      const backup = path.join(app.getPath("userData"), `preferences.corrupt.${Date.now()}.json`);
      if (fs.existsSync(prefsPath)) fs.renameSync(prefsPath, backup);
    } catch {}
    writeLog("WARN", `Corrupt preferences.json backed up: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
});

ipcMain.handle("pelagic:save-prefs", (event, payload) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return { ok: false, error: "unauthorized" };
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "invalid payload" };
  }
  try {
    const json = JSON.stringify(payload, null, 2);
    if (Buffer.byteLength(json, "utf8") > 64 * 1024) {
      return { ok: false, error: "preferences too large" };
    }
    const prefsPath = path.join(app.getPath("userData"), "preferences.json");
    const tmpPath = `${prefsPath}.tmp`;
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    fs.writeFileSync(tmpPath, json, "utf8");
    fs.renameSync(tmpPath, prefsPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("pelagic:clear-prefs", (event) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return { ok: false, error: "unauthorized" };
  try {
    const prefsPath = path.join(app.getPath("userData"), "preferences.json");
    if (fs.existsSync(prefsPath)) fs.unlinkSync(prefsPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

const PELAGIC_FEEDBACK_URL =
  process.env.PELAGIC_FEEDBACK_URL ||
  "https://pelagic-feedback-api.layne12021.workers.dev/api/feedback";

async function postFeedbackRemote(record) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(PELAGIC_FEEDBACK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json().catch(() => ({}));
    return { ok: Boolean(data?.ok !== false), id: data?.id || record.id };
  } catch {
    return { ok: false, offline: true };
  } finally {
    clearTimeout(timer);
  }
}

async function flushFeedbackQueue() {
  try {
    const queuePath = path.join(app.getPath("userData"), "feedback_queue.jsonl");
    if (!fs.existsSync(queuePath)) return;
    const lines = fs
      .readFileSync(queuePath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    const remaining = [];
    for (const line of lines) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      const res = await postFeedbackRemote(rec);
      if (!res.ok) remaining.push(line);
    }
    if (remaining.length === 0) {
      fs.unlinkSync(queuePath);
    } else {
      fs.writeFileSync(queuePath, remaining.join("\n") + "\n", "utf8");
    }
  } catch {
    // Non-fatal background retry
  }
}

ipcMain.handle("pelagic:submit-feedback", async (event, payload) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return { ok: false, error: "unauthorized" };
  try {
    const record = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      username: String(payload?.username || "").trim().slice(0, 80),
      message: String(payload?.message || "").trim().slice(0, 4000),
      email: String(payload?.email || payload?.contact || "").trim().slice(0, 200),
      appVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
    };
    if (!record.message) return { ok: false, error: "empty" };
    const remote = await postFeedbackRemote(record);
    if (remote.ok) {
      flushFeedbackQueue().catch(() => {});
      return { ok: true, id: remote.id, mode: "online" };
    }
    const queuePath = path.join(app.getPath("userData"), "feedback_queue.jsonl");
    fs.mkdirSync(path.dirname(queuePath), { recursive: true });
    fs.appendFileSync(queuePath, JSON.stringify(record) + "\n", "utf8");
    return { ok: true, id: record.id, mode: "queued", queuePath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.on("browzarr:set-title", (event, title) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) win.setTitle(String(title || "Pelagic").slice(0, 180));
});
ipcMain.on("browzarr:dropped-file", (event, filePath) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed() && typeof filePath === "string" && NC_EXT_RE.test(filePath) && fs.existsSync(filePath)) {
    addRecentFile(filePath);
    win.webContents.send("browzarr:open-file", filePath);
  }
});
ipcMain.on("browzarr:dropped-files", (event, filePaths) => {
  if (!isLocalBackendOrigin(event.senderFrame?.url)) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed() && Array.isArray(filePaths) && filePaths.length > 0) {
    const valid = filePaths.filter((p) => typeof p === "string" && NC_EXT_RE.test(p) && fs.existsSync(p));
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
    setTimeout(() => { flushFeedbackQueue().catch(() => {}); }, 3500);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("activate", () => {
    if (windows.size === 0 && backendPort) createWindow(null);
  });

  app.on("before-quit", (event) => {
    if (!shutdownInProgress && backendProc) {
      event.preventDefault();
      shutdownInProgress = true;
      stoppingBackend = true;
      const proc = backendProc;
      Promise.race([
        requestBackendShutdown(600).then(
          () =>
            new Promise((resolve) => {
              if (!backendProc || proc.exitCode !== null) return resolve();
              proc.once("exit", resolve);
            })
        ),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]).finally(() => {
        stopBackend();
        app.quit();
      });
      return;
    }
    stopBackend();
  });

  process.on("exit", () => {
    stopBackend();
  });
}
