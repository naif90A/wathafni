const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
const KEY_FILE = path.join(DATA_DIR, "secret.key");

const PROVIDERS = {
  gmail: { host: "imap.gmail.com", port: 993 },
  outlook: { host: "outlook.office365.com", port: 993 },
  icloud: { host: "imap.mail.me.com", port: 993 },
};

const JOB_WORDS = [
  "وظيفة",
  "توظيف",
  "شاغر",
  "فرصة",
  "مرشح",
  "job",
  "jobs",
  "hiring",
  "career",
  "careers",
  "vacancy",
  "opening",
  "recruit",
  "applicant",
  "application",
  "interview",
];

const SKIP_HOST = /(unsubscribe|list-manage|mailchimp|mandrill|schema\.org|w3\.org|gstatic|googleusercontent|fonts\.|accounts\.google|docs\.google|drive\.google|mail\.google|outlook\.office|login\.|signin\.)/i;

function secretKey() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(32));
  const key = fs.readFileSync(KEY_FILE);
  if (key.length !== 32) {
    const error = new Error("مفتاح التخزين المحلي تالف.");
    error.status = 500;
    throw error;
  }
  return key;
}

function encryptSecret(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const data = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return {
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
    data: data.toString("hex"),
  };
}

function decryptSecret(payload) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(payload.iv, "hex"));
  decipher.setAuthTag(Buffer.from(payload.tag, "hex"));
  const plain = Buffer.concat([decipher.update(Buffer.from(payload.data, "hex")), decipher.final()]);
  return plain.toString("utf8");
}

function providerConfig(provider) {
  const config = PROVIDERS[provider];
  if (!config) {
    const error = new Error("اختر Gmail أو Outlook أو iCloud.");
    error.status = 400;
    throw error;
  }
  return config;
}

function looksLikeJob(text) {
  const hay = String(text || "").toLowerCase();
  return JOB_WORDS.some((word) => hay.includes(word.toLowerCase()));
}

function cleanUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || "").replace(/&amp;/g, "&"));
  } catch {
    return "";
  }
  if (url.protocol !== "https:") return "";
  if (url.hostname === "www.google.com" && url.pathname === "/url") {
    const target = url.searchParams.get("q") || url.searchParams.get("url");
    return target ? cleanUrl(target) : "";
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || /^(127\.|10\.|192\.168\.|0\.0\.0\.0)/.test(host)) return "";
  if (SKIP_HOST.test(host + url.pathname)) return "";
  url.hash = "";
  ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "mc_cid", "mc_eid"].forEach((key) => {
    url.searchParams.delete(key);
  });
  return url.toString();
}

function linksFromText(text) {
  const found = String(text || "").match(/https:\/\/[^\s<>"')\]]+/g) || [];
  const unique = [];
  for (const raw of found) {
    const url = cleanUrl(raw.replace(/[.,;]+$/, ""));
    if (url && !unique.includes(url)) unique.push(url);
  }
  return unique;
}

async function loadMailLibs() {
  let imapflow;
  try {
    imapflow = require("imapflow");
  } catch (error) {
    if (error.code !== "ERR_REQUIRE_ESM") throw error;
    imapflow = await import("imapflow");
  }
  let mailparser;
  try {
    mailparser = require("mailparser");
  } catch (error) {
    if (error.code !== "ERR_REQUIRE_ESM") throw error;
    mailparser = await import("mailparser");
  }
  return { ImapFlow: imapflow.ImapFlow, simpleParser: mailparser.simpleParser };
}

function arabicImapError(error) {
  const text = String(error && (error.responseText || error.message) || "");
  if (/auth|invalid credentials|login|authentication/i.test(text)) {
    return "الإيميل رفض الصلاحية. كلمة الدخول العادية ما تمنح وكيلاً صلاحية كاملة. من أمان Gmail أنشئ كلمة مرور التطبيق بعد التحقق بخطوتين، وهي صلاحية القراءة والإرسال.";
  }
  if (/timeout|timed out|ENOTFOUND|ECONNREFUSED/i.test(text)) {
    return "ما قدرنا نصل لخادم الإيميل. تأكد إن IMAP مفعّل في إعدادات البريد.";
  }
  return "قراءة الإيميل توقفت. تأكد من كلمة مرور التطبيق وتفعيل IMAP.";
}

function hostsFor(email) {
  const domain = String(email || "").split("@")[1] || "";
  if (/^(outlook|hotmail|live)\./.test(domain)) {
    return {
      imapHost: "outlook.office365.com",
      smtpHost: "smtp-mail.outlook.com",
      smtpPort: 587,
      smtpSecure: false,
    };
  }
  return {
    imapHost: "imap.gmail.com",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
  };
}

async function imapLogin(email, host, appPassword) {
  const { ImapFlow } = await loadMailLibs();
  const client = new ImapFlow({
    host,
    port: 993,
    secure: true,
    auth: { user: email, pass: appPassword },
    logger: false,
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 20000,
  });
  try {
    await client.connect();
    await client.logout();
  } catch (error) {
    try {
      client.close();
    } catch {
      /* already closed */
    }
    const wrapped = new Error(arabicImapError(error));
    wrapped.status = 400;
    throw wrapped;
  }
}

async function verifyFullAccess({ email, appPassword }) {
  const hosts = hostsFor(email);
  await imapLogin(email, hosts.imapHost, appPassword);
  const nodemailer = require("nodemailer");
  const transport = nodemailer.createTransport({
    host: hosts.smtpHost,
    port: hosts.smtpPort,
    secure: hosts.smtpSecure,
    auth: { user: email, pass: appPassword },
  });
  try {
    await transport.verify();
  } catch (error) {
    const wrapped = new Error(
      "قراءة البريد نجحت، وصلاحية الإرسال انرفضت. من أمان Gmail أنشئ كلمة مرور التطبيق وفعّل IMAP."
    );
    wrapped.status = 400;
    throw wrapped;
  }
  return { read: true, send: true };
}

async function scanMailbox({ email, provider, appPassword }) {
  const config = providerConfig(provider);
  const { ImapFlow, simpleParser } = await loadMailLibs();
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: true,
    auth: { user: email, pass: appPassword },
    logger: false,
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 25000,
  });
  const jobs = [];
  let lock;
  try {
    await client.connect();
    lock = await client.getMailboxLock("INBOX");
    const since = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000);
    const found = await client.search({ since });
    const uids = Array.isArray(found) ? found.slice(-25) : [];
    if (!uids.length) return [];
    for await (const message of client.fetch(uids, { envelope: true, source: true }, { uid: true })) {
      const parsed = await simpleParser(message.source);
      const subject = parsed.subject || message.envelope?.subject || "";
      const from = parsed.from?.text || "";
      const body = `${subject}\n${from}\n${parsed.text || ""}\n${parsed.html || ""}`;
      if (!looksLikeJob(body)) continue;
      const date = parsed.date ? new Date(parsed.date).toISOString() : "";
      for (const url of linksFromText(body).slice(0, 3)) {
        if (jobs.some((job) => job.url === url)) continue;
        jobs.push({ subject: subject.slice(0, 140), from: from.slice(0, 120), date, url });
        if (jobs.length >= 12) return jobs;
      }
    }
    return jobs;
  } catch (error) {
    const wrapped = new Error(arabicImapError(error));
    wrapped.status = 400;
    throw wrapped;
  } finally {
    if (lock) lock.release();
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

module.exports = {
  encryptSecret,
  decryptSecret,
  providerConfig,
  cleanUrl,
  linksFromText,
  looksLikeJob,
  scanMailbox,
  verifyFullAccess,
  hostsFor,
};
