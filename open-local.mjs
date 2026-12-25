#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  createReadStream,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  closeSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { basename, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const OUT_DIR = resolve(__dirname, "out");
const STATE_FILE = resolve(__dirname, ".local-server.json");
const HOST = "127.0.0.1";
const PREFERRED_PORT = Number(process.env.BROWZARR_PORT || 3838);
const BLOB_LIMIT_BYTES = Number(process.env.BROWZARR_BLOB_LIMIT_MB || 128) * 1024 * 1024;
const MAX_JSON_BODY = 64 * 1024;
const SERVER_ID = "browzarr-local-fast-v2";
const DIRECT_READ_THRESHOLD = 4 * 1024 * 1024; // serve <= 4 MiB Range reads from cached fd without new stream

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".glsl": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return null;
  }
}

function writeState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
}

function removeStateIfOwned(pid) {
  try {
    const s = readState();
    if (s && s.pid === pid) unlinkSync(STATE_FILE);
  } catch {
    // ignore
  }
}

function findAvailablePort(startPort, maxRetries = 50) {
  return new Promise((res, rej) => {
    if (maxRetries <= 0) {
      rej(new Error("Could not find an available localhost port."));
      return;
    }
    const s = createServer();
    s.listen(startPort, HOST, () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
    s.on("error", () => {
      findAvailablePort(startPort + 1, maxRetries - 1).then(res, rej);
    });
  });
}

function parseRange(rangeHeader, fileSize) {
  if (!rangeHeader || !rangeHeader.startsWith("bytes=")) return null;
  const spec = rangeHeader.slice(6).split(",")[0].trim();
  const dash = spec.indexOf("-");
  if (dash === -1) return null;
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (startStr === "" && endStr === "") return null;

  let start;
  let end;
  if (startStr === "") {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === "" ? fileSize - 1 : Number(endStr);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= fileSize || end < start) {
      return { invalid: true };
    }
    end = Math.min(end, fileSize - 1);
  }
  return { start, end };
}

function readJsonBody(req) {
  return new Promise((res, rej) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BODY) {
        rej(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        res(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        rej(err);
      }
    });
    req.on("error", rej);
  });
}

