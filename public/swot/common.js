'use strict';
// أدوات مشتركة بين تحليل SWOT وبناء الخطة
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');

/* ===== أدوات مساعدة ===== */
// النصوص القادمة من المشاركين تُعرض نصًا دائمًا ولا تُفسَّر HTML
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}
const ICONS = { check: 'M5 12l5 5 9-10', edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', split: 'M12 20v-7M12 13L6 6M12 13l6-7M6 10V6h4M18 10V6h-4', move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3', plus: 'M12 5v14M5 12h14', full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', close: 'M6 6l12 12M18 6L6 18', next: 'M15 5l-7 7 7 7', prev: 'M9 5l7 7-7 7' };
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[name]); s.append(p);
  return s;
}
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('swot.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('swot.' + k, JSON.stringify(v)); } catch { /* وضع التصفح الخاص */ } },
};
let toastTimer;
function toast(msg) {
  const t = $('#toast'), open = [...document.querySelectorAll('dialog[open]')].pop();
  (open || document.body).append(t); // فوق النافذة المفتوحة إن وُجدت
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2400);
}
function plural(n, one, two, few, many) {
  if (n === 1) return one; if (n === 2) return two;
  const r = n % 100; return n + ' ' + (r >= 3 && r <= 10 ? few : many);
}
const votesTxt = n => n === 0 ? 'بلا أصوات' : plural(n, 'صوت واحد', 'صوتان', 'أصوات', 'صوتًا');
const cardsTxt = n => plural(n, 'بطاقة واحدة', 'بطاقتان', 'بطاقات', 'بطاقة');
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}
const dateTxt = d => new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
function dialog(...kids) {
  const d = h('dialog', { onclick: e => { if (e.target === d) d.close(); }, onclose: () => { document.body.append($('#toast')); d.remove(); } }, h('div', {}, kids));
  document.body.append(d); d.showModal();
  return d;
}
const closeBtn = (t = 'إلغاء') => h('button', { type: 'button', class: 'btn', onclick: e => e.target.closest('dialog').close() }, t);
function ask(title, text, label, fn) {
  const d = dialog(h('h2', {}, title), h('p', {}, text), h('div', { class: 'row' },
    h('button', { class: 'btn danger', onclick: async e => { e.target.disabled = true; if (await fn()) d.close(); else e.target.disabled = false; } }, label), closeBtn()));
}
function qr(text) {
  const g = qrcode(0, 'M'); g.addData(text); g.make();
  const n = g.getModuleCount(), NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  let d = ''; for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (g.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
  s.setAttribute('viewBox', `0 0 ${n + 4} ${n + 4}`); s.setAttribute('class', 'qr'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'رمز الدخول للجلسة');
  s.setAttribute('shape-rendering', 'crispEdges'); p.setAttribute('d', d); p.setAttribute('fill', '#0e4156'); s.append(p);
  return s;
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('تعذّر النسخ، انسخ الرابط يدويًا'); }
}
function message(title, text) {
  app.replaceChildren(h('div', { class: 'home' }, h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }), h('h1', {}, title), h('p', { class: 'note' }, text)));
}
let client = store.get('client'); if (!client) store.set('client', client = uuid());
const cfg = window.SWOT_CONFIG || {};
const sb = cfg.url && cfg.key ? supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
