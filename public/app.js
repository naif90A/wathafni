const STATUS = {
  queued: "في الطابور",
  PENDING: "ينتظر متصفحاً",
  RUNNING: "يقدّم الآن",
  COMPLETED: "اكتمل",
  FAILED: "توقف",
  CANCELLED: "أُلغي",
  SENT: "في المُرسَل",
  scheduled: "دفعة لاحقة",
  sending: "تُرسل الآن",
};

const SAMPLE = `نورة الفهد
مصممة منتجات
خبرة 4 سنوات في تصميم الواجهات وتجربة المستخدم لمنتجات رقمية في الرياض.
أعمل يومياً على Figma و Adobe XD، وأبني أنظمة تصميم لتطبيقات خدمات.
مصممة UI/UX، product designer.
noura.design@example.com
0551234567`;

const state = {
  user: null,
  boards: [],
  runs: [],
  specialties: [],
  jobs: [],
  replies: [],
  poll: 0,
};

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => node.classList.remove("show"), 3200);
}

function deviceId() {
  const key = "safeer-device";
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      "X-Device": deviceId(),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || "تعذر إكمال الطلب.");
    error.status = response.status;
    throw error;
  }
  return payload;
}

function switchTab(which) {
  const register = which === "register";
  $("register-form").hidden = !register;
  $("login-form").hidden = register;
  $("tab-register").setAttribute("aria-selected", String(register));
  $("tab-login").setAttribute("aria-selected", String(!register));
  $("auth-error").textContent = "";
}

function showGate() {
  $("gate").hidden = false;
  $("desk").hidden = true;
  stopPoll();
}

function showDesk() {
  $("gate").hidden = true;
  $("desk").hidden = false;
  const user = state.user;
  const shown = user.mailbox?.googleName || user.name;
  const full = Boolean(user.mailbox?.permissions?.read && user.mailbox?.permissions?.send);
  $("who").textContent = `${shown} · ${user.mailbox?.email || user.email}`;
  $("key-state").textContent = full ? `الإرسال من ${user.mailbox.email}` : "اربط Google للإرسال";
  fillMailbox();
  $("mailbox-panel").hidden = full;
  $("analysis").hidden = true;
  $("launch").hidden = true;
  const bill = user.billing || { paid: false, used: 0, limit: 3 };
  const locked = !bill.paid && bill.used >= bill.limit;
  $("plans").hidden = !locked;
  $("cv-apply").hidden = locked;
  if (user.profile) fillAnalysis();
  fillRuns();
}

function fillMailbox() {
  const saved = state.user?.mailbox;
  const full = Boolean(saved?.permissions?.read && saved?.permissions?.send);
  $("mailbox-forget").hidden = !saved;
  $("google-connect").textContent = full && !saved.googleName ? "حدّث البيانات من Google" : full ? "إعادة الربط" : "اربط بحساب Google";
  const person = $("google-person");
  person.hidden = !saved;
  if (!saved) return;
  const name = saved.googleName || state.user.name;
  $("google-name").textContent = name;
  $("google-mail").textContent = saved.email || "";
  const photo = $("google-photo");
  const initial = $("google-initial");
  if (saved.googlePicture) {
    photo.hidden = false;
    photo.src = saved.googlePicture;
    photo.alt = name;
    initial.hidden = true;
  } else {
    photo.hidden = true;
    photo.removeAttribute("src");
    initial.hidden = false;
    initial.textContent = String(name || "س").trim().slice(0, 1);
  }
}

function fillSpecialtyOptions() {
  const current = state.user?.profile?.specialtyId || "";
  $("specialty").innerHTML = state.specialties
    .map((item) => `<option value="${esc(item.id)}"${item.id === current ? " selected" : ""}>${esc(item.label)}</option>`)
    .join("");
}