function sendJson(res, status, obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": payload.length,
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function getEntryStatAndFd(entry) {
  let st;
  try {
    st = statSync(entry.path);
    if (!st.isFile()) return null;
  } catch {
    closeEntryFd(entry);
    return null;
  }
  // Re-open fd if missing or file was modified/replaced
  if (entry.fd !== null && (entry.size !== st.size || entry.mtimeMs !== st.mtimeMs)) {
    closeEntryFd(entry);
  }
  entry.size = st.size;
  entry.mtimeMs = st.mtimeMs;
  if (entry.fd === null) {
    try {
      entry.fd = openSync(entry.path, "r");
    } catch {
      entry.fd = null;
    }
  }
  return { size: st.size, mtimeMs: st.mtimeMs, fd: entry.fd };
}

function closeEntryFd(entry) {
  if (entry && entry.fd !== null) {
    try {
      closeSync(entry.fd);
    } catch {
      // ignore
    }
    entry.fd = null;
  }
}

function serveDataFile(req, res, entry, options = {}) {
  const info = getEntryStatAndFd(entry);
  if (!info) {
    res.writeHead(404);
    res.end("File not found");
    return;
  }

  const total = info.size;
  const etag = `W/"${total.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const commonHeaders = {
    "Accept-Ranges": "bytes",
    "Cache-Control": options.allowCache ? "private, max-age=300" : "no-store",
    ETag: etag,
    "Content-Type": "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
  };

  if (req.method === "HEAD") {
    res.writeHead(200, { ...commonHeaders, "Content-Length": total });
    res.end();
    return;
  }

  const range = parseRange(req.headers.range, total);
  if (range?.invalid) {
    res.writeHead(416, { ...commonHeaders, "Content-Range": `bytes */${total}` });
    res.end();
    return;
  }

  if (range) {
    const { start, end } = range;
    const len = end - start + 1;
    res.writeHead(206, {
      ...commonHeaders,
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": len,
    });
    // Fast path: reuse persistent fd for small/medium Range reads
    if (info.fd !== null && len <= DIRECT_READ_THRESHOLD) {
      try {
        const buf = Buffer.allocUnsafe(len);
        let offset = 0;
        while (offset < len) {
          const n = readSync(info.fd, buf, offset, len - offset, start + offset);
          if (n === 0) break;
          offset += n;
        }
        res.end(offset === len ? buf : buf.subarray(0, offset));
        return;
      } catch {
        closeEntryFd(entry);
      }
    }
    const stream = createReadStream(entry.path, { start, end, highWaterMark: 1024 * 1024 });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
    return;
  }

  res.writeHead(200, { ...commonHeaders, "Content-Length": total });
  const stream = createReadStream(entry.path, { highWaterMark: 1024 * 1024 });
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

function cacheControlForStatic(pathname, fallbackHtml) {
  if (fallbackHtml || pathname === "/" || pathname.endsWith(".html")) {
    return "no-cache";
  }
  if (pathname.startsWith("/_next/static/") || pathname === "/netcdf4-wasm.wasm") {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=3600";
}

async function runServer() {
  const port = await findAvailablePort(PREFERRED_PORT);
  const token = randomBytes(32).toString("hex");
  /** @type {Map<string, { id: string, path: string, fd: number|null, size: number, mtimeMs: number }>} */
  const filesById = new Map();
  /** @type {Map<string, string>} lowercased resolved file path -> id */
  const idByPath = new Map();

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${HOST}:${port}`);
    const pathname = reqUrl.pathname;

    if (pathname === "/__health") {
      sendJson(res, 200, { ok: true, id: SERVER_ID, port, files: filesById.size });
      return;
    }

    if (pathname === "/__register" && req.method === "POST") {
      if (req.headers["x-browzarr-token"] !== token) {
        sendJson(res, 403, { ok: false, error: "Forbidden" });
        return;
      }
      try {
        const body = await readJsonBody(req);
        if (!body || typeof body.path !== "string" || !body.path.trim()) {
          sendJson(res, 400, { ok: false, error: "Missing path" });
          return;
        }
        const resolved = resolve(body.path);
        const st = statSync(resolved);
        if (!st.isFile()) {
          sendJson(res, 400, { ok: false, error: "Path is not a file" });
          return;
        }
        const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
        let fileId = idByPath.get(key);
        let entry = fileId ? filesById.get(fileId) : undefined;
        if (!entry) {
          fileId = randomBytes(16).toString("hex");
          entry = { id: fileId, path: resolved, fd: null, size: st.size, mtimeMs: st.mtimeMs };
          idByPath.set(key, fileId);
          filesById.set(fileId, entry);
        }
        // Choose fast single-stream blob load for <= 128 MB files,
        // or HTTP Range streaming for larger files (or explicit --range).
        const requestedMode = body.mode === "range" || body.mode === "blob" ? body.mode : "auto";
        const mode =
          requestedMode === "auto"
            ? (st.size <= BLOB_LIMIT_BYTES ? "blob" : "range")
            : requestedMode;

        const baseName = basename(resolved);
        const encodedName = encodeURIComponent(baseName);
        const datasetUrl = `http://${HOST}:${port}/nc/${fileId}/${encodedName}`;
        const viewerUrl =
          mode === "blob"
            ? `http://${HOST}:${port}/?dataset=${encodeURIComponent(`${fileId}/${baseName}`)}&format=nc&openVariables=true&storeFromURL=true`
            : `http://${HOST}:${port}/?dataset=${encodeURIComponent(datasetUrl)}&openVariables=true&storeFromURL=true`;

        sendJson(res, 200, { ok: true, id: fileId, mode, size: st.size, datasetUrl, url: viewerUrl });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (pathname === "/__shutdown" && req.method === "POST") {
      if (req.headers["x-browzarr-token"] !== token) {
        sendJson(res, 403, { ok: false, error: "Forbidden" });
        return;
      }
      sendJson(res, 200, { ok: true });
      setTimeout(() => {
        for (const entry of filesById.values()) closeEntryFd(entry);
        removeStateIfOwned(process.pid);
        server.close(() => process.exit(0));
        process.exit(0);
      }, 50);
      return;
    }

    // Fast single-stream local file endpoint for Browzarr's built-in WORKERFS blob loader:
    // GET /file?path=<fileId>/<filename>
    if (pathname === "/file" && (req.method === "GET" || req.method === "HEAD")) {
      const pathParam = reqUrl.searchParams.get("path") || "";
      const slash = pathParam.indexOf("/");
      const fileId = slash === -1 ? pathParam : pathParam.slice(0, slash);
      const entry = filesById.get(fileId);
      if (!entry) {
        res.writeHead(404);
        res.end("Dataset not registered");
        return;
      }
      serveDataFile(req, res, entry, { allowCache: false });
      return;
    }

    // HTTP Range endpoint for large NetCDF4 files (fromUrl):
    // GET/HEAD /nc/<fileId>/<filename>
    if (pathname.startsWith("/nc/") && (req.method === "GET" || req.method === "HEAD")) {
      const rest = pathname.slice(4);
      const slash = rest.indexOf("/");
      const fileId = slash === -1 ? rest : rest.slice(0, slash);
      const entry = filesById.get(fileId);
      if (!entry) {
        res.writeHead(404);
        res.end("Dataset not registered");
        return;
      }
      serveDataFile(req, res, entry, { allowCache: true });
      return;
    }

    if (pathname === "/versions.json") {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end("{}");
      return;
    }

    // Static asset serving from out/
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400);
      res.end("Bad request");
      return;
    }
    const isHtmlEntry = decodedPath === "/" || decodedPath === "/index.html";
    if (decodedPath.endsWith("/")) decodedPath += "index.html";
    const filePath = resolve(OUT_DIR, decodedPath.replace(/^\/+/, ""));
    const rel = relative(OUT_DIR, filePath);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    const serveStatic = (target, fallbackHtml = false) => {
      try {
        const st = statSync(target);
        if (!st.isFile()) throw new Error("Not file");
        const contentType = fallbackHtml
          ? "text/html; charset=utf-8"
          : (MIME[extname(target).toLowerCase()] ?? "application/octet-stream");
        const headers = {
          "Content-Type": contentType,
          "Content-Length": st.size,
          "Cache-Control": cacheControlForStatic(pathname, fallbackHtml),
        };
        if (isHtmlEntry && reqUrl.searchParams.has("dataset")) {
          headers["Set-Cookie"] = "hideSplash=true; Path=/; Max-Age=31536000; SameSite=Lax";
        }
        res.writeHead(200, headers);
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        createReadStream(target).pipe(res);
      } catch {
        if (!fallbackHtml) {
          serveStatic(resolve(OUT_DIR, "index.html"), true);
        } else {
          res.writeHead(404);
          res.end("Not found");
        }
      }
    };
    serveStatic(filePath);
  });

  // Reduce loopback latency for sequential HTTP Range requests
  server.keepAliveTimeout = 60000;
  server.headersTimeout = 65000;
  server.on("connection", (socket) => {
    socket.setNoDelay(true);
  });

  server.listen(port, HOST, () => {
    writeState({ port, token, pid: process.pid, startedAt: new Date().toISOString() });
  });

  const cleanup = () => {
    for (const entry of filesById.values()) closeEntryFd(entry);
    removeStateIfOwned(process.pid);
  };
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
}

