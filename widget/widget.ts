/**
 * Embeddable chat widget. Usage:
 *   <script src="https://YOUR-SERVER/widget.js" data-key="pk_..." async></script>
 * Optional attributes: data-lang="uz|ru|en", data-position="left".
 */
type Lang = "uz" | "ru" | "en";
interface Config {
  name: string;
  welcome: string;
  color: string;
  lang: Lang;
  leads: boolean;
}
interface ChatMessage {
  id: number;
  role: "user" | "assistant" | "operator";
  content: string;
}
interface Api {
  open(): void;
  close(): void;
  setContext(context: Record<string, unknown> | null): void;
  setLanguage(lang: Lang): void;
}
declare global {
  interface Window {
    CfoChatbot?: Api;
  }
}

const TEXT = {
  uz: {
    open: "Chatni ochish", close: "Yopish", placeholder: "Savolingizni yozing…", send: "Yuborish",
    welcome: "Salom! Moliyaviy ma'lumotlar bo'yicha savolingizni yozing.",
    typing: "Javob yozilmoqda…", operator: "Operator", again: "Yangi suhbat",
    failed: "Xabar yuborilmadi. Internetni tekshirib, qayta urinib ko'ring.",
    busy: "Xabarlar juda ko'p. Bir daqiqadan keyin qayta yozing.",
    lead: "Ariza qoldirish", name: "Ismingiz", contact: "Telefon yoki email", request: "Nima kerak?",
    submit: "Arizani yuborish", back: "Chatga qaytish", sent: "Ariza yuborildi. Siz bilan bog'lanamiz.",
  },
  ru: {
    open: "Открыть чат", close: "Закрыть", placeholder: "Напишите вопрос…", send: "Отправить",
    welcome: "Здравствуйте! Задайте вопрос о финансовых данных.",
    typing: "Пишу ответ…", operator: "Оператор", again: "Новый диалог",
    failed: "Сообщение не отправлено. Проверьте интернет и попробуйте ещё раз.",
    busy: "Слишком много сообщений. Напишите снова через минуту.",
    lead: "Оставить заявку", name: "Ваше имя", contact: "Телефон или email", request: "Что вам нужно?",
    submit: "Отправить заявку", back: "Вернуться в чат", sent: "Заявка отправлена. Мы свяжемся с вами.",
  },
  en: {
    open: "Open chat", close: "Close", placeholder: "Type your question…", send: "Send",
    welcome: "Hello! Ask a question about the financial data.",
    typing: "Writing a reply…", operator: "Operator", again: "New conversation",
    failed: "Your message wasn't sent. Check your connection and try again.",
    busy: "Too many messages. Try again in a minute.",
    lead: "Leave a request", name: "Your name", contact: "Phone or email", request: "What do you need?",
    submit: "Send request", back: "Back to chat", sent: "Request sent. We'll get in touch with you.",
  },
} satisfies Record<Lang, Record<string, string>>;

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.root { --c: #0a0a0a; --on: #fff; position: fixed; right: 20px; bottom: 20px; z-index: 2147483000;
  font: 15px/1.45 Manrope, system-ui, -apple-system, "Segoe UI", sans-serif; color: #18181b; }
.root.left { right: auto; left: 20px; }
button, input, textarea { font: inherit; color: inherit; }
button { cursor: pointer; border: 0; background: none; }
:focus-visible { outline: 2px solid var(--c); outline-offset: 2px; }
.launcher { width: 56px; height: 56px; border-radius: 50%; background: var(--c); color: var(--on);
  display: grid; place-items: center; box-shadow: 0 6px 20px rgb(0 0 0 / .22); margin-left: auto; position: relative; }
.left .launcher { margin-left: 0; }
.dot { position: absolute; top: 2px; right: 2px; width: 14px; height: 14px; border-radius: 50%;
  background: #dc3c3d; border: 2px solid #fff; }
.panel { width: 380px; height: min(600px, calc(100dvh - 110px)); margin-bottom: 12px; background: #fff;
  border: 1px solid #e4e4e7; border-radius: 16px; box-shadow: 0 12px 40px rgb(0 0 0 / .18);
  display: flex; flex-direction: column; overflow: hidden; }
header { display: flex; align-items: center; gap: 4px; padding: 12px 8px 12px 16px; border-bottom: 1px solid #e4e4e7; }
header strong { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.icon { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 8px; color: #52525b; }
.icon:hover { background: #f4f4f5; }
.log { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px; background: #fafafa; }
.msg { max-width: 85%; padding: 9px 13px; border-radius: 14px; white-space: pre-wrap; overflow-wrap: anywhere;
  background: #fff; border: 1px solid #e4e4e7; align-self: flex-start; }
.msg.user { align-self: flex-end; background: var(--c); color: var(--on); border-color: transparent; }
.msg.note { background: #fff4f4; border-color: #f3c9c9; }
.who { display: block; font-size: 12px; color: #63636b; }
.typing { color: #63636b; }
.composer { display: flex; gap: 8px; padding: 12px; border-top: 1px solid #e4e4e7; align-items: flex-end; }
textarea, input { width: 100%; border: 1px solid #d4d4d8; border-radius: 10px; padding: 9px 12px; background: #fff; }
::placeholder { color: #71717a; opacity: 1; }
textarea { resize: none; max-height: 120px; }
.send { flex: none; width: 42px; height: 42px; border-radius: 10px; background: var(--c); color: var(--on);
  display: grid; place-items: center; }
.primary { background: var(--c); color: var(--on); border-radius: 10px; padding: 10px 14px; font-weight: 600; }
button:disabled { opacity: .5; cursor: default; }
.link { display: block; width: 100%; padding: 0 12px 12px; font-size: 13px; color: #52525b; text-decoration: underline; }
form.lead { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
label { display: grid; gap: 4px; font-size: 13px; font-weight: 600; }
label input, label textarea { font-size: 15px; font-weight: 400; }
@media (max-width: 480px) {
  .root.opened { inset: 0; }
  .opened .panel { width: 100%; height: 100dvh; margin: 0; border: 0; border-radius: 0; }
  .opened .launcher { display: none; }
  textarea, input, label input, label textarea { font-size: 16px; }
}`;

const ICONS = {
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  again: '<path d="M12 5v14M5 12h14"/>',
};
const icon = (name: keyof typeof ICONS) =>
  `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Black or white, whichever is easier to read on the brand colour. */
function textOn(color: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(color.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#0a0a0a" : "#ffffff";
}

class HttpError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

async function start(script: HTMLScriptElement) {
  const base = new URL(script.src).origin;
  const key = script.dataset.key ?? "";
  const storageKey = `cfo-chatbot:${key}`;

  async function request<T>(path: string, json?: unknown): Promise<T> {
    const response = await fetch(`${base}/api/widget/${path}`, {
      method: json ? "POST" : "GET",
      headers: json ? { "content-type": "application/json" } : undefined,
      body: json ? JSON.stringify(json) : undefined,
    });
    if (!response.ok) throw new HttpError(response.status);
    return response.json() as Promise<T>;
  }

  // Storage can be blocked by the browser; the chat then lasts until a reload.
  const store = {
    get: () => {
      try { return localStorage.getItem(storageKey); } catch { return null; }
    },
    set: (id: string | null) => {
      try {
        if (id) localStorage.setItem(storageKey, id);
        else localStorage.removeItem(storageKey);
      } catch { /* not available */ }
    },
  };

  let context: Record<string, unknown> | null = null;
  let conversationId = store.get();
  let lastId = 0;
  let sending = false;
  let wantOpen = false;
  let ready = false;
  let chosenLang = script.dataset.lang;

  // Available straight away, so the page can call it before the settings load.
  window.CfoChatbot = {
    open: () => { wantOpen = true; if (ready) toggle(true); },
    close: () => { wantOpen = false; if (ready) toggle(false); },
    setContext: (value) => { context = value; },
    setLanguage: (value) => { chosenLang = value; if (ready) translate(); },
  };

  const config = await request<Config>(`config?key=${encodeURIComponent(key)}`);
  const lang = (): Lang => (chosenLang && chosenLang in TEXT ? (chosenLang as Lang) : config.lang);
  const t = () => TEXT[lang()];

  const host = el("div");
  const shadow = host.attachShadow({ mode: "open" });
  const title = el("strong", { textContent: config.name });
  const again = el("button", { type: "button", className: "icon", innerHTML: icon("again") });
  const closeButton = el("button", { type: "button", className: "icon", innerHTML: icon("close") });
  const log = el("div", { className: "log" });
  log.setAttribute("role", "log");
  const typing = el("div", { className: "msg typing" });
  const input = el("textarea", { rows: 1, maxLength: 4000 });
  const send = el("button", { className: "send", innerHTML: icon("send") });
  const composer = el("form", { className: "composer" }, input, send);
  const leadLink = el("button", { type: "button", className: "link", hidden: !config.leads });
  const chat = el("div", {}, log, composer, leadLink);
  chat.style.cssText = "display:flex;flex-direction:column;flex:1;min-height:0";

  const labels = { name: el("span"), contact: el("span"), request: el("span") };
  const nameInput = el("input", { maxLength: 200, autocomplete: "name" });
  const contactInput = el("input", { maxLength: 200, required: true });
  const requestInput = el("textarea", { rows: 4, maxLength: 2000, required: true });
  const leadError = el("div", { className: "msg note", hidden: true });
  leadError.setAttribute("role", "alert");
  const submit = el("button", { className: "primary" });
  const back = el("button", { type: "button", className: "link" });
  const leadForm = el("form", { className: "lead", hidden: true },
    el("label", {}, labels.name, nameInput),
    el("label", {}, labels.contact, contactInput),
    el("label", {}, labels.request, requestInput),
    leadError, submit, back);

  const panel = el("section", { className: "panel", hidden: true },
    el("header", {}, title, again, closeButton), chat, leadForm);
  panel.setAttribute("aria-label", config.name);
  const dot = el("span", { className: "dot", hidden: true });
  const launcherIcon = el("span", { innerHTML: icon("chat") });
  launcherIcon.style.display = "flex";
  const launcher = el("button", { type: "button", className: "launcher" }, launcherIcon, dot);
  const root = el("div", { className: script.dataset.position === "left" ? "root left" : "root" }, panel, launcher);
  root.style.setProperty("--c", config.color);
  root.style.setProperty("--on", textOn(config.color));
  shadow.append(el("style", { textContent: CSS }), root);

  const welcome = el("div", { className: "msg" });
  log.append(welcome);

  function translate() {
    const text = t();
    root.lang = lang();
    welcome.textContent = config.welcome || text.welcome;
    typing.textContent = text.typing;
    input.placeholder = text.placeholder;
    input.setAttribute("aria-label", text.placeholder);
    for (const [button, label] of [
      [send, text.send], [again, text.again], [closeButton, text.close],
      [launcher, panel.hidden ? text.open : text.close],
    ] as const) {
      button.title = label;
      button.setAttribute("aria-label", label);
    }
    leadLink.textContent = text.lead;
    labels.name.textContent = text.name;
    labels.contact.textContent = text.contact;
    labels.request.textContent = text.request;
    submit.textContent = text.submit;
    back.textContent = text.back;
  }

  const scrollDown = () => { log.scrollTop = log.scrollHeight; };

  function bubble(role: ChatMessage["role"] | "note", content: string) {
    const node = el("div", { className: `msg ${role}` });
    if (role === "operator") node.append(el("span", { className: "who", textContent: t().operator }));
    node.append(content);
    log.append(node);
    if (typing.isConnected) log.append(typing);
    scrollDown();
    return node;
  }

  function receive(messages: ChatMessage[]) {
    for (const message of messages) {
      if (message.id <= lastId) continue;
      lastId = message.id;
      bubble(message.role, message.content);
      if (panel.hidden && message.role !== "user") dot.hidden = false;
    }
  }

  /** Picks up earlier messages after a reload, and an operator's replies. */
  async function poll() {
    if (!conversationId || sending) return;
    const id = conversationId;
    try {
      const result = await request<{ messages: ChatMessage[] }>(
        `conversations/${id}?key=${encodeURIComponent(key)}&after=${lastId}`,
      );
      if (id === conversationId && !sending) receive(result.messages);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404 && id === conversationId) {
        conversationId = null;
        store.set(null);
      }
    }
  }

  async function submitMessage() {
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    send.disabled = true;
    again.disabled = true;
    input.value = "";
    input.style.height = "";
    const own = bubble("user", text);
    log.append(typing);
    scrollDown();
    try {
      const result = await request<{ conversationId: string; messages: ChatMessage[] }>("messages", {
        key,
        conversationId: conversationId ?? undefined,
        text,
        lang: lang(),
        page: location.origin + location.pathname,
        context: context ?? undefined,
      });
      conversationId = result.conversationId;
      store.set(conversationId);
      typing.remove();
      // The first message is the visitor's own, which is already on screen.
      lastId = Math.max(lastId, result.messages[0].id);
      receive(result.messages);
    } catch (error) {
      typing.remove();
      own.remove();
      input.value = text;
      bubble("note", error instanceof HttpError && error.status === 429 ? t().busy : t().failed);
    } finally {
      sending = false;
      send.disabled = false;
      again.disabled = false;
      if (!panel.hidden) input.focus();
    }
  }

  function toggle(open: boolean) {
    panel.hidden = !open;
    root.classList.toggle("opened", open);
    launcherIcon.innerHTML = icon(open ? "close" : "chat");
    translate();
    if (open) {
      dot.hidden = true;
      scrollDown();
      input.focus();
      void poll();
    }
  }

  function showLeadForm(show: boolean) {
    leadForm.hidden = !show;
    chat.style.display = show ? "none" : "flex";
    leadError.hidden = true;
    (show ? nameInput : input).focus();
  }

  launcher.addEventListener("click", () => toggle(Boolean(panel.hidden)));
  closeButton.addEventListener("click", () => { toggle(false); launcher.focus(); });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { toggle(false); launcher.focus(); }
  });
  again.addEventListener("click", () => {
    conversationId = null;
    lastId = 0;
    store.set(null);
    log.replaceChildren(welcome);
    showLeadForm(false);
  });
  composer.addEventListener("submit", (event) => { event.preventDefault(); void submitMessage(); });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void submitMessage();
    }
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + 2}px`;
  });
  leadLink.addEventListener("click", () => showLeadForm(true));
  back.addEventListener("click", () => showLeadForm(false));
  leadForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    leadError.hidden = true;
    try {
      await request("leads", {
        key,
        conversationId: conversationId ?? undefined,
        name: nameInput.value,
        contact: contactInput.value,
        request: requestInput.value,
      });
      leadForm.reset();
      showLeadForm(false);
      bubble("assistant", t().sent);
    } catch (error) {
      leadError.textContent = error instanceof HttpError && error.status === 429 ? t().busy : t().failed;
      leadError.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  document.body.append(host);
  ready = true;
  translate();
  if (wantOpen) toggle(true);
  void poll();
  setInterval(() => {
    if (!document.hidden) void poll();
  }, 5000);
}

const script = document.currentScript as HTMLScriptElement | null;
if (script?.dataset.key && !window.CfoChatbot) {
  start(script).catch((error) => console.error("CFO chatbot did not start:", error));
}

export {};
