const crypto = require("crypto");

const SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
];

function clientConfig() {
  return {
    clientId: String(process.env.GOOGLE_CLIENT_ID || "").trim(),
    clientSecret: String(process.env.GOOGLE_CLIENT_SECRET || "").trim(),
  };
}

function configured() {
  const { clientId, clientSecret } = clientConfig();
  return Boolean(clientId && clientSecret);
}

function authorizationUrl({ redirectUri, state }) {
  const { clientId } = clientConfig();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

async function exchangeCode({ code, redirectUri }) {
  const { clientId, clientSecret } = clientConfig();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    const error = new Error("Google ما أكمل المصادقة. أعد الربط ووافق على الصلاحيات.");
    error.status = 400;
    throw error;
  }
  return payload;
}

function grantedPermissions(scope) {
  const scopes = String(scope || "").split(/\s+/);
  const full = scopes.includes("https://mail.google.com/");
  return {
    read: full || scopes.includes("https://www.googleapis.com/auth/gmail.readonly"),
    send: full || scopes.includes("https://www.googleapis.com/auth/gmail.send"),
  };
}

function safePicture(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:") return "";
    if (!url.hostname.endsWith("googleusercontent.com") && !url.hostname.endsWith("ggpht.com")) return "";
    return url.toString().slice(0, 500);
  } catch {
    return "";
  }
}

async function accessFromRefresh(refreshToken) {
  const { clientId, clientSecret } = clientConfig();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) return "";
  return payload.access_token;
}

async function mailboxIdentity(accessToken) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const [userinfoRes, profileRes] = await Promise.all([
    fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers }),
    fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers }),
  ]);
  const userinfo = await userinfoRes.json().catch(() => ({}));
  if (!userinfoRes.ok || !userinfo.email) {
    const error = new Error("Google ما رجّع إيميل الحساب.");
    error.status = 400;
    throw error;
  }
  if (!profileRes.ok) {
    const error = new Error("فعّل Gmail API في مشروع Google، ثم أعد الربط.");
    error.status = 400;
    throw error;
  }
  return {
    email: String(userinfo.email).trim().toLowerCase(),
    name: String(userinfo.name || userinfo.given_name || "").trim().slice(0, 80),
    picture: safePicture(userinfo.picture),
  };
}