async function isHealthy(state) {
  if (!state || !state.port || !state.token) return false;
  try {
    const res = await fetch(`http://${HOST}:${state.port}/__health`, {
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data && data.ok === true && data.id === SERVER_ID;
  } catch {
    return false;
  }
}

async function ensureServer() {
  const existing = readState();
  if (await isHealthy(existing)) return existing;

  const selfPath = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [selfPath, "--serve"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 80));
    const current = readState();
    if (await isHealthy(current)) return current;
  }
  throw new Error("Timed out waiting for Browzarr local server to start.");
}

function openBrowser(url) {
  if (process.platform === "win32") {
    spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--serve") {
    await runServer();
    return;
  }

  if (args[0] === "--stop") {
    const state = readState();
    if (await isHealthy(state)) {
      await fetch(`http://${HOST}:${state.port}/__shutdown`, {
        method: "POST",
        headers: { "X-Browzarr-Token": state.token },
      }).catch(() => {});
      console.log("Browzarr local server stopped.");
    } else {
      console.log("Browzarr local server is not running.");
    }
    return;
  }

  const noOpen = args.includes("--no-open");
  const mode = args.includes("--range") ? "range" : args.includes("--blob") ? "blob" : "auto";
  const targetArg = args.find((a) => !a.startsWith("--"));

  const state = await ensureServer();
  if (!targetArg) {
    const url = `http://${HOST}:${state.port}/`;
    if (noOpen) {
      console.log(url);
    } else {
      openBrowser(url);
    }
    return;
  }

  const filePath = resolve(targetArg);
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  const res = await fetch(`http://${HOST}:${state.port}/__register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Browzarr-Token": state.token,
    },
    body: JSON.stringify({ path: filePath, mode }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Register failed with HTTP ${res.status}`);
  }

  if (noOpen) {
    console.log(JSON.stringify(data));
  } else {
    openBrowser(data.url);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