function fillAnalysis() {
  const profile = state.user.profile;
  $("confidence").textContent = profile.confidence
    ? `الثقة في الاقتراح ${profile.confidence}%${profile.matchedTerms?.length ? ` · ظهر في السيرة: ${profile.matchedTerms.join("، ")}` : ""}`
    : "ما لقينا إشارات كافية، اختر التخصص بنفسك.";
  $("skills").innerHTML = (profile.skills || []).map((skill) => `<li>${esc(skill)}</li>`).join("");
  $("summary").textContent = profile.summary || "";
  $("headline").value = profile.headline || "";
  $("phone").value = profile.phone || "";
  fillSpecialtyOptions();
  const cvEmail = profile.email && profile.email.toLowerCase() !== state.user.email.toLowerCase();
  $("cv-email-row").hidden = !cvEmail;
  $("cv-email-label").textContent = cvEmail ? `استخدم بريد السيرة في الطلبات: ${profile.email}` : "";
  $("use-cv-email").checked = cvEmail && profile.emailForJobs === profile.email;
}

function fillBoards() {
  $("board-list").innerHTML = state.boards
    .map(
      (board) => `<label class="board">
        <input type="checkbox" name="board" value="${esc(board.id)}" checked />
        <span>
          <strong>${esc(board.name)}</strong>
          <small>${esc(board.note)}</small>
          <a href="${esc(board.url)}" target="_blank" rel="noreferrer">صفحة البحث</a>
        </span>
      </label>`
    )
    .join("");
  const select = $("credential-select");
  const current = state.user.credentialItemId || "";
  const hasCurrent = [...select.options].some((option) => option.value === current);
  if (current && !hasCurrent && state.user.credentialLabel) {
    select.insertAdjacentHTML(
      "beforeend",
      `<option value="${esc(current)}">${esc(state.user.credentialLabel)}</option>`
    );
  }
  select.value = current;
}

function resultText(result) {
  if (!result) return "";
  if (typeof result === "string") return result;
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return "";
  }
}

function fillRuns() {
  const mail = state.runs
    .filter((run) => (run.to || run.boardId === "mail") && run.status !== "CANCELLED")
    .sort((a, b) => String(a.sendAt || a.createdAt).localeCompare(String(b.sendAt || b.createdAt)));
  if (!mail.length) {
    $("runs").innerHTML = `<p class="muted">ما فيه رسائل بعد. أرفق السيرة واضغط تقديم.</p>`;
    return;
  }
  $("runs").innerHTML = mail
    .map((run) => {
      const when = run.status === "scheduled" && run.sendAt ? `الدفعة ${batchWhen(run.sendAt)}` : "";
      return `<article class="run">
        <h3>${esc(run.boardName)} <span class="status ${esc(run.status)}">${esc(STATUS[run.status] || run.status)}</span></h3>
        ${run.to ? `<p>${esc([run.sector, run.to].filter(Boolean).join(" · "))}</p>` : `<p>${esc(run.specialtyLabel || "")}</p>`}
        ${when ? `<p>${esc(when)}</p>` : ""}
        ${run.error ? `<p>${esc(run.error)}</p>` : ""}
        ${run.status === "scheduled" ? `<button class="text-btn" type="button" data-cancel="${esc(run.id)}">إيقاف هذي الدفعة</button>` : ""}
      </article>`;
    })
    .join("");
  fillReplies();
}

function fillReplies() {
  const node = $("replies");
  if (!node) return;
  if (!state.replies.length) {
    node.innerHTML = `<p class="muted">ما وصلت ردود من الشركات بعد.</p>`;
    return;
  }
  node.innerHTML = state.replies
    .map((item) => {
      const kind = item.verdict === "قبول" ? "accept" : item.verdict === "رفض" ? "reject" : "";
      return `<article class="run">
        <h3>${esc(item.company)} <span class="status ${kind}">${esc(item.verdict)}</span></h3>
        ${item.excerpt ? `<p>${esc(item.excerpt)}</p>` : ""}
      </article>`;
    })
    .join("");
}

function batchWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("ar-SA", { hour: "numeric", minute: "2-digit" });
}

function stopPoll() {
  if (state.poll) clearInterval(state.poll);
  state.poll = 0;
}

