const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const { SPECIALTIES, specialtyById, boardsFor } = require("./lib/catalog");
const { analyzeCv, buildGoal } = require("./lib/analyze");
const tinyfish = require("./lib/tinyfish");
const mailbox = require("./lib/mailbox");
const google = require("./lib/google");
const { employers } = require("./lib/employers");

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");
const UPLOAD_DIR = path.join(ROOT, "uploads");
const DAY_LIMIT = 40;
const CLICK_LIMIT = 8;
const FREE_MAIL = 3;
const MAIL_BATCH = 1;
const MAIL_GAP_MS = 36 * 60 * 1000;
const MAIL_PAUSE_MS = 2500;

loadEnv(path.join(ROOT, ".env"));
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cache-Control", "no-store");
  next();
});

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if ([".pdf", ".txt", ".docx"].includes(ext)) cb(null, true);
    else cb(new Error("نوع الملف غير مدعوم. استخدم PDF أو DOCX أو TXT."));
  },
});

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
    parsed.users ||= [];
    parsed.sessions ||= [];
    parsed.applications ||= [];
    parsed.devices ||= [];
    return parsed;
  } catch {
    return { users: [], sessions: [], applications: [], devices: [] };
  }
}

function writeStore(data) {
  const tmp = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, STORE_PATH);
}

function updateStore(fn) {
  const data = readStore();
  const result = fn(data);
  writeStore(data);
  return result;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const actual = Buffer.from(hash, "hex");
  const expected = crypto.scryptSync(password, salt, 64);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function cookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(/;\s*/)) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq) === name) return decodeURIComponent(part.slice(eq + 1));
  }
  return "";
}

function setSessionCookie(res, token) {
  res.setHeader(
    "Set-Cookie",
    `safeer=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=1209600`
  );
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", "safeer=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
}

function currentUser(req) {
  const token = cookie(req, "safeer");
  if (!token) return null;
  const data = readStore();
  const now = Date.now();
  const session = data.sessions.find((item) => item.tokenHash === sha256(token) && item.expiresAt > now);
  if (!session) return null;
  return data.users.find((user) => user.id === session.userId) || null;
}

function requireUser(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "سجل دخولك أولاً." });
  req.user = user;
  rememberDevice(user.id, req.headers["x-device"]);
  next();
}

function sameOrigin(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD") return next();
  const host = req.headers.host;
  const origin = req.headers.origin;
  if (!origin) return next();
  try {
    if (new URL(origin).host === host) return next();
  } catch {
    /* fall through */
  }
  return res.status(403).json({ error: "الطلب جاء من مصدر غير معروف." });
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    consentAt: user.consentAt,
    tinyfishKeySet: Boolean(user.tinyfishKey || process.env.TINYFISH_API_KEY),
    ownKey: Boolean(user.tinyfishKey),
    credentialItemId: user.credentialItemId || "",
    credentialLabel: user.credentialLabel || "",
    mailbox: user.mailbox
      ? {
          email: user.mailbox.email,
          provider: user.mailbox.provider,
          connectedAt: user.mailbox.connectedAt,
          permissions: user.mailbox.permissions || null,
          auth: user.mailbox.auth || "password",
          googleName: user.mailbox.googleName || "",
          googlePicture: user.mailbox.googlePicture || "",
        }
      : null,
    profile: user.profile
      ? {
          specialtyId: user.profile.specialtyId,
          specialtyLabel: user.profile.specialtyLabel,
          confidence: user.profile.confidence,
          matchedTerms: user.profile.matchedTerms || [],
          skills: user.profile.skills || [],
          email: user.profile.email || "",
          emailForJobs: user.profile.emailForJobs || user.email,
          phone: user.profile.phone || "",
          years: user.profile.years,
          headline: user.profile.headline || "",
          summary: user.profile.summary || "",
          filename: user.profile.filename || "",
          charCount: user.profile.charCount || 0,
        }
      : null,
    billing: billingFor(user.id),
  };
}

function publicApp(item) {
  return {
    id: item.id,
    boardId: item.boardId,
    boardName: item.boardName,
    url: item.url,
    specialtyLabel: item.specialtyLabel,
    status: item.status,
    runId: item.runId || "",
    streamingUrl: item.streamingUrl || "",
    result: item.result || null,
    error: item.error || "",
    steps: item.steps || null,
    to: item.to || "",
    sector: item.sector || "",
    sendAt: item.sendAt || "",
    createdAt: item.createdAt,
  };
}

function apiKeyFor(user) {
  return String(user.tinyfishKey || process.env.TINYFISH_API_KEY || "").trim();
}

function cleanName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 60) {
    const error = new Error("اكتب اسمك بين حرفين و٦٠ حرفاً.");
    error.status = 400;
    throw error;
  }
  return name;
}

function cleanEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) {
    const error = new Error("البريد غير مكتمل.");
    error.status = 400;
    throw error;
  }
  return email;
}

function cleanPassword(value) {
  const password = String(value || "");
  if (password.length < 8 || password.length > 200) {
    const error = new Error("كلمة المرور لازم تكون ٨ أحرف على الأقل.");
    error.status = 400;
    throw error;
  }
  return password;
}

