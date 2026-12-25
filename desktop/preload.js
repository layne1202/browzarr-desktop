const { contextBridge, ipcRenderer, webUtils } = require("electron");

const apiToken = ipcRenderer.sendSync("browzarr:get-token");

contextBridge.exposeInMainWorld("browzarrDesktop", {
  isDesktop: true,
  apiToken,
  openFileDialog: () => ipcRenderer.invoke("browzarr:open-dialog"),
  setTitle: (title) => ipcRenderer.send("browzarr:set-title", String(title || "Browzarr")),
  onOpenFile: (callback) => {
    if (typeof callback !== "function") return () => {};
    const handler = (_event, filePath) => callback(filePath);
    ipcRenderer.on("browzarr:open-file", handler);
    return () => ipcRenderer.removeListener("browzarr:open-file", handler);
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
});

// Intercept drag-and-drop of local .nc files onto the desktop window so they
// load through the fast native Python NetCDF-C backend instead of WASM.
window.addEventListener(
  "drop",
  (event) => {
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const first = files[0];
    const name = first?.name || "";
    if (!/\.(nc|nc3|nc4|netcdf)$/i.test(name)) return;
    let filePath = "";
    try {
      filePath = webUtils.getPathForFile(first);
    } catch {
      filePath = first.path || "";
    }
    if (filePath) {
      event.preventDefault();
      event.stopPropagation();
      ipcRenderer.send("browzarr:dropped-file", filePath);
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
