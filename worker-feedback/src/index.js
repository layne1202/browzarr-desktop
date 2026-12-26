const MAX_BODY_BYTES = 16 * 1024;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_IP = 8;
const MAX_CLOCK_SKEW_PAST_MS = 30 * 24 * 3600 * 1000;
const MAX_CLOCK_SKEW_FUTURE_MS = 24 * 3600 * 1000;
const ipHits = new Map();

const SEC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SEC_HEADERS },
  });
}

function stripCtrl(s) {
  return String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function checkRateLimit(ip) {
  const now = Date.now();
  const prev = (ipHits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (prev.length >= RATE_MAX_PER_IP) return false;
  prev.push(now);
  ipHits.set(ip, prev);
  if (ipHits.size > 500) {
    for (const [k, ts] of ipHits) {
      if (ts.every((t) => now - t >= RATE_WINDOW_MS)) ipHits.delete(k);
    }
  }
  return true;
}

function constantTimeEq(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isAuthorizedAdmin(req, env) {
  const expected = String(env.ADMIN_TOKEN ?? "").trim();
  if (!expected) return false;
  const auth = req.headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m) return false;
  return constantTimeEq(m[1].trim(), expected);
}

const VALID_ID_RE = /^[a-f0-9-]{8,40}$/i;

export function buildDigestEmail(rows) {
  const dateStr = new Date().toISOString().slice(0, 10);
  const subject = `[Pelagic] 用户反馈周报 (${rows.length} 条) — ${dateStr}`;
  const textLines = [
    `Pelagic 本周收到 ${rows.length} 条待处理用户反馈（${dateStr}）：`,
    "",
    ...rows.map((r, i) => [
      `${i + 1}. ${stripCtrl(r.username)}${r.email ? ` <${stripCtrl(r.email)}>` : ""} | v${stripCtrl(r.app_version || "?")} (${stripCtrl(r.platform)}/${stripCtrl(r.arch)}) | ${stripCtrl(r.created_at)}`,
      `   ${String(r.message).replace(/\r?\n/g, "\n   ")}`,
      "",
    ].join("\n")),
  ];
  const cards = rows
    .map(
      (r, i) => `
      <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin-bottom:10px;background:#ffffff;">
        <div style="font-size:13px;font-weight:600;color:#0f172a;margin-bottom:4px;">
          #${i + 1} ${escapeHtml(stripCtrl(r.username))}
          ${r.email ? `<span style="font-weight:400;color:#475569;"> &lt;${escapeHtml(stripCtrl(r.email))}&gt;</span>` : ""}
        </div>
        <div style="font-size:11px;color:#64748b;margin-bottom:8px;">
          v${escapeHtml(stripCtrl(r.app_version || "?"))} · ${escapeHtml(stripCtrl(r.platform))}/${escapeHtml(stripCtrl(r.arch))} · ${escapeHtml(stripCtrl(r.created_at))}
        </div>
        <div style="font-size:13px;line-height:1.55;color:#1e293b;white-space:pre-wrap;">${escapeHtml(r.message)}</div>
      </div>`
    )
    .join("\n");
  const html = `<!doctype html><html lang="zh-CN"><body style="font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;padding:20px;color:#0f172a;">
    <div style="max-width:640px;margin:0 auto;">
      <h2 style="margin:0 0 6px;font-size:18px;">Pelagic 用户反馈周报</h2>
      <p style="margin:0 0 16px;font-size:13px;color:#475569;">共 ${rows.length} 条新反馈 · 汇总日期 ${dateStr}</p>
      ${cards}
      <p style="margin-top:16px;font-size:11px;color:#94a3b8;">由 Pelagic Cloudflare Worker + D1 定时任务自动发送（每周六 12:00 CST）。</p>
    </div>
  </body></html>`;
  return { subject, text: textLines.join("\n"), html };
}

async function sendDigestIfPending(env, dryRun = false) {
  const { results } = await env.DB.prepare(
    `SELECT id, created_at, username, message, email, app_version, platform, arch, emailed_at
     FROM feedback WHERE emailed_at IS NULL ORDER BY created_at ASC LIMIT 200`
  ).all();
  const rows = results ?? [];
  if (rows.length === 0) return { count: 0, sent: false };
  if (dryRun) return { count: rows.length, sent: false, rows };

  const to = String(env.DIGEST_TO ?? "").trim();
  if (!to) return { count: rows.length, sent: false, error: "DIGEST_TO not configured" };

  const { subject, text, html } = buildDigestEmail(rows);
  let provider = "";

  if (env.RESEND_API_KEY) {
    provider = "resend";
    const from = String(env.DIGEST_FROM ?? "Pelagic Feedback <onboarding@resend.dev>").trim();
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    if (!res.ok) {
      return { count: rows.length, sent: false, provider, error: `Resend HTTP ${res.status}` };
    }
  } else if (env.EMAIL && env.DIGEST_FROM) {
    provider = "cloudflare-email";
    await env.EMAIL.send({
      to,
      from: { email: String(env.DIGEST_FROM).trim(), name: "Pelagic Feedback" },
      subject,
      text,
      html,
    });
  } else {
    return { count: rows.length, sent: false, error: "No email provider configured" };
  }

  const now = new Date().toISOString();
  const stmts = rows.map((r) => env.DB.prepare(`UPDATE feedback SET emailed_at = ? WHERE id = ?`).bind(now, r.id));
  await env.DB.batch(stmts);
  return { count: rows.length, sent: true, provider };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/api/health") {
        return json(200, {
          ok: true,
          service: "pelagic-feedback-api",
          hasEmailProvider: Boolean(env.RESEND_API_KEY || (env.EMAIL && env.DIGEST_FROM)),
          hasDigestTo: Boolean(env.DIGEST_TO),
        });
      }

      if (request.method === "POST" && url.pathname === "/api/feedback") {
        const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
        if (!checkRateLimit(ip)) return json(429, { ok: false, error: "Too many requests" });

        const cl = Number(request.headers.get("Content-Length") ?? "0");
        if (!Number.isFinite(cl) || cl < 0 || cl > MAX_BODY_BYTES) {
          return json(413, { ok: false, error: "Payload too large" });
        }

        const raw = await request.text();
        if (raw.length > MAX_BODY_BYTES) return json(413, { ok: false, error: "Payload too large" });

        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          return json(400, { ok: false, error: "Invalid JSON" });
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return json(400, { ok: false, error: "Invalid JSON object" });
        }

        const username = stripCtrl(body.username).slice(0, 80);
        const message = String(body.message ?? "").replace(/\u0000/g, "").trim().slice(0, 4000);
        const email = stripCtrl(body.email).slice(0, 200);
        const appVersion = stripCtrl(body.appVersion).slice(0, 40);
        const platform = stripCtrl(body.platform).slice(0, 32);
        const arch = stripCtrl(body.arch).slice(0, 32);

        if (!username || !message) {
          return json(400, { ok: false, error: "username and message are required" });
        }
        if (email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) {
          return json(400, { ok: false, error: "Invalid email format" });
        }

        const id = typeof body.id === "string" && VALID_ID_RE.test(body.id) ? body.id : crypto.randomUUID();
        const nowMs = Date.now();
        let createdMs = typeof body.timestamp === "string" ? Date.parse(body.timestamp) : nowMs;
        if (!Number.isFinite(createdMs) || createdMs < nowMs - MAX_CLOCK_SKEW_PAST_MS || createdMs > nowMs + MAX_CLOCK_SKEW_FUTURE_MS) {
          createdMs = nowMs;
        }
        const createdAt = new Date(createdMs).toISOString();

        await env.DB.prepare(
          `INSERT OR IGNORE INTO feedback (id, created_at, username, message, email, app_version, platform, arch)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(id, createdAt, username, message, email, appVersion, platform, arch)
          .run();

        return json(201, { ok: true, id, createdAt });
      }

      if (url.pathname === "/api/digest" && request.method === "GET") {
        if (!isAuthorizedAdmin(request, env)) return json(401, { ok: false, error: "Unauthorized" });
        const res = await sendDigestIfPending(env, true);
        return json(200, { ok: true, ...res });
      }

      if (url.pathname === "/api/digest/send" && request.method === "POST") {
        if (!isAuthorizedAdmin(request, env)) return json(401, { ok: false, error: "Unauthorized" });
        const res = await sendDigestIfPending(env, false);
        return json(res.error ? 500 : 200, { ok: !res.error, ...res });
      }

      if (url.pathname.startsWith("/api/feedback/") && request.method === "DELETE") {
        if (!isAuthorizedAdmin(request, env)) return json(401, { ok: false, error: "Unauthorized" });
        const id = url.pathname.slice("/api/feedback/".length);
        if (!VALID_ID_RE.test(id)) return json(400, { ok: false, error: "Invalid feedback id" });
        await env.DB.prepare(`DELETE FROM feedback WHERE id = ?`).bind(id).run();
        return json(200, { ok: true, deleted: id });
      }

      return json(404, { ok: false, error: "Not found" });
    } catch (err) {
      console.error("pelagic-feedback-api error:", err?.message || err);
      return json(500, { ok: false, error: "Internal server error" });
    }
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      sendDigestIfPending(env, false).then((r) => {
        console.log("pelagic weekly feedback digest:", JSON.stringify(r));
      })
    );
  },
};