function watchRuns() {
  const active = state.runs.some((run) => ["PENDING", "RUNNING", "queued", "scheduled", "sending"].includes(run.status));
  if (!active) {
    stopPoll();
    return;
  }
  if (state.poll) return;
  state.poll = setInterval(async () => {
    try {
      const payload = await api("/api/applications");
      state.runs = payload.applications;
      fillRuns();
      await refreshReplies();
      if (!state.runs.some((run) => ["PENDING", "RUNNING", "queued", "scheduled", "sending"].includes(run.status))) stopPoll();
    } catch {
      /* keep the last list if a refresh fails */
    }
  }, 4000);
}

async function refreshReplies() {
  try {
    const payload = await api("/api/replies");
    state.replies = payload.replies || [];
    fillReplies();
  } catch {
    fillReplies();
  }
}

async function refreshRuns() {
  const payload = await api("/api/applications");
  state.runs = payload.applications;
  fillRuns();
  watchRuns();
  await refreshReplies();
}

async function enter(user) {
  state.user = user;
  if (!state.specialties.length) {
    const payload = await api("/api/specialties");
    state.specialties = payload.specialties;
  }
  if (user.profile) {
    const boards = await api("/api/boards");
    state.boards = boards.boards;
  } else {
    state.boards = [];
  }
  showDesk();
  fillBoards();
  const googleResult = new URLSearchParams(location.search).get("google");
  const googleNotes = {
    ok: "تم الربط. Google منح قراءة البريد وإرساله، والتقديم يطلع من هذا الإيميل.",
    denied: "أُلغي الربط من صفحة Google.",
    state: "انتهت جلسة الربط. اضغط الربط مرة ثانية.",
    scope: "وافق على قراءة البريد وإرساله معاً، ثم أعد الربط.",
    token: "Google ما أكمل المصادقة. أعد الربط.",
    config: "ربط Google غير مهيأ بعد.",
  };
  if (googleNotes[googleResult]) {
    if (googleResult === "ok") toast(googleNotes.ok);
    else $("mailbox-error").textContent = googleNotes[googleResult];
    history.replaceState(null, "", location.pathname + "#work");
  }
  await refreshRuns();
}

function askConfirm(text) {
  $("confirm-text").textContent = text;
  const dialog = $("confirm");
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "go"),
      { once: true }
    );
    dialog.showModal();
  });
}

$("tab-register").addEventListener("click", () => switchTab("register"));
$("tab-login").addEventListener("click", () => switchTab("login"));

$("register-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("auth-error").textContent = "";
  const form = new FormData(event.currentTarget);
  try {
    const payload = await api("/api/register", {
      method: "POST",
      body: JSON.stringify({
        name: form.get("name"),
        email: form.get("email"),
        password: form.get("password"),
        consent: form.get("consent") === "on",
      }),
    });
    toast("تم إنشاء الحساب. ارفع سيرتك.");
    await enter(payload.user);
  } catch (error) {
    $("auth-error").textContent = error.message;
  }
});

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("auth-error").textContent = "";
  const form = new FormData(event.currentTarget);
  try {
    const payload = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
    });
    await enter(payload.user);
  } catch (error) {
    $("auth-error").textContent = error.message;
  }
});

async function startKingdomApply() {
  $("cv-apply-error").textContent = "";
  const button = $("cv-apply");
  if (!state.user?.mailbox?.permissions?.send) {
    $("mailbox-panel").hidden = false;
    $("cv-apply-error").textContent = "اربط Google أولاً حتى تطلع الرسائل من إيميلك.";
    return;
  }
  const file = $("cv-file").files[0];
  if (!file && !state.user.profile?.filename) {
    $("cv-apply-error").textContent = "أرفق ملف السيرة.";
    return;
  }
  button.disabled = true;
  const previous = button.textContent;
  button.textContent = "جارٍ الإرسال…";
  try {
    if (file) {
      const body = new FormData();
      body.append("cv", file);
      const uploaded = await api("/api/cv", { method: "POST", body });
      state.user = uploaded.user;
      state.boards = uploaded.boards;
      showDesk();
    }
    const payload = await api("/api/dispatch", { method: "POST", body: "{}" });
    const me = await api("/api/me");
    state.user = me.user;
    showDesk();
    const fresh = await api("/api/applications");
    state.runs = fresh.applications.length ? fresh.applications : payload.applications.concat(state.runs);
    fillRuns();
    const sent = (payload.applications || []).filter((item) => item.status === "SENT");
    const later = (payload.applications || []).filter((item) => item.status === "scheduled");
    if (sent.length || later.length) toast(payload.note || "بدأت الدفعات.");
    else $("cv-apply-error").textContent = payload.note || "ما انرسل شيء.";
  } finally {
    button.disabled = false;
    button.textContent = previous || "تقديم";
  }
}