function assertPublicHttps(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    const error = new Error("أحد الروابط غير صالح.");
    error.status = 400;
    throw error;
  }
  if (url.protocol !== "https:") {
    const error = new Error("الروابط لازم تبدأ بـ https.");
    error.status = 400;
    throw error;
  }
  const host = url.hostname.toLowerCase();
  const blocked =
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|0\.0\.0\.0|\[::1\])/.test(host);
  if (blocked) {
    const error = new Error("ما نرسل الوكيل لعنوان داخلي.");
    error.status = 400;
    throw error;
  }
  return url.toString();
}

function localError(message) {
  const text = String(message || "");
  if (/invalid or expired api key/i.test(text)) return "مفتاح TinyFish غير صحيح أو منتهي.";
  if (/insufficient credits|payment required/i.test(text)) return "رصيد TinyFish غير كافٍ لهذا التشغيل.";
  if (/missing api key/i.test(text)) return "مفتاح TinyFish ناقص.";
  return text;
}

function httpError(res, error) {
  const status = error.status || 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: error.message || "صار خطأ في الخادم." });
}

async function extractText(filePath, originalName) {
  const ext = path.extname(originalName || filePath).toLowerCase();
  if (ext === ".txt") {
    const buf = fs.readFileSync(filePath);
    if (buf.includes(0)) return buf.toString("utf16le");
    return buf.toString("utf8");
  }
  if (ext === ".docx") {
    const mammoth = require("mammoth");
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value || "";
  }
  if (ext === ".pdf") {
    const pdfParse = require("pdf-parse/lib/pdf-parse.js");
    const parsed = await pdfParse(fs.readFileSync(filePath));
    return parsed.text || "";
  }
  return "";
}

function removeUpload(filePath) {
  if (!filePath) return;
  const resolved = path.resolve(filePath);
  const root = path.resolve(UPLOAD_DIR);
  const rel = path.relative(root, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
  fs.rmSync(resolved, { force: true });
}

app.use(sameOrigin);
app.use(express.static(path.join(ROOT, "public"), { etag: false, maxAge: 0, index: "index.html" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "safeer" });
});

app.get("/api/specialties", (_req, res) => {
  res.json({
    specialties: SPECIALTIES.map((item) => ({ id: item.id, label: item.label, query: item.query })),
  });
});

app.post("/api/register", (req, res) => {
  try {
    const name = cleanName(req.body.name);
    const email = cleanEmail(req.body.email);
    const password = cleanPassword(req.body.password);
    if (req.body.consent !== true) {
      return res.status(400).json({ error: "لازم توافق إن الوكيل يقدّم نيابة عنك." });
    }
    const token = crypto.randomBytes(32).toString("hex");
    const user = updateStore((data) => {
      if (data.users.some((item) => item.email === email)) {
        const error = new Error("هذا البريد مسجّل. ادخل بدل ما تنشئ حساباً جديداً.");
        error.status = 409;
        throw error;
      }
      const created = {
        id: crypto.randomUUID(),
        name,
        email,
        passwordHash: hashPassword(password),
        consentAt: new Date().toISOString(),
        tinyfishKey: "",
        credentialItemId: "",
        credentialLabel: "",
        profile: null,
        createdAt: new Date().toISOString(),
      };
      data.users.push(created);
      data.sessions.push({
        tokenHash: sha256(token),
        userId: created.id,
        expiresAt: Date.now() + 14 * 24 * 60 * 60 * 1000,
      });
      return created;
    });
    setSessionCookie(res, token);
    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    httpError(res, error);
  }
});

const loginAttempts = new Map();

app.post("/api/login", (req, res) => {
  try {
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");
    const ip = req.ip || req.socket.remoteAddress || "local";
    const bucket = loginAttempts.get(ip) || [];
    const recent = bucket.filter((time) => Date.now() - time < 15 * 60 * 1000);
    if (recent.length >= 8) {
      return res.status(429).json({ error: "محاولات كثيرة. انتظر ربع ساعة." });
    }
    const data = readStore();
    const user = data.users.find((item) => item.email === email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      recent.push(Date.now());
      loginAttempts.set(ip, recent);
      return res.status(401).json({ error: "البريد أو كلمة المرور غير صحيحة." });
    }
    loginAttempts.set(ip, []);
    const token = crypto.randomBytes(32).toString("hex");
    updateStore((store) => {
      store.sessions = store.sessions.filter((item) => item.expiresAt > Date.now());
      store.sessions.push({
        tokenHash: sha256(token),
        userId: user.id,
        expiresAt: Date.now() + 14 * 24 * 60 * 60 * 1000,
      });
    });
    setSessionCookie(res, token);
    res.json({ user: publicUser(user) });
  } catch (error) {
    httpError(res, error);
  }
});

app.post("/api/logout", (req, res) => {
  const token = cookie(req, "safeer");
  if (token) {
    const hash = sha256(token);
    updateStore((data) => {
      data.sessions = data.sessions.filter((item) => item.tokenHash !== hash);
    });
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

async function hydrateGoogle(user) {
  const box = user.mailbox;
  if (box?.auth !== "google" || !box.refreshToken || box.profileTried) return user;
  try {
    const access = await google.accessFromRefresh(mailbox.decryptSecret(box.refreshToken));
    if (!access) return user;
    const identity = await google.mailboxIdentity(access);
    return updateStore((data) => {
      const found = data.users.find((item) => item.id === user.id);
      if (!found?.mailbox) return found;
      found.mailbox.profileTried = true;
      found.mailbox.googleName = identity.name;
      found.mailbox.googlePicture = identity.picture;
      if (identity.name) found.name = identity.name;
      return found;
    });
  } catch (error) {
    console.error(error);
    return user;
  }
}

app.get("/api/me", async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "ما فيه جلسة." });
  const fresh = await hydrateGoogle(user);
  res.json({ user: publicUser(fresh), google: google.configured() });
});