function encodeWord(value) {
  const text = String(value || "");
  if (/^[\x20-\x7E]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

function foldBase64(buffer) {
  return Buffer.from(buffer).toString("base64").replace(/(.{76})/g, "$1\r\n");
}

function asciiAttachmentName(name) {
  const ext = pathExt(name);
  const base = String(name || "")
    .slice(0, Math.max(0, String(name || "").length - ext.length))
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/^\.+/, "")
    .trim();
  return `${base || "CV"}${ext}`.slice(0, 80);
}

function pathExt(name) {
  const match = String(name || "").toLowerCase().match(/\.(pdf|docx|txt)$/);
  return match ? `.${match[1]}` : ".pdf";
}

function buildRawMessage({ fromName, fromEmail, to, subject, text, filename, mime, bytes }) {
  const boundary = `safeer_${crypto.randomBytes(12).toString("hex")}`;
  const safeName = String(filename || "CV.pdf").replace(/[\r\n"]/g, "").slice(0, 80) || "CV.pdf";
  const asciiName = asciiAttachmentName(safeName);
  const headers = [
    `From: ${encodeWord(fromName)} <${fromEmail}>`,
    `To: ${to}`,
    `Subject: ${encodeWord(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];
  const body = [
    headers.join("\r\n"),
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    foldBase64(Buffer.from(String(text || ""), "utf8")),
    `--${boundary}`,
    `Content-Type: ${mime || "application/octet-stream"}; name="${asciiName}"`,
    `Content-Disposition: attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    "Content-Transfer-Encoding: base64",
    "",
    foldBase64(bytes),
    `--${boundary}--`,
    "",
  ].join("\r\n");
  return Buffer.from(body).toString("base64url");
}

async function sendRaw(accessToken, raw) {
  const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.id) {
    const error = new Error("Gmail رفض الإرسال.");
    error.status = response.status || 502;
    throw error;
  }
  return { id: String(payload.id) };
}

function decodeEntities(value) {
  return String(value || "")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function plainParts(part, chunks) {
  if (!part) return;
  if (part.mimeType === "text/plain" && part.body?.data) {
    chunks.push(Buffer.from(part.body.data, "base64url").toString("utf8"));
  }
  for (const child of part.parts || []) plainParts(child, chunks);
}

function replyVerdict(text) {
  const hay = decodeEntities(text).toLowerCase();
  const accept = [
    "تم قبول",
    "قبولك",
    "مقبول",
    "عرض وظيفي",
    "عرض العمل",
    "مبروك",
    "تهانينا",
    "ندعوك للمقابلة",
    "دعوة لمقابلة",
    "موعد مقابلة",
    "interview",
    "job offer",
    "offer letter",
    "pleased to offer",
    "congratulations",
    "you have been selected",
    "shortlisted",
  ];
  const reject = [
    "نعتذر",
    "نأسف",
    "نأسف لإبلاغك",
    "لم يتم اختيار",
    "لم يتم قبول",
    "غير مقبول",
    "لن يتم استكمال",
    "لن نتمكن من",
    "مع أمنياتنا لك بالتوفيق",
    "unfortunately",
    "regret to",
    "not selected",
    "not be moving forward",
    "unsuccessful",
    "other candidates",
    "position has been filled",
    "we will not be proceeding",
  ];
  const accepted = accept.some((phrase) => hay.includes(phrase));
  const rejected = reject.some((phrase) => hay.includes(phrase));
  if (accepted && !rejected) return "قبول";
  if (rejected && !accepted) return "رفض";
  return "";
}

function headerValue(headers, name) {
  const found = (headers || []).find((item) => String(item.name || "").toLowerCase() === name);
  return found ? String(found.value || "") : "";
}

function addressFrom(from) {
  const match = String(from || "").match(/<([^>]+)>/);
  const raw = match ? match[1] : from;
  return String(raw || "").trim().toLowerCase();
}

async function companyReplies(accessToken, contacts) {
  const unique = [];
  const seen = new Set();
  for (const item of contacts || []) {
    const email = String(item.email || "").trim().toLowerCase();
    if (!email.includes("@") || seen.has(email)) continue;
    seen.add(email);
    unique.push({ email, name: String(item.name || email).slice(0, 80) });
  }
  if (!unique.length) return [];
  const domains = [...new Set(unique.map((item) => item.email.split("@")[1]))].slice(0, 30);
  const q = `newer_than:30d (${domains.map((domain) => `from:${domain}`).join(" OR ")})`;
  const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
  listUrl.searchParams.set("q", q);
  listUrl.searchParams.set("maxResults", "20");
  const listRes = await fetch(listUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
  const list = await listRes.json().catch(() => ({}));
  if (!listRes.ok) return [];
  const ids = (list.messages || []).map((item) => item.id).filter(Boolean).slice(0, 20);
  const messages = await Promise.all(
    ids.map(async (id) => {
      const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}`);
      url.searchParams.set("format", "full");
      const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return null;
      const headers = payload.payload?.headers || [];
      const from = headerValue(headers, "from");
      const email = addressFrom(from);
      if (!email || /mailer-daemon|postmaster|no-reply|noreply|do-not-reply/.test(email)) return null;
      const domain = email.split("@")[1] || "";
      const contact =
        unique.find((item) => item.email === email) || unique.find((item) => item.email.endsWith(`@${domain}`));
      if (!contact) return null;
      const chunks = [];
      plainParts(payload.payload, chunks);
      const body = decodeEntities(chunks.join("\n")).slice(0, 4000);
      const subject = decodeEntities(headerValue(headers, "subject"));
      const snippet = decodeEntities(payload.snippet);
      const verdict = replyVerdict(`${subject}\n${body || snippet}`);
      if (!verdict) return null;
      return {
        company: contact.name,
        email: contact.email,
        verdict,
        excerpt: (snippet || body).slice(0, 140),
        at: Number(payload.internalDate) || 0,
      };
    })
  );
  const byCompany = new Map();
  for (const item of messages.filter(Boolean)) {
    const key = item.email;
    const prev = byCompany.get(key);
    if (!prev || item.at > prev.at) byCompany.set(key, item);
  }
  return [...byCompany.values()]
    .sort((a, b) => b.at - a.at)
    .map(({ company, email, verdict, excerpt }) => ({ company, email, verdict, excerpt }));
}

module.exports = {
  SCOPES,
  configured,
  authorizationUrl,
  exchangeCode,
  grantedPermissions,
  accessFromRefresh,
  mailboxIdentity,
  buildRawMessage,
  sendRaw,
  companyReplies,
};