$("cv-apply").addEventListener("click", async () => {
  $("cv-apply-error").textContent = "";
  try {
    await startKingdomApply();
  } catch (error) {
    if (String(error.message).includes("٣ جهات")) {
      $("plans").hidden = false;
      $("cv-apply").hidden = true;
      return;
    }
    $("cv-apply-error").textContent = error.message;
  }
});

$("mailbox-forget").addEventListener("click", async () => {
  const payload = await api("/api/mailbox", { method: "DELETE" });
  state.user = payload.user;
  state.jobs = [];
  $("mailbox-jobs").innerHTML = "";
  fillMailbox();
  toast("انفصل الإيميل.");
});

$("logout").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST", body: "{}" });
  state.user = null;
  showGate();
});

$("sample-btn").addEventListener("click", () => {
  $("cv-text").value = SAMPLE;
  $("cv-file").value = "";
  $("file-name").textContent = "PDF أو DOCX أو TXT · حتى ٤ ميغابايت";
});

$("cv-file").addEventListener("change", () => {
  const file = $("cv-file").files[0];
  $("file-name").textContent = file ? file.name : "PDF أو DOCX أو TXT · حتى ٤ ميغابايت";
});

$("cv-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("cv-error").textContent = "";
  const file = $("cv-file").files[0];
  const text = $("cv-text").value.trim();
  try {
    let payload;
    if (file) {
      const body = new FormData();
      body.append("cv", file);
      payload = await api("/api/cv", { method: "POST", body });
    } else if (text) {
      payload = await api("/api/cv-text", { method: "POST", body: JSON.stringify({ text }) });
    } else {
      $("cv-error").textContent = "ارفع ملفاً أو الصق نص السيرة.";
      return;
    }
    state.user = payload.user;
    state.boards = payload.boards;
    showDesk();
    fillBoards();
    toast(`التخصص المقترح: ${payload.user.profile.specialtyLabel}`);
  } catch (error) {
    $("cv-error").textContent = error.message;
  }
});

$("profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const payload = await api("/api/profile", {
      method: "PATCH",
      body: JSON.stringify({
        specialtyId: $("specialty").value,
        phone: $("phone").value,
        headline: $("headline").value,
        useCvEmail: $("use-cv-email").checked,
      }),
    });
    state.user = payload.user;
    state.boards = payload.boards;
    fillAnalysis();
    fillBoards();
    toast("تم حفظ التخصص.");
  } catch (error) {
    toast(error.message);
  }
});

$("apply-btn").addEventListener("click", async () => {
  $("apply-error").textContent = "";
  if (!state.user.tinyfishKeySet) {
    $("apply-error").textContent = "مفتاح TinyFish غير متصل.";
    $("settings").showModal();
    return;
  }
  const boardIds = [...document.querySelectorAll('input[name="board"]:checked')].map((node) => node.value);
  const links = $("links").value.split(/\s+/).map((item) => item.trim()).filter(Boolean);
  const count = Math.min(6, boardIds.length + links.length);
  if (!count) {
    $("apply-error").textContent = "اختر لوحة أو الصق رابط وظيفة.";
    return;
  }
  const ok = await askConfirm(
    `سيبدأ ${count} ${count === 1 ? "وكيل" : "وكلاء"} عبر TinyFish على تخصص «${state.user.profile.specialtyLabel}». التقديم يتم باسم ${state.user.name}.`
  );
  if (!ok) return;
  $("apply-btn").disabled = true;
  try {
    const payload = await api("/api/apply", {
      method: "POST",
      body: JSON.stringify({
        boardIds,
        links,
        submit: $("submit-now").checked,
        credentialItemId: $("credential-select").value,
      }),
    });
    const fresh = await api("/api/applications");
    state.runs = fresh.applications.length ? fresh.applications : payload.applications.concat(state.runs);
    fillRuns();
    watchRuns();
    const failed = payload.applications.filter((item) => item.status === "FAILED");
    toast(
      failed.length === payload.applications.length
        ? failed[0].error || "الوكيل ما انطلق."
        : "انطلقت الوكلاء. تابع حالتها من السجل."
    );
  } catch (error) {
    $("apply-error").textContent = error.message;
  } finally {
    $("apply-btn").disabled = false;
  }
});