function publicOrigin(req) {
  const host = req.headers.host || `localhost:${process.env.PORT || 8787}`;
  const local = /^localhost(?::\d+)?$/.test(host) || /^127\.0\.0\.1(?::\d+)?$/.test(host);
  return `${local ? "http" : "https"}://${host}`;
}

function googleRedirectUri(req) {
  return `${publicOrigin(req)}/api/mailbox/google/callback`;
}

function finishGoogle(res, code) {
  res.append("Set-Cookie", "safeer_oauth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
  res.redirect(302, `/?google=${encodeURIComponent(code)}#work`);
}

app.get("/api/mailbox/google", (req, res) => {
  const user = currentUser(req);
  if (!user) return finishGoogle(res, "login");
  if (!google.configured()) {
    const redirect = googleRedirectUri(req).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
    res.status(200).type("html").send(`<!doctype html>
<meta charset="utf-8">
<title>ربط Google</title>
<body dir="rtl" style="font-family:sans-serif;max-width:42rem;margin:3rem auto;line-height:1.8">
<h1>ربط Google ناقص</h1>
<p>الزر جاهز، ويحتاج عميل OAuth من Google Cloud مرة واحدة. بعدها الضغط يفتح صفحة Google.</p>
<ol>
<li>من Google Cloud أنشئ مشروعاً وفعّل Gmail API.</li>
<li>شاشة الموافقة: خارجي، وأضف نطاقات قراءة Gmail وإرساله، وأضف إيميلك كمستخدم تجريبي.</li>
<li>أنشئ بيانات اعتماد: تطبيق ويب. عنوان إعادة التوجيه:</li>
</ol>
<p><code>${redirect}</code></p>
<p>ضع GOOGLE_CLIENT_ID و GOOGLE_CLIENT_SECRET في ملف البيئة ثم أعد تشغيل سَفير.</p>
<p><a href="/#work">رجوع</a></p>
</body>`);
    return;
  }
  const state = crypto.randomBytes(24).toString("hex");
  updateStore((data) => {
    const found = data.users.find((item) => item.id === user.id);
    found.oauthState = sha256(state);
    found.oauthStateExpires = Date.now() + 10 * 60 * 1000;
  });
  res.append(
    "Set-Cookie",
    `safeer_oauth=${encodeURIComponent(state)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`
  );
  res.redirect(302, google.authorizationUrl({ redirectUri: googleRedirectUri(req), state }));
});

app.get("/api/mailbox/google/callback", async (req, res) => {
  const user = currentUser(req);
  if (!user) return finishGoogle(res, "login");
  if (req.query.error) return finishGoogle(res, "denied");
  const sent = String(req.query.state || "");
  const cookieState = cookie(req, "safeer_oauth");
  const code = String(req.query.code || "");
  if (!sent || sent !== cookieState || sha256(sent) !== user.oauthState || user.oauthStateExpires < Date.now() || !code) {
    return finishGoogle(res, "state");
  }
  try {
    const tokens = await google.exchangeCode({ code, redirectUri: googleRedirectUri(req) });
    const permissions = google.grantedPermissions(tokens.scope);
    if (!permissions.read || !permissions.send || !tokens.refresh_token) {
      return finishGoogle(res, "scope");
    }
    const identity = await google.mailboxIdentity(tokens.access_token);
    updateStore((data) => {
      const found = data.users.find((item) => item.id === user.id);
      found.oauthState = "";
      found.oauthStateExpires = 0;
      if (identity.name) found.name = identity.name;
      found.mailbox = {
        email: identity.email,
        googleName: identity.name,
        googlePicture: identity.picture,
        profileTried: true,
        provider: "gmail",
        auth: "google",
        refreshToken: mailbox.encryptSecret(tokens.refresh_token),
        connectedAt: new Date().toISOString(),
        permissions,
      };
      if (found.profile) found.profile.emailForJobs = identity.email;
    });
    finishGoogle(res, "ok");
  } catch (error) {
    console.error(error);
    finishGoogle(res, "token");
  }
});

app.put("/api/settings", requireUser, (req, res) => {
  try {
    const patch = {};
    if (Object.prototype.hasOwnProperty.call(req.body, "tinyfishKey")) {
      const key = String(req.body.tinyfishKey || "").trim();
      if (key && (key.length < 12 || key.length > 300)) {
        return res.status(400).json({ error: "مفتاح TinyFish شكله غير مكتمل." });
      }
      patch.tinyfishKey = key;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, "credentialItemId")) {
      patch.credentialItemId = String(req.body.credentialItemId || "").slice(0, 240);
      patch.credentialLabel = String(req.body.credentialLabel || "").slice(0, 120);
    }
    const user = updateStore((data) => {
      const found = data.users.find((item) => item.id === req.user.id);
      Object.assign(found, patch);
      return found;
    });
    res.json({ user: publicUser(user) });
  } catch (error) {
    httpError(res, error);
  }
});

