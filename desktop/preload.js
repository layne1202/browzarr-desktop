const { contextBridge, ipcRenderer, webUtils } = require("electron");

const apiToken = ipcRenderer.sendSync("browzarr:get-token");
const totalMemGB = ipcRenderer.sendSync("browzarr:get-total-mem-gb") || 0;

// Buffer early IPC open events arriving before React mounts StoreInitializer
const pending = {
  file: [],
  multi: [],
  project: [],
};
const listeners = {
  file: new Set(),
  multi: new Set(),
  project: new Set(),
};

ipcRenderer.on("browzarr:open-file", (_event, filePath) => {
  if (listeners.file.size === 0) pending.file.push(filePath);
  else listeners.file.forEach((cb) => cb(filePath));
});
ipcRenderer.on("browzarr:open-multi", (_event, filePaths) => {
  if (listeners.multi.size === 0) pending.multi.push(filePaths);
  else listeners.multi.forEach((cb) => cb(filePaths));
});
ipcRenderer.on("browzarr:open-project", (_event, content, filePath) => {
  if (listeners.project.size === 0) pending.project.push([content, filePath]);
  else listeners.project.forEach((cb) => cb(content, filePath));
});

contextBridge.exposeInMainWorld("browzarrDesktop", {
  isDesktop: true,
  platform: process.platform,
  totalMemGB,
  apiToken,
  openFileDialog: () => ipcRenderer.invoke("browzarr:open-dialog"),
  openMultiFileDialog: () => ipcRenderer.invoke("browzarr:open-multi-dialog"),
  openProjectDialog: () => ipcRenderer.invoke("browzarr:open-project-dialog"),
  saveFileDialog: (opts) => ipcRenderer.invoke("browzarr:save-file-dialog", opts),
  submitFeedback: (payload) => ipcRenderer.invoke("pelagic:submit-feedback", payload),
  loadPrefs: () => ipcRenderer.invoke("pelagic:load-prefs"),
  savePrefs: (payload) => ipcRenderer.invoke("pelagic:save-prefs", payload),
  clearPrefs: () => ipcRenderer.invoke("pelagic:clear-prefs"),
  checkUpdates: () => ipcRenderer.invoke("pelagic:check-updates"),
  downloadUpdate: (payload) => ipcRenderer.invoke("pelagic:download-update", payload),
  onUpdateProgress: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = (_event, info) => callback(info);
    ipcRenderer.on("pelagic:update-progress", handler);
    return () => ipcRenderer.removeListener("pelagic:update-progress", handler);
  },
  setTitle: (title) => ipcRenderer.send("browzarr:set-title", String(title || "Pelagic")),
  setLanguage: (lang) => ipcRenderer.send("pelagic:set-lang", lang === "en" ? "en" : "zh"),
  onOpenFile: (callback) => {
    if (typeof callback !== "function") return () => {};
    listeners.file.add(callback);
    while (pending.file.length) callback(pending.file.shift());
    return () => listeners.file.delete(callback);
  },
  onOpenMultiFiles: (callback) => {
    if (typeof callback !== "function") return () => {};
    listeners.multi.add(callback);
    while (pending.multi.length) callback(pending.multi.shift());
    return () => listeners.multi.delete(callback);
  },
  onOpenProject: (callback) => {
    if (typeof callback !== "function") return () => {};
    listeners.project.add(callback);
    while (pending.project.length) {
      const [content, fp] = pending.project.shift();
      callback(content, fp);
    }
    return () => listeners.project.delete(callback);
  },
  onTriggerSaveProject: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = () => callback();
    ipcRenderer.on("browzarr:trigger-save-project", handler);
    return () => ipcRenderer.removeListener("browzarr:trigger-save-project", handler);
  },
  onMenuAction: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = (_event, action) => callback(action);
    ipcRenderer.on("browzarr:action", handler);
    return () => ipcRenderer.removeListener("browzarr:action", handler);
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
});

// Intercept drag-and-drop of single or multiple local .nc files
window.addEventListener(
  "drop",
  (event) => {
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const ncPaths = [];
    for (const f of Array.from(files)) {
      if (!/\.(nc|nc3|nc4|netcdf)$/i.test(f?.name || "")) continue;
      let fp = "";
      try {
        fp = webUtils.getPathForFile(f);
      } catch {
        fp = f.path || "";
      }
      if (fp) ncPaths.push(fp);
    }
    if (ncPaths.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      if (ncPaths.length === 1) ipcRenderer.send("browzarr:dropped-file", ncPaths[0]);
      else ipcRenderer.send("browzarr:dropped-files", ncPaths);
    }
  },
  true
);

window.addEventListener(
  "dragover",
  (event) => {
    if (event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
    }
  },
  false
);
