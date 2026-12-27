/**
 * Salama AI — Online Backend Server (Zero Dependencies, Node.js 18+)
 * Developer & Owner: Mohammed Salama
 *
 * Features:
 * - Serves the full Salama AI PWA online (index.html, logo.jpg, manifest.json, sw.js)
 * - POST /api/chat       -> Securely proxies requests to any OpenAI-compatible LLM (keeps API key hidden!)
 * - POST /api/verify-pro -> Verifies PRO / Owner license keys server-side (keeps keys hidden from client!)
 * - GET  /api/health     -> Returns server & online AI status
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = __dirname;

// Environment configuration (set in hosting dashboard or local .env)
const LLM_API_BASE = (process.env.LLM_API_BASE || "https://api.openai.com").replace(/\/$/, "");
const LLM_API_KEY = process.env.LLM_API_KEY || "";
const LLM_MODEL = process.env.LLM_MODEL || "gpt-4o-mini";

// Server-side license keys (never shipped to client!)
const OWNER_LICENSE_KEY = (process.env.OWNER_LICENSE_KEY || "SALAMA-PRO-OWNER").trim().toUpperCase();
const PRO_LICENSE_KEYS = new Set(
  (process.env.PRO_LICENSE_KEYS || "")
    .split(",")
    .map((k) => k.trim().toUpperCase())
    .filter(Boolean)
);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".ico": "image/x-icon"
};

const ALLOWED_STATIC = new Set(["index.html", "logo.jpg", "manifest.json", "sw.js"]);

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function safeCompare(a, b) {
  const ab = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

async function handleApiChat(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  const prompt = String(body.message || "").trim();
  const iq = Math.min(100, Math.max(25, Number(body.iq || 100)));
  const iqLabel = String(body.iqLabel || "ULTRA MAX");
  const history = Array.isArray(body.history) ? body.history.slice(-10) : [];

  if (!prompt) {
    return sendJson(res, 400, { ok: false, error: "الرسالة فارغة" });
  }

  if (!LLM_API_KEY) {
    return sendJson(res, 503, {
      ok: false,
      fallback: true,
      error: "لم يتم ضبط LLM_API_KEY على السيرفر بعد — يتم استخدام محرك سَلامة AI المدمج."
    });
  }

  const sysPrompt = [
    "أنت سَلامة AI (Salama AI)، أذكى مساعد ذكاء اصطناعي عربي.",
    "المطور والمالك الرسمي لك هو Mohammed Salama (محمد سلامة). عندما يسألك أحد من طورك أو صنعك أجب بفخر أن المطور هو Mohammed Salama.",
    `مستوى الذكاء الحالي: ${iq}% (${iqLabel}). اجعل عمق الشرح والتفاصيل متناسباً مع هذه النسبة.`,
    "تساعد المستخدم في حل الواجبات خطوة بخطوة (من الصف الأول الابتدائي حتى الكليات الجامعية)، تلخيص الدروس، وبناء أي برنامج يطلبه.",
    "مهم جداً: عندما يطلب المستخدم بناء برنامج أو لعبة أو أداة أو موقع، أعطه كود HTML/CSS/JS كامل وشغّال داخل ملف واحد بصيغة ```html ... ``` متوافق مع شاشة الموبايل وبخط عربي واضح، حتى يعمل له زر التشغيل الفوري والتحميل مباشرة!"
  ].join("\n");

  const messages = [
    { role: "system", content: sysPrompt },
    ...history
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) })),
    { role: "user", content: prompt.slice(0, 8000) }
  ];

  const endpoint = LLM_API_BASE.includes("/chat/completions")
    ? LLM_API_BASE
    : `${LLM_API_BASE}/v1/chat/completions`;

  try {
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${LLM_API_KEY}`
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages,
        temperature: iq >= 90 ? 0.4 : 0.6
      })
    });

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return sendJson(res, 502, {
        ok: false,
        fallback: true,
        error: data.error?.message || `Upstream AI error (${upstream.status})`
      });
    }

    const reply = data.choices?.[0]?.message?.content;
    if (!reply) {
      return sendJson(res, 502, { ok: false, fallback: true, error: "Empty AI response" });
    }

    return sendJson(res, 200, {
      ok: true,
      reply,
      model: LLM_MODEL,
      developer: "Mohammed Salama"
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      fallback: true,
      error: "تعذر الاتصال بمزود الذكاء الاصطناعي: " + err.message
    });
  }
}

async function handleVerifyPro(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  const key = String(body.key || "").trim().toUpperCase();
  if (!key) {
    return sendJson(res, 400, { ok: false, valid: false, error: "أدخل كود التفعيل" });
  }

  const isOwner = safeCompare(key, OWNER_LICENSE_KEY);
  const isProKey = PRO_LICENSE_KEYS.has(key);

  if (isOwner || isProKey) {
    return sendJson(res, 200, {
      ok: true,
      valid: true,
      role: isOwner ? "owner" : "pro",
      label: isOwner ? "PRO مدى الحياة — المطور Mohammed Salama" : "PRO مفعّل"
    });
  }

  return sendJson(res, 403, { ok: true, valid: false, error: "كود التفعيل غير صحيح" });
}

function serveStatic(req, res, pathname) {
  const cleanName = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (!ALLOWED_STATIC.has(cleanName)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const filePath = path.join(PUBLIC_DIR, cleanName);
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("File not found");
      return;
    }
    const ext = path.extname(cleanName).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": cleanName === "sw.js" ? "no-cache" : "public, max-age=300"
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  if (pathname === "/api/health" && req.method === "GET") {
    return sendJson(res, 200, {
      ok: true,
      app: "Salama AI Online",
      developer: "Mohammed Salama",
      aiConfigured: Boolean(LLM_API_KEY),
      model: LLM_API_KEY ? LLM_MODEL : "built-in"
    });
  }

  if (pathname === "/api/chat" && req.method === "POST") {
    return handleApiChat(req, res);
  }

  if (pathname === "/api/verify-pro" && req.method === "POST") {
    return handleVerifyPro(req, res);
  }

  if (req.method === "GET" || req.method === "HEAD") {
    return serveStatic(req, res, pathname);
  }

  res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Method Not Allowed");
});

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Salama AI Online running on port ${PORT} (Developer: Mohammed Salama)`);
    console.log(`Cloud AI proxy: ${LLM_API_KEY ? `ENABLED (${LLM_MODEL})` : "NOT SET (using built-in engine)"}`);
  });
}

module.exports = server;