app.patch("/api/profile", requireUser, (req, res) => {
  try {
    if (!req.user.profile) return res.status(400).json({ error: "ارفع السيرة قبل تعديل التخصص." });
    const specialty = specialtyById(String(req.body.specialtyId || ""));
    if (!specialty) return res.status(400).json({ error: "اختر تخصصاً من القائمة." });
    const phone = String(req.body.phone || "").trim().slice(0, 24);
    const headline = String(req.body.headline || "").trim().slice(0, 80);
    const useCvEmail = req.body.useCvEmail === true;
    const user = updateStore((data) => {
      const found = data.users.find((item) => item.id === req.user.id);
      found.profile = {
        ...found.profile,
        specialtyId: specialty.id,
        specialtyLabel: specialty.label,
        query: specialty.query,
        queryAr: specialty.queryAr,
        phone,
        headline,
        emailForJobs: useCvEmail && found.profile.email ? found.profile.email : found.email,
      };
      return found;
    });
    res.json({ user: publicUser(user), boards: boardsFor(specialty) });
  } catch (error) {
    httpError(res, error);
  }
});

app.get("/api/boards", requireUser, (req, res) => {
  if (!req.user.profile) return res.json({ boards: [] });
  res.json({ boards: boardsFor(req.user.profile) });
});

app.post("/api/mailbox", requireUser, async (req, res) => {
  try {
    const email = cleanEmail(req.body.email);
    const provider = "gmail";
    const appPassword = String(req.body.password || req.body.appPassword || "");
    if (appPassword.length < 8 || appPassword.length > 200) {
      return res.status(400).json({ error: "اكتب الإيميل وكلمة المرور. كلمة المرور ٨ أحرف على الأقل." });
    }
    const permissions = await mailbox.verifyFullAccess({ email, appPassword });
    const user = updateStore((data) => {
      const found = data.users.find((item) => item.id === req.user.id);
      found.mailbox = {
        email,
        provider,
        secret: mailbox.encryptSecret(appPassword),
        connectedAt: new Date().toISOString(),
        permissions,
      };
      if (found.profile) found.profile.emailForJobs = email;
      return found;
    });
    res.json({ user: publicUser(user), boards: user.profile ? boardsFor(user.profile) : [] });
  } catch (error) {
    httpError(res, error);
  }
});

app.post("/api/mailbox/scan", requireUser, async (req, res) => {
  try {
    const saved = req.user.mailbox;
    if (saved?.auth === "google") {
      return res.status(400).json({ error: "الصلاحية مربوطة عبر Google. التقديم يستخدم هذا الإيميل مباشرة." });
    }
    if (!saved?.secret) return res.status(400).json({ error: "اربط الإيميل أولاً." });
    const jobs = await mailbox.scanMailbox({
      email: saved.email,
      provider: saved.provider,
      appPassword: mailbox.decryptSecret(saved.secret),
    });
    res.json({ jobs });
  } catch (error) {
    httpError(res, error);
  }
});

app.delete("/api/mailbox", requireUser, (req, res) => {
  const user = updateStore((data) => {
    const found = data.users.find((item) => item.id === req.user.id);
    found.mailbox = null;
    return found;
  });
  res.json({ user: publicUser(user) });
});

app.get("/api/vault", requireUser, async (req, res) => {
  const key = apiKeyFor(req.user);
  if (!key) return res.status(400).json({ error: "مفتاح TinyFish غير متصل." });
  try {
    const payload = await tinyfish.listVaultItems(key);
    const items = (payload.items || payload.data || [])
      .map((item) => ({
        itemId: item.itemId || item.id,
        label: item.label || "حساب",
        domains: item.domains || [],
        vaultName: item.vaultName || "",
      }))
      .filter((item) => item.itemId);
    res.json({ items });
  } catch (error) {
    res.status(error.status || 502).json({ error: localError(error.message) });
  }
});

async function saveProfile(userId, analysis, extra) {
  return updateStore((data) => {
    const found = data.users.find((item) => item.id === userId);
    if (found.profile?.filePath) removeUpload(found.profile.filePath);
    found.profile = {
      ...analysis,
      headline: analysis.query,
      emailForJobs: found.mailbox?.email || found.email,
      filePath: extra.filePath || "",
      filename: extra.filename || "",
      updatedAt: new Date().toISOString(),
    };
    return found;
  });
}

app.post("/api/cv-text", requireUser, async (req, res) => {
  try {
    const analysis = analyzeCv(req.body.text, { email: req.user.email });
    const user = await saveProfile(req.user.id, analysis, { filename: "نص ملصوق" });
    res.json({ user: publicUser(user), boards: boardsFor(user.profile) });
  } catch (error) {
    httpError(res, error);
  }
});

app.post("/api/cv", requireUser, upload.single("cv"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "اختر ملف السيرة." });
    if (!req.file.size) return res.status(400).json({ error: "الملف فاضي. أرفق سيرة فيها صفحات." });
    const decoded = Buffer.from(req.file.originalname || "", "latin1").toString("utf8");
    const original =
      [decoded, req.file.originalname || ""].find((name) =>
        [".pdf", ".docx", ".txt"].includes(path.extname(name).toLowerCase())
      ) || decoded || "cv.pdf";
    let text = "";
    try {
      text = await extractText(req.file.path, original);
    } catch {
      text = "";
    }
    const analysis = analyzeCv(text, {
      email: req.user.email,
      fileAttached: true,
      filename: original,
    });
    const user = await saveProfile(req.user.id, analysis, {
      filePath: req.file.path,
      filename: original || req.file.originalname,
    });
    res.json({ user: publicUser(user), boards: boardsFor(user.profile) });
  } catch (error) {
    if (req.file) removeUpload(req.file.path);
    httpError(res, error);
  }
});

