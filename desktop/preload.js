const { contextBridge, ipcRenderer, webUtils } = require("electron");

const apiToken = ipcRenderer.sendSync("browzarr:get-token");

contextBridge.exposeInMainWorld("browzarrDesktop", {
  isDesktop: true,
  platform: process.platform,
  apiToken,
  openFileDialog: () => ipcRenderer.invoke("browzarr:open-dialog"),
  openMultiFileDialog: () => ipcRenderer.invoke("browzarr:open-multi-dialog"),
  openProjectDialog: () => ipcRenderer.invoke("browzarr:open-project-dialog"),
  saveFileDialog: (opts) => ipcRenderer.invoke("browzarr:save-file-dialog", opts),
  setTitle: (title) => ipcRenderer.send("browzarr:set-title", String(title || "Browzarr")),
  onOpenFile: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = (_event, filePath) => callback(filePath);
    ipcRenderer.on("browzarr:open-file", handler);
    return () => ipcRenderer.removeListener("browzarr:open-file", handler);
  },
  onOpenMultiFiles: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = (_event, filePaths) => callback(filePaths);
    ipcRenderer.on("browzarr:open-multi", handler);
    return () => ipcRenderer.removeListener("browzarr:open-multi", handler);
  },
  onOpenProject: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = (_event, content, filePath) => callback(content, filePath);
    ipcRenderer.on("browzarr:open-project", handler);
    return () => ipcRenderer.removeListener("browzarr:open-project", handler);
  },
  onTriggerSaveProject: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = () => callback();
    ipcRenderer.on("browzarr:trigger-save-project", handler);
    return () => ipcRenderer.removeListener("browzarr:trigger-save-project", handler);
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