$("runs").addEventListener("click", async (event) => {
  const id = event.target?.dataset?.cancel;
  if (!id) return;
  try {
    await api(`/api/applications/${id}/cancel`, { method: "POST", body: "{}" });
    await refreshRuns();
  } catch (error) {
    toast(error.message);
  }
});

$("plan-month").addEventListener("click", () => {
  $("cv-apply-error").textContent = "الشهر ٣٠ ريال. الإرسال لكل الجهات بعد تأكيد الدفع.";
});
$("plan-year").addEventListener("click", () => {
  $("cv-apply-error").textContent = "السنة ٩٩ ريال. الإرسال لكل الجهات بعد تأكيد الدفع.";
});

if ($("open-settings")) {
  $("open-settings").addEventListener("click", () => {
    $("settings-error").textContent = "";
    $("settings").showModal();
  });
}
$("close-settings").addEventListener("click", () => $("settings").close());

$("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("settings-error").textContent = "";
  const tinyfishKey = $("tinyfish-key").value.trim();
  if (!tinyfishKey) {
    $("settings").close();
    return;
  }
  try {
    const payload = await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ tinyfishKey }),
    });
    state.user = payload.user;
    $("tinyfish-key").value = "";
    $("key-state").textContent = "TinyFish جاهز";
    $("apply-error").textContent = "";
    toast("تم حفظ المفتاح على هذا الجهاز.");
    $("settings").close();
  } catch (error) {
    $("settings-error").textContent = error.message;
  }
});

$("clear-key").addEventListener("click", async () => {
  try {
    const payload = await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ tinyfishKey: "" }),
    });
    state.user = payload.user;
    $("key-state").textContent = state.user.tinyfishKeySet ? "TinyFish جاهز" : "المفتاح ناقص";
    toast(state.user.tinyfishKeySet ? "بقي مفتاح البيئة." : "تم حذف المفتاح.");
  } catch (error) {
    $("settings-error").textContent = error.message;
  }
});

$("vault-refresh").addEventListener("click", async () => {
  $("settings-error").textContent = "";
  try {
    const payload = await api("/api/vault");
    const select = $("credential-select");
    const current = select.value;
    select.innerHTML = `<option value="">بدون خزنة — يتخطى المواقع التي تطلب دخولاً</option>`;
    $("vault-list").innerHTML = payload.items.length
      ? payload.items
          .map((item) => {
            select.insertAdjacentHTML(
              "beforeend",
              `<option value="${esc(item.itemId)}">${esc(item.label)}${item.domains?.length ? ` · ${esc(item.domains.join("، "))}` : ""}</option>`
            );
            return `<li>${esc(item.label)}${item.domains?.length ? ` — ${esc(item.domains.join("، "))}` : ""}</li>`;
          })
          .join("")
      : "<li>الخزنة فاضية أو غير مربوطة من حساب TinyFish.</li>";
    if ([...select.options].some((option) => option.value === current)) select.value = current;
    toast("تم تحديث عناصر الخزنة.");
  } catch (error) {
    $("settings-error").textContent = error.message;
  }
});

$("credential-select").addEventListener("change", async () => {
  const select = $("credential-select");
  try {
    const payload = await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        credentialItemId: select.value,
        credentialLabel: select.selectedOptions[0]?.textContent || "",
      }),
    });
    state.user = payload.user;
  } catch (error) {
    toast(error.message);
  }
});

api("/api/me")
  .then((payload) => enter(payload.user))
  .catch(() => {
    showGate();
    if (new URLSearchParams(location.search).get("google") === "login") {
      $("auth-error").textContent = "سجل دخولك أولاً، ثم اربط حساب Google.";
    }
  });