app.get("/api/applications", requireUser, async (req, res) => {
  const key = apiKeyFor(req.user);
  const pending = readStore().applications.filter(
    (item) => item.userId === req.user.id && item.runId && ["PENDING", "RUNNING", "queued"].includes(item.status)
  );
  if (key && pending.length) {
    await Promise.all(
      pending.map(async (item) => {
        try {
          const run = await tinyfish.getRun(key, item.runId);
          updateStore((data) => {
            const found = data.applications.find((row) => row.id === item.id && row.userId === req.user.id);
            if (!found) return;
            found.status = run.status || found.status;
            found.streamingUrl = run.streaming_url || found.streamingUrl || "";
            found.result = run.result || found.result || null;
            found.steps = run.num_of_steps ?? found.steps;
            found.error = localError(run.error?.message || "");
            found.updatedAt = new Date().toISOString();
          });
        } catch (error) {
          updateStore((data) => {
            const found = data.applications.find((row) => row.id === item.id);
            if (!found || found.status === "FAILED") return;
            if (error.status === 404) return;
            found.error = localError(error.message);
          });
        }
      })
    );
  }
  const applications = readStore()
    .applications.filter((item) => item.userId === req.user.id)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, 80)
    .map(publicApp);
  res.json({ applications });
});

const replyCache = new Map();

app.get("/api/replies", requireUser, async (req, res) => {
  try {
    const cached = replyCache.get(req.user.id);
    if (cached && Date.now() - cached.at < 3 * 60 * 1000) {
      return res.json({ replies: cached.replies });
    }
    const box = req.user.mailbox;
    if (box?.auth !== "google" || !box.refreshToken || !box.permissions?.read) {
      return res.json({ replies: [] });
    }
    const contacts = readStore()
      .applications.filter(
        (item) => item.userId === req.user.id && item.channel === "mail" && item.status === "SENT" && item.to
      )
      .map((item) => ({ email: item.to, name: item.boardName }));
    const access = await google.accessFromRefresh(mailbox.decryptSecret(box.refreshToken));
    if (!access) return res.json({ replies: [] });
    const replies = await google.companyReplies(access, contacts);
    replyCache.set(req.user.id, { at: Date.now(), replies });
    res.json({ replies });
  } catch (error) {
    httpError(res, error);
  }
});

function mimeFor(filename) {
  const ext = path.extname(filename || "").toLowerCase();
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".txt") return "text/plain";
  if (ext === ".docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  return "application/octet-stream";
}

function mimeForFile(filename, bytes) {
  const head = bytes.subarray(0, 5).toString("latin1");
  if (head.startsWith("%PDF-")) return "application/pdf";
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  return mimeFor(filename);
}

function attachmentName(filename, bytes) {
  const mime = mimeForFile(filename, bytes);
  const ext = mime === "application/pdf" ? ".pdf" : mime.startsWith("application/vnd.openxmlformats") ? ".docx" : path.extname(filename || "").toLowerCase() || ".pdf";
  const base = path
    .basename(filename || "CV", path.extname(filename || ""))
    .replace(/[\r\n"]/g, "")
    .slice(0, 60)
    .trim();
  return `${base || "CV"}${ext}`;
}

function mailFailure(error) {
  const status = error.status || 0;
  if (status === 401 || status === 403) {
    return { stop: true, text: "صلاحية الإرسال من Google ناقصة. أعد الربط ووافق على إرسال البريد." };
  }
  return { stop: false, text: "هذي الجهة ما قبلت الرسالة." };
}

function applicationLetter({ employer, profile, fromName, fromEmail }) {
  const field = profile.confidence ? profile.specialtyLabel : "";
  return [
    "السلام عليكم،",
    "",
    field
      ? `أتقدم إلى ${employer.name} بسيرتي الذاتية المرفقة كما هي، في مجال ${field}.`
      : `أتقدم إلى ${employer.name} بسيرتي الذاتية المرفقة كما هي.`,
    profile.phone ? `الجوال: ${profile.phone}` : "",
    `للتواصل: ${fromEmail}`,
    "",
    "مع الشكر،",
    fromName,
  ]
    .filter(Boolean)
    .join("\n");
}

function mailSubject(profile, fromName) {
  return profile.confidence
    ? `طلب توظيف — ${profile.specialtyLabel} — ${fromName}`
    : `طلب توظيف — ${fromName}`;
}

async function deliverMail({ user, access, bytes, filename, mime, row }) {
  const profile = user.profile;
  const fromEmail = user.mailbox.email;
  const fromName = String(user.mailbox.googleName || user.name || "متقدم").slice(0, 80);
  try {
    const raw = google.buildRawMessage({
      fromName,
      fromEmail,
      to: row.to,
      subject: mailSubject(profile, fromName),
      text: applicationLetter({
        employer: { name: row.boardName },
        profile,
        fromName,
        fromEmail,
      }),
      filename,
      mime,
      bytes,
    });
    const sent = await google.sendRaw(access, raw);
    updateStore((data) => {
      const found = data.applications.find((item) => item.id === row.id);
      if (!found) return;
      found.status = "SENT";
      found.runId = sent.id;
      found.error = "";
      found.updatedAt = new Date().toISOString();
    });
    return { stop: false };
  } catch (error) {
    const failure = mailFailure(error);
    updateStore((data) => {
      const found = data.applications.find((item) => item.id === row.id);
      if (!found) return;
      found.status = "FAILED";
      found.error = failure.text;
      found.updatedAt = new Date().toISOString();
    });
    return failure;
  }
}

function failOpenMail(userId, ids, text) {
  const wanted = new Set(ids);
  updateStore((data) => {
    for (const item of data.applications) {
      if (item.userId !== userId || !wanted.has(item.id)) continue;
      if (!["scheduled", "sending"].includes(item.status)) continue;
      item.status = "FAILED";
      item.error = text;
      item.updatedAt = new Date().toISOString();
    }
  });
}

let mailPumping = false;

async function pumpMailQueue() {
  if (mailPumping) return;
  mailPumping = true;
  try {
    const now = Date.now();
    const dueByUser = new Map();
    for (const item of readStore().applications) {
      if (item.channel !== "mail" || item.status !== "scheduled") continue;
      if (Date.parse(item.sendAt) > now) continue;
      const list = dueByUser.get(item.userId) || [];
      list.push(item);
      dueByUser.set(item.userId, list);
    }
    for (const [userId, rows] of dueByUser) {
      rows.sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt));
      const batch = rows.slice(0, MAIL_BATCH);
      const overflow = rows.slice(MAIL_BATCH);
      if (overflow.length) {
        updateStore((data) => {
          overflow.forEach((row, index) => {
            const found = data.applications.find((item) => item.id === row.id);
            if (!found || found.status !== "scheduled") return;
            const batchIndex = Math.floor(index / MAIL_BATCH) + 1;
            found.sendAt = new Date(now + batchIndex * MAIL_GAP_MS).toISOString();
            found.updatedAt = new Date().toISOString();
          });
        });
      }
      const user = readStore().users.find((item) => item.id === userId);
      const filePath = user?.profile?.filePath;
      if (!user?.mailbox?.refreshToken || !filePath || !fs.existsSync(filePath)) {
        failOpenMail(userId, batch.map((row) => row.id), "أرفق السيرة من جديد. الملف ما عاد موجود.");
        continue;
      }
      const access = await google.accessFromRefresh(mailbox.decryptSecret(user.mailbox.refreshToken));
      if (!access) {
        failOpenMail(
          userId,
          rows.map((row) => row.id),
          "جلسة Google انتهت. أعد الربط ووافق على إرسال البريد."
        );
        continue;
      }
      updateStore((data) => {
        for (const row of batch) {
          const found = data.applications.find((item) => item.id === row.id);
          if (!found || found.status !== "scheduled") continue;
          found.status = "sending";
          found.updatedAt = new Date().toISOString();
        }
      });
      const bytes = fs.readFileSync(filePath);
      const filename = attachmentName(user.profile.filename || "CV.pdf", bytes);
      const mime = mimeForFile(filename, bytes);
      let stop = false;
      for (const row of batch) {
        const current = readStore().applications.find((item) => item.id === row.id);
        if (!current || current.status !== "sending") continue;
        if (stop) {
          failOpenMail(userId, [row.id], "توقف الإرسال لأن صلاحية Google ناقصة.");
          continue;
        }
        const result = await deliverMail({ user, access, bytes, filename, mime, row: current });
        stop = result.stop;
        await new Promise((resolve) => setTimeout(resolve, MAIL_PAUSE_MS));
      }
      if (stop) {
        const rest = readStore()
          .applications.filter((item) => item.userId === userId && item.channel === "mail" && item.status === "scheduled")
          .map((item) => item.id);
        failOpenMail(userId, rest, "صلاحية الإرسال من Google ناقصة. أعد الربط ووافق على إرسال البريد.");
      }
    }
  } catch (error) {
    console.error(error);
  } finally {
    mailPumping = false;
  }
}

app.post("/api/dispatch", requireUser, async (req, res) => {
  try {
    const user = req.user;
    const profile = user.profile;
    if (!profile?.filePath || !fs.existsSync(profile.filePath)) {
      return res.status(400).json({ error: "أرفق ملف السيرة أولاً." });
    }
    const box = user.mailbox;
    if (box?.auth !== "google" || !box.refreshToken || !box.permissions?.send) {
      return res.status(400).json({ error: "اربط حساب Google حتى تطلع الرسائل من إيميلك." });
    }
    const access = await google.accessFromRefresh(mailbox.decryptSecret(box.refreshToken));
    if (!access) {
      return res.status(400).json({ error: "جلسة Google انتهت. أعد الربط ووافق على إرسال البريد." });
    }

    const mine = readStore().applications.filter((item) => item.userId === user.id);
    const taken = new Set(
      mine
        .filter(
          (item) =>
            item.channel === "mail" &&
            item.to &&
            ["SENT", "scheduled", "sending"].includes(item.status)
        )
        .map((item) => item.to)
    );
    const waiting = mine.filter((item) => item.channel === "mail" && item.status === "scheduled").length;
    const room = billingFor(user.id);
    const allowance = room.paid ? Number.POSITIVE_INFINITY : Math.max(0, room.limit - room.used);
    const pending = employers().filter((item) => !taken.has(item.email)).slice(0, allowance);
    const specialtyNote = profile.confidence ? `التخصص من السيرة: ${profile.specialtyLabel}.` : "";
    if (!pending.length) {
      if (!room.paid && room.used >= room.limit) {
        return res.status(402).json({ paywall: true, error: "التجربة شملت ٣ جهات." });
      }
      return res.json({
        applications: [],
        note: waiting ? `${specialtyNote} باقي ${waiting} رسالة، واحدة كل ٣٦ دقيقة.` : "الرسائل وصلت لهذي الجهات.",
      });
    }

    const start = nextMailStart(mine);
    const created = pending.map((employer, index) => {
      const stamp = new Date().toISOString();
      return {
        id: crypto.randomUUID(),
        userId: user.id,
        channel: "mail",
        boardId: "mail",
        boardName: employer.name,
        url: "",
        to: employer.email,
        sector: employer.sector,
        specialtyLabel: profile.specialtyLabel || "",
        status: "scheduled",
        sendAt: new Date(start + (index + 1) * MAIL_GAP_MS).toISOString(),
        runId: "",
        streamingUrl: "",
        result: null,
        error: "",
        steps: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
    });
    updateStore((data) => {
      data.applications.push(...created);
    });

    res.status(202).json({
      applications: created.map(publicApp),
      note: `${specialtyNote} ${created.length} رسالة من ${box.email}، واحدة كل ٣٦ دقيقة، ولو امتد الإرسال بعد ١٢ ساعة.`,
    });
  } catch (error) {
    httpError(res, error);
  }
});

app.post("/api/apply", requireUser, async (req, res) => {
  try {
    const profile = req.user.profile;
    if (!profile) return res.status(400).json({ error: "ارفع السيرة قبل التقديم." });
    const jobEmail = req.user.mailbox?.email || profile.emailForJobs || req.user.email;
    if (!req.user.mailbox?.permissions?.read || !req.user.mailbox?.permissions?.send) {
      return res.status(400).json({
        error: "الوكيل ما يستخدم الإيميل إلا بعد منح صلاحيات كاملة: قراءة وإرسال. اربط الإيميل من خانة جهات المملكة.",
      });
    }
    profile.emailForJobs = jobEmail;
    if (!req.user.consentAt) return res.status(400).json({ error: "الحساب غير مأذون له بالتقديم." });
    const key = apiKeyFor(req.user);
    if (!key) return res.status(400).json({ error: "مفتاح TinyFish غير متصل." });

    const known = boardsFor(profile);
    const boardIds = Array.isArray(req.body.boardIds) ? req.body.boardIds.map(String) : [];
    const links = Array.isArray(req.body.links) ? req.body.links.map(assertPublicHttps) : [];
    const targets = [
      ...known.filter((board) => boardIds.includes(board.id)).map((board) => ({
        boardId: board.id,
        boardName: board.name,
        url: board.url,
      })),
      ...links.map((url, index) => ({
        boardId: "link",
        boardName: `رابط ${index + 1}`,
        url,
      })),
    ].slice(0, CLICK_LIMIT);

    if (!targets.length) return res.status(400).json({ error: "اختر لوحة أو الصق رابط وظيفة." });

    const since = Date.now() - 24 * 60 * 60 * 1000;
    const used = readStore().applications.filter(
      (item) => item.userId === req.user.id && Date.parse(item.createdAt) > since
    ).length;
    if (used + targets.length > DAY_LIMIT) {
      return res.status(429).json({ error: `الحد اليومي ${DAY_LIMIT} وكيلاً. انتظر أو ألغِ التشغيلات القديمة.` });
    }

    const credentialItemId = String(
      Object.prototype.hasOwnProperty.call(req.body, "credentialItemId")
        ? req.body.credentialItemId
        : req.user.credentialItemId || ""
    ).trim();
    const submit = req.body.submit !== false;
    const created = updateStore((data) => {
      const rows = targets.map((target) => {
        const row = {
          id: crypto.randomUUID(),
          userId: req.user.id,
          boardId: target.boardId,
          boardName: target.boardName,
          url: target.url,
          specialtyLabel: profile.specialtyLabel,
          status: "queued",
          runId: "",
          streamingUrl: "",
          result: null,
          error: "",
          steps: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        data.applications.push(row);
        return row;
      });
      return rows;
    });

    await Promise.all(
      created.map(async (row) => {
        const goal = buildGoal({
          person: { name: req.user.name, email: jobEmail },
          profile,
          boardName: row.boardName,
          submit,
        });
        const body = {
          url: row.url,
          goal,
          browser_profile: "lite",
          proxy_config: { enabled: true, type: "tinyfish", country_code: "SA" },
          agent_config: { max_duration_seconds: 420 },
        };
        if (credentialItemId) {
          body.use_vault = true;
          body.credential_item_ids = [credentialItemId];
        }
        try {
          const started = await tinyfish.startRun(key, body);
          updateStore((data) => {
            const found = data.applications.find((item) => item.id === row.id);
            if (!found) return;
            found.runId = started.run_id || started.runId || "";
            found.status = "PENDING";
            found.error = started.error?.message || "";
            found.updatedAt = new Date().toISOString();
          });
        } catch (error) {
          updateStore((data) => {
            const found = data.applications.find((item) => item.id === row.id);
            if (!found) return;
            found.status = "FAILED";
            found.error = localError(error.message);
            found.updatedAt = new Date().toISOString();
          });
        }
      })
    );

    const ids = new Set(created.map((item) => item.id));
    const applications = readStore()
      .applications.filter((item) => ids.has(item.id))
      .map(publicApp);
    res.status(202).json({ applications });
  } catch (error) {
    httpError(res, error);
  }
});

app.post("/api/applications/:id/cancel", requireUser, async (req, res) => {
  const row = readStore().applications.find((item) => item.id === req.params.id && item.userId === req.user.id);
  if (!row) return res.status(404).json({ error: "التشغيل غير موجود." });
  const key = apiKeyFor(req.user);
  if (row.runId && key && ["PENDING", "RUNNING", "queued"].includes(row.status)) {
    try {
      await tinyfish.cancelRun(key, row.runId);
    } catch (error) {
      if (error.status !== 409) {
        return res.status(error.status || 502).json({ error: localError(error.message) });
      }
    }
  }
  const updated = updateStore((data) => {
    const found = data.applications.find((item) => item.id === row.id);
    found.status = "CANCELLED";
    found.updatedAt = new Date().toISOString();
    return found;
  });
  res.json({ application: publicApp(updated) });
});

app.use((error, _req, res, _next) => {
  if (error && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "حجم الملف أكبر من ٤ ميغابايت." });
  }
  if (error && /نوع الملف غير مدعوم/.test(error.message || "")) {
    return res.status(400).json({ error: error.message });
  }
  console.error(error);
  res.status(500).json({ error: "صار خطأ في الخادم." });
});

function billingFor(userId) {
  const data = readStore();
  data.devices ||= [];
  const paid = data.devices.some((item) => item.userId === userId && item.paidAt);
  const used = data.applications.filter(
    (item) =>
      item.userId === userId &&
      item.channel === "mail" &&
      ["SENT", "scheduled", "sending"].includes(item.status)
  ).length;
  return { paid, used, limit: FREE_MAIL };
}

function rememberDevice(userId, device) {
  const id = String(device || "").trim().slice(0, 80);
  if (!id) return;
  const data = readStore();
  data.devices ||= [];
  if (data.devices.some((item) => item.id === id)) return;
  updateStore((store) => {
    store.devices ||= [];
    store.devices.push({
      id,
      userId,
      paidAt: "",
      plan: "",
      createdAt: new Date().toISOString(),
    });
  });
}

function trimTrial(userId) {
  updateStore((data) => {
    data.devices ||= [];
    if (data.devices.some((item) => item.userId === userId && item.paidAt)) return;
    const rows = data.applications.filter((item) => item.userId === userId && item.channel === "mail");
    const sent = rows.filter((item) => item.status === "SENT").length;
    const keep = Math.max(0, FREE_MAIL - sent);
    const scheduled = rows
      .filter((item) => item.status === "scheduled")
      .sort((a, b) => String(a.sendAt).localeCompare(String(b.sendAt)));
    scheduled.slice(keep).forEach((row) => {
      row.status = "CANCELLED";
      row.error = "";
      row.updatedAt = new Date().toISOString();
    });
  });
}

function nextMailStart(mine) {
  const future = mine
    .filter((item) => item.channel === "mail" && ["scheduled", "sending"].includes(item.status))
    .map((item) => Date.parse(item.sendAt || ""))
    .filter((time) => time > Date.now());
  return future.length ? Math.max(...future) : Date.now();
}

function queueSavedMail(user) {
  const profile = user?.profile;
  if (!profile?.filePath || !fs.existsSync(profile.filePath)) return [];
  const box = user.mailbox;
  if (box?.auth !== "google" || !box.refreshToken || !box.permissions?.send) return [];
  const mine = readStore().applications.filter((item) => item.userId === user.id);
  const taken = new Set(
    mine
      .filter(
        (item) => item.channel === "mail" && item.to && ["SENT", "scheduled", "sending"].includes(item.status)
      )
      .map((item) => item.to)
  );
  const room = billingFor(user.id);
  const allowance = room.paid ? Number.POSITIVE_INFINITY : Math.max(0, room.limit - room.used);
  const pending = employers().filter((item) => !taken.has(item.email)).slice(0, allowance);
  if (!pending.length) return [];
  const start = nextMailStart(mine);
  const created = pending.map((employer, index) => {
    const stamp = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      userId: user.id,
      channel: "mail",
      boardId: "mail",
      boardName: employer.name,
      url: "",
      to: employer.email,
      sector: employer.sector,
      specialtyLabel: profile.specialtyLabel || "",
      status: "scheduled",
      sendAt: new Date(start + (index + 1) * MAIL_GAP_MS).toISOString(),
      runId: "",
      streamingUrl: "",
      result: null,
      error: "",
      steps: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
  });
  updateStore((data) => {
    data.applications.push(...created);
  });
  return created;
}

const port = Number(process.env.PORT) || 8787;
app.listen(port, () => {
  console.log(`safeer http://localhost:${port}`);
  updateStore((data) => {
    for (const item of data.applications) {
      if (item.channel === "mail" && item.status === "sending") {
        item.status = "scheduled";
        item.sendAt = new Date().toISOString();
      }
    }
  });
  for (const user of readStore().users) trimTrial(user.id);
  for (const user of readStore().users) {
    const queued = queueSavedMail(user);
    if (queued.length) console.log(`scheduled ${queued.length} messages`);
  }
  pumpMailQueue().catch((error) => console.error(error));
  setInterval(() => {
    pumpMailQueue().catch((error) => console.error(error));
  }, 60 * 1000);
});
