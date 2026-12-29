'use strict';
const QUADS = [['s', 'نقاط القوة'], ['w', 'نقاط الضعف'], ['o', 'الفرص'], ['t', 'التهديدات']];
const PHASES = [['collect', 'جمع الأفكار'], ['vote', 'التصويت'], ['final', 'الاعتماد']];
const ERRORS = {
  NOT_ADMIN: 'هذا الإجراء لمدير الجلسة فقط', NO_SESSION: 'الجلسة غير موجودة', BAD_PHASE: 'انتقلت الجلسة إلى مرحلة أخرى',
  BAD_TEXT: 'اكتب نصًا مناسب الطول', TOO_MANY: 'بلغت الحد الأقصى المسموح', NO_CARD: 'تغيّرت البطاقة، أعد المحاولة',
  NO_VOTES_LEFT: 'استخدمت كل أصواتك في هذا المحور', MIXED_QUADS: 'اختر بطاقات من محور واحد',
};

/* ===== الجلسة الحالية ===== */
const q = new URLSearchParams(location.search);
const code = (q.get('s') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const mode = !code ? 'home' : q.has('admin') ? 'admin' : q.has('screen') ? 'screen' : 'phone';
const base = location.origin + location.pathname;
const joinURL = c => `${base}?s=${c}`;
let admins = store.get('admins', {}); // { code: {key,title,at} }
let S = null, busy = 0, mutations = 0, channel;


async function rpc(fn, args) {
  const { data, error } = await sb.rpc('swot_' + fn, args).abortSignal(AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined);
  if (error) throw error;
  return data;
}
const errText = e => ERRORS[e?.message] || 'تعذّر الاتصال، حاول مرة أخرى';
// ينفّذ تعديلًا ثم يبلّغ بقية الأجهزة ويحدّث العرض. يعيد true عند النجاح
async function act(fn, args) {
  busy++; mutations++;
  let ok = false;
  try {
    await rpc(fn, { p_code: code, ...args }); ok = true;
    channel?.send({ type: 'broadcast', event: 'changed', payload: {} }).catch(() => {});
  } catch (e) { toast(errText(e)); }
  busy--; mutations++;
  refresh();
  return ok;
}
const adminAct = (fn, args) => act(fn, { p_key: admins[code]?.key, ...args });

let loading = false, again = false, fails = 0;
async function refresh() {
  if (loading) { again = true; return; }
  loading = true;
  const seen = mutations;
  try {
    const st = await rpc('state', { p_code: code, p_client: client, p_key: mode === 'admin' ? admins[code]?.key : null });
    fails = 0; $('#offline').hidden = true;
    if (seen !== mutations || busy) again = true; // نتيجة أقدم من آخر تعديل: تُتجاهل
    else if (!st) { S = null; clearInterval(poll); message('الجلسة غير موجودة', 'تأكد من الرابط الذي وصلك من مدير الجلسة.'); }
    else if (JSON.stringify(st) !== JSON.stringify(S)) { S = st; render(); }
  } catch (e) {
    if (++fails >= 2 || !S) $('#offline').hidden = false;
  }
  loading = false;
  if (again) { again = false; setTimeout(refresh, 60); }
}
let poll, pingTimer;
function connect() {
  refresh();
  channel = sb.channel('swot:' + code, { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'changed' }, () => { clearTimeout(pingTimer); pingTimer = setTimeout(refresh, 120); })
    .subscribe(status => { if (status === 'SUBSCRIBED') refresh(); });
  // احتياط إن حجبت الشبكة الاتصال اللحظي
  poll = setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  addEventListener('online', refresh);
}

/* ===== الترتيب ===== */
const byVotes = (a, b) => b.votes - a.votes || (a.at < b.at ? -1 : 1);
const newest = (a, b) => a.at < b.at ? 1 : -1;
const inQuad = k => S.cards.filter(c => c.quad === k);
const sorted = k => inQuad(k).sort(S.phase === 'collect' ? newest : byVotes);

// يحدّث القائمة دون إعادة بنائها، ويحرّك البطاقات عند تغيّر ترتيبها
function sync(list, cards, build, emptyText) {
  const old = new Map([...list.children].filter(e => e.dataset.id).map(e => [e.dataset.id, e]));
  const pos = new Map([...old].map(([id, e]) => [id, e.getBoundingClientRect()]));
  const first = !list.dataset.ready; list.dataset.ready = 1;
  $('.empty', list)?.remove();
  const keep = new Set(cards.map(c => c.id));
  for (const [id, e] of old) if (!keep.has(id)) e.remove();
  cards.forEach((c, i) => {
    let el = old.get(c.id);
    const sig = JSON.stringify([c, S.phase, sel.has(c.id), S.cards.some(x => x.approved)]);
    if (!el || el.sig !== sig) {
      const n = build(c); n.dataset.id = c.id; n.sig = sig;
      if (!el && !first) n.classList.add('new');
      const focused = el && el.contains(document.activeElement) ? [...el.querySelectorAll('button')].indexOf(document.activeElement) : -2;
      if (el) el.replaceWith(n);
      el = n;
      if (focused > -2) (focused < 0 ? n : n.querySelectorAll('button')[focused])?.focus();
    }
    if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null);
  });
  if (!cards.length) list.append(h('li', { class: 'empty' }, emptyText));
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  for (const el of list.children) {
    const a = pos.get(el.dataset.id); if (!a) continue;
    const b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
    if (dx || dy) el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 350, easing: 'ease-out' });
  }
}

/* ===== البداية ===== */
function hub() {
  const plans = store.get('planAdmins', {});
  const past = [...Object.entries(admins).map(([c, a]) => [a, 'تحليل SWOT', `${base}?s=${c}&admin`]),
    ...Object.entries(plans).map(([c, a]) => [a, 'بناء الخطة', `/swot/plan?s=${c}&admin`])].sort((a, b) => b[0].at - a[0].at).slice(0, 8);
  const choice = (href, title, text, art) => h('a', { class: 'choice', href }, h('span', { class: 'art ' + art, 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), h('h2', {}, title), h('p', {}, text));
  document.title = 'مساعدك في التخطيط | جمعية رواسم';
  app.replaceChildren(h('div', { class: 'home hub' },
    h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }),
    h('h1', {}, 'مساعدك في التخطيط'),
    h('div', { class: 'choices' },
      choice(`${base}?new`, 'تحليل SWOT', 'تحليل الواقع وتحديد الأولويات.', 'a1'),
      choice('/swot/plan', 'بناء الخطة', 'صياغة الأهداف وتوزيع البرامج والمشاريع.', 'a2')),
    past.length ? h('nav', { class: 'past' }, h('h2', {}, 'جلساتك السابقة'), past.map(([a, kind, href]) =>
      h('a', { href }, h('span', {}, a.title || kind), h('span', {}, `${kind}، ${dateTxt(a.at)}`)))) : null));
}
function home() {
  const input = h('input', { type: 'text', id: 'title', maxlength: 120, required: true, placeholder: 'مثال: تحليل سوات لخطة 2027', autocomplete: 'off' });
  const go = h('button', { class: 'btn main' }, 'إنشاء الجلسة');
  app.replaceChildren(h('div', { class: 'home' },
    h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }),
    h('h1', {}, 'جلسة تحليل SWOT'),
    h('form', { onsubmit: async e => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      go.disabled = true;
      try {
        const r = await rpc('create', { p_title: input.value });
        admins[r.code] = { key: r.key, title: input.value.trim(), at: Date.now() };
        store.set('admins', admins);
        location.href = `${base}?s=${r.code}&admin&new#${r.key}`;
      } catch (err) { toast(errText(err)); go.disabled = false; }
    } }, h('label', { for: 'title' }, 'عنوان الجلسة'), input, go),
    h('a', { class: 'back', href: base }, 'العودة إلى الصفحة الرئيسية')));
  input.focus();
}

/* ===== العرض العام للحالة ===== */
const sel = new Set(); // البطاقات المحددة للدمج
function render() { ({ admin: renderAdmin, screen: renderScreen, phone: renderPhone })[mode](); }
function matrix() {
  return h('div', { class: 'matrix' }, QUADS.map(([k, name]) =>
    h('section', { class: 'quad', 'data-q': k }, h('header', {}, h('h2', {}, name), h('span', { class: 'num' })), h('ul'))));
}
const partsTxt = c => c.parts.length ? h('small', {}, c.parts.length === 2 ? 'دُمجت من بطاقتين' : `دُمجت من ${cardsTxt(c.parts.length)}`) : null;
const votePill = c => S.phase === 'collect' ? null : h('span', { class: 'votes', title: votesTxt(c.votes) }, String(c.votes));

/* ===== المدير ===== */
function renderAdmin() {
  if (!S.is_admin) { app.replaceChildren(); return message('هذه الصفحة لمدير الجلسة', 'افتحها من رابط المدير الخاص بك، أو شارك من رابط الفريق.'); }
  document.title = S.title;
  if (!$('.admin')) {
    app.replaceChildren(h('div', { class: 'board admin' },
      h('div', { class: 'bar' },
        h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }),
        h('div', { class: 'ttl' }, h('h1', {}, S.title), h('p', { id: 'sum' })),
        h('div', { class: 'steps', role: 'group', 'aria-label': 'مرحلة الجلسة' }, PHASES.map(([k, n]) =>
          h('button', { 'data-p': k, onclick: () => { if (S.phase !== k) { sel.clear(); adminAct('settings', { p_phase: k, p_votes_per: null }); } } }, n))),
        h('div', { class: 'acts' },
          h('button', { class: 'btn', id: 'share', onclick: shareDialog }, 'مشاركة الرابط'),
          h('a', { class: 'btn', href: `${base}?s=${code}&screen`, target: '_blank', style: 'color:inherit;text-decoration:none' }, 'شاشة العرض'),
          h('button', { class: 'btn main', id: 'pdf', onclick: exportPDF }, 'تصدير PDF'))),
      h('div', { class: 'hint', style: 'display:flex;gap:8px 24px;align-items:center;flex-wrap:wrap' },
        h('span', { id: 'hint' }),
        h('div', { class: 'per', id: 'per' }, 'أصوات كل شخص في المحور:',
          h('button', { 'aria-label': 'إنقاص', onclick: () => per(-1) }, '−'), h('b', { class: 'num' }), h('button', { 'aria-label': 'زيادة', onclick: () => per(1) }, '+'))),
      matrix(),
      h('div', { class: 'mergebar', hidden: true }, h('span'),
        h('button', { class: 'btn go', onclick: mergeDialog }, 'دمج'),
        h('button', { class: 'btn txtb', onclick: () => { sel.clear(); render(); } }, 'إلغاء'))));
  }
  for (const id of sel) if (!S.cards.some(c => c.id === id)) sel.delete(id);
  $('#sum').textContent = S.cards.length ? cardsTxt(S.cards.length) + (S.phase === 'collect' ? '' : `، عدد المصوّتين ${S.voters}`) : 'بانتظار أول مشاركة';
  $('#hint').textContent = {
    collect: 'اضغط على البطاقات المتشابهة لتحديدها ثم ادمجها.',
    vote: 'التصويت مفتوح للفريق، والبطاقات تترتب تلقائيًا بحسب الأصوات.',
    final: 'اضغط على البطاقة لاعتمادها ضمن النقاط النهائية.',
  }[S.phase];
  $('#per').hidden = S.phase === 'final'; $('#per b').textContent = S.votes_per;
  $('#pdf').hidden = S.phase !== 'final';
  document.querySelectorAll('.steps button').forEach(b => b.setAttribute('aria-pressed', b.dataset.p === S.phase));
  for (const [k] of QUADS) {
    const box = $(`.quad[data-q=${k}]`), n = inQuad(k), ok = n.filter(c => c.approved).length;
    $('header span', box).textContent = S.phase === 'final' && n.length ? `اعتُمد ${ok} من ${n.length}` : n.length;
    sync($('ul', box), sorted(k), adminCard, 'لا توجد بطاقات بعد');
  }
  const bar = $('.mergebar'); bar.hidden = !sel.size || S.phase === 'final';
  $('span', bar).textContent = sel.size < 2 ? 'حدد بطاقة أخرى لدمجهما' : `حُدد: ${cardsTxt(sel.size)}`;
  $('.go', bar).disabled = sel.size < 2;
}
function per(d) {
  const n = Math.min(10, Math.max(1, S.votes_per + d));
  if (n !== S.votes_per) { S.votes_per = n; $('#per b').textContent = n; adminAct('settings', { p_phase: null, p_votes_per: n }); }
}
function adminCard(c) {
  const final = S.phase === 'final', on = final ? c.approved : sel.has(c.id);
  const toggle = () => {
    if (final) { c.approved = !c.approved; const v = c.approved; S = { ...S }; render(); return adminAct('approve', { p_card: c.id, p_on: v }); }
    if (sel.has(c.id)) sel.delete(c.id);
    else {
      const other = S.cards.find(x => sel.has(x.id));
      if (other && other.quad !== c.quad) sel.clear(); // الدمج داخل المحور الواحد
      sel.add(c.id);
    }
    render();
  };
  const tool = (name, label, fn) => h('button', { class: 'ico', title: label, 'aria-label': label, onclick: e => { e.stopPropagation(); fn(); } }, icon(name));
  return h('li', { class: 'card' + (on ? (final ? ' ok' : ' sel') : ''), onclick: toggle },
    h('button', { class: 'tick', 'aria-pressed': String(on), 'aria-label': (final ? 'اعتماد: ' : 'تحديد: ') + c.body, onclick: e => { e.stopPropagation(); toggle(); } }, icon('check')),
    h('div', { class: 'txt' }, c.body, partsTxt(c)), votePill(c),
    h('div', { class: 'tools' },
      c.parts.length ? tool('split', 'فك الدمج', () => unmergeDialog(c)) : null,
      tool('edit', 'تعديل', () => editDialog(c)), tool('trash', 'حذف', () => deleteDialog(c))));
}

/* ===== النوافذ ===== */
const deleteDialog = c => ask('حذف البطاقة؟', c.body, 'حذف', () => adminAct('delete', { p_card: c.id }));
const unmergeDialog = c => ask('فك الدمج؟', `تعود البطاقات الأصلية (${c.parts.length}) كما كانت${c.votes ? '، وتُحذف الأصوات التي أُعطيت للبطاقة بعد دمجها' : ''}.`, 'فك الدمج', () => adminAct('unmerge', { p_card: c.id }));
function field(value) {
  return h('textarea', { rows: 3, maxlength: 300, 'aria-label': 'نص البطاقة' }, value);
}
function editDialog(c) {
  let quad = c.quad;
  const ta = field(c.body), pills = h('div', { class: 'pills' }, QUADS.map(([k, n]) =>
    h('button', { type: 'button', 'data-q': k, 'aria-pressed': String(k === quad), onclick: e => { quad = k; pills.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === e.target)); } }, n)));
  const save = h('button', { class: 'btn main', onclick: async () => {
    save.disabled = true;
    if (await adminAct('edit', { p_card: c.id, p_quad: quad, p_body: ta.value })) d.close(); else save.disabled = false;
  } }, 'حفظ');
  const d = dialog(h('h2', {}, 'تعديل البطاقة'), ta, h('p', { class: 'muted' }, 'المحور'), pills, h('div', { class: 'row' }, save, closeBtn()));
  ta.focus();
}
function mergeDialog() {
  const cards = S.cards.filter(c => sel.has(c.id)).sort(byVotes); if (cards.length < 2) return;
  const ta = field(cards[0].body);
  const save = h('button', { class: 'btn main', onclick: async () => {
    save.disabled = true;
    if (await adminAct('merge', { p_cards: cards.map(c => c.id), p_body: ta.value })) { sel.clear(); d.close(); render(); toast('دُمجت البطاقات'); }
    else save.disabled = false;
  } }, 'دمج في بطاقة واحدة');
  const d = dialog(h('h2', {}, 'دمج البطاقات المحددة'), h('p', { class: 'muted' }, 'اختر الصياغة الأنسب أو اكتب صياغة جديدة:'),
    h('div', { class: 'src' }, cards.map(c => h('button', { type: 'button', onclick: () => { ta.value = c.body; ta.focus(); } }, c.body))), ta,
    h('div', { class: 'row' }, save, closeBtn()));
}
function shareDialog() {
  const url = joinURL(code), adminURL = `${base}?s=${code}&admin#${admins[code].key}`;
  dialog(h('h2', {}, 'مشاركة الجلسة مع الفريق'), qr(url), h('p', { class: 'lnk' }, url),
    h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: () => copy(url, 'نُسخ رابط الفريق') }, 'نسخ رابط الفريق'), closeBtn('إغلاق')),
    h('p', { class: 'muted' }, 'لإدارة الجلسة من جهاز آخر استخدم رابط المدير، ولا ترسله للفريق. ',
      h('button', { style: 'text-decoration:underline;padding:8px 0;font-weight:500', onclick: () => copy(adminURL, 'نُسخ رابط المدير') }, 'نسخ رابط المدير')));
}

/* ===== PDF ===== */
function exportPDF() {
  const ok = S.cards.filter(c => c.approved);
  if (!ok.length) return toast('اعتمد نقطة واحدة على الأقل أولًا');
  $('#print').replaceChildren(
    h('div', { class: 'head' }, h('img', { src: '/brand/logo.png', alt: '' }), h('div', {}, h('h1', {}, S.title), h('p', {}, `النقاط المعتمدة في تحليل سوات، ${dateTxt(Date.now())}`))),
    h('div', { class: 'grid' }, QUADS.map(([k, name]) => {
      const list = ok.filter(c => c.quad === k).sort(byVotes);
      return h('div', { class: 'quad', 'data-q': k }, h('header', {}, h('h2', {}, name)),
        h('ol', {}, list.length ? list.map((c, i) => h('li', {}, h('b', {}, String(i + 1)), h('span', {}, c.body), h('small', {}, votesTxt(c.votes)))) : h('li', { class: 'empty' }, 'لا توجد نقاط معتمدة')));
    })));
  const img = $('#print img');
  (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(() => window.print());
}

/* ===== الشاشة العامة ===== */
function renderScreen() {
  document.title = S.title;
  if (!$('.screen')) {
    app.replaceChildren(h('div', { class: 'board screen' },
      h('div', { class: 'bar' }, h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }),
        h('div', { class: 'ttl' }, h('h1', {}, S.title), h('p', { id: 'sum' })),
        h('div', { class: 'join' }, h('p', {}, 'وجّه كاميرا جوالك', h('br'), 'للمشاركة'), qr(joinURL(code)))),
      matrix()));
    addEventListener('resize', fit);
    document.fonts?.ready.then(fit);
  }
  $('#sum').textContent = { collect: 'شاركنا أفكارك الآن', vote: `التصويت مفتوح، عدد المصوّتين: ${S.voters}`, final: 'النقاط المعتمدة' }[S.phase];
  $('.join').hidden = S.phase === 'final';
  const any = S.phase === 'final' && S.cards.some(c => c.approved);
  for (const [k] of QUADS) {
    const box = $(`.quad[data-q=${k}]`);
    $('header span', box).textContent = inQuad(k).length || '';
    sync($('ul', box), sorted(k), c => h('li', { class: 'card' + (any ? (c.approved ? ' ok' : ' dim') : '') }, h('div', { class: 'txt' }, c.body), votePill(c)), 'بانتظار المشاركات');
  }
  fit();
}
// يصغّر خط البطاقات تدريجيًا حتى تظهر كلها دون تمرير
function fit() {
  const m = $('.screen .matrix'); if (!m) return;
  // offsetTop لا يتأثر بحركة البطاقات، بخلاف scrollHeight
  const fits = l => { const k = [...l.children]; return !k.length || Math.max(...k.slice(-6).map(e => e.offsetTop + e.offsetHeight)) - k[0].offsetTop + 24 <= l.clientHeight; };
  const lists = [...m.querySelectorAll('ul')];
  for (let f = innerWidth >= 1600 ? 1.35 : 1.1; ; f -= .08) {
    m.style.setProperty('--fit', f);
    if (f <= .6 || lists.every(fits)) break;
  }
}

/* ===== جوال المشارك ===== */
let tab = 's', drafts = {};
function renderPhone() {
  document.title = S.title;
  const root = $('.phone');
  if (!root || root.dataset.phase !== S.phase) {
    const parts = [h('div', { class: 'top' }, h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }), h('div', {}, h('h1', {}, S.title), h('p', { id: 'sub' })))];
    if (S.phase !== 'final') parts.push(h('nav', { class: 'tabs', 'aria-label': 'المحاور' }, QUADS.map(([k, n]) =>
      h('button', { 'data-q': k, onclick: () => { saveDraft(); tab = k; $('.list')?.replaceChildren(); if ($('.list')) delete $('.list').dataset.ready; renderPhone(); } }, n, h('small', { class: 'num' })))));
    if (S.phase === 'collect') parts.push(composer());
    if (S.phase === 'vote') parts.push(h('p', { class: 'left', role: 'status' }));
    parts.push(S.phase === 'final' ? h('div', { id: 'final', style: 'display:grid;gap:20px' }) : h('ul', { class: 'list' }));
    app.replaceChildren(h('div', { class: 'phone', 'data-phase': S.phase }, parts));
  }
  $('#sub').textContent = { collect: 'اختر المحور واكتب فكرتك، والمشاركة دون أسماء', vote: 'اختر أهم الأفكار في كل محور', final: 'النقاط النهائية' }[S.phase];
  if (S.phase === 'final') return phoneFinal();
  const used = k => inQuad(k).filter(c => c.voted).length;
  document.querySelectorAll('.tabs button').forEach(b => {
    b.setAttribute('aria-pressed', b.dataset.q === tab);
    const k = b.dataset.q; $('small', b).textContent = S.phase === 'vote' ? `${used(k)}/${S.votes_per}` : inQuad(k).length || '';
  });
  const list = $('.list'); list.dataset.q = tab;
  if (S.phase === 'collect') {
    const box = $('.compose');
    if (box.dataset.q !== tab) { box.dataset.q = tab; $('textarea', box).value = drafts[tab] || ''; $('label', box).textContent = 'فكرة في ' + QUADS.find(x => x[0] === tab)[1]; }
    sync(list, sorted(tab), c => h('li', { class: 'card' + (c.mine ? ' mine' : '') }, h('div', { class: 'txt' }, c.body, c.mine ? h('small', {}, 'فكرتك') : null),
      c.mine ? h('button', { class: 'ico', 'aria-label': 'حذف فكرتي', onclick: () => act('remove_mine', { p_client: client, p_card: c.id }) }, icon('trash')) : null), 'كن أول من يضيف فكرة هنا');
  } else {
    const left = S.votes_per - used(tab), el = $('.left'); el.dataset.q = tab;
    el.textContent = left > 0 ? `متبقٍ لك في هذا المحور: ${votesTxt(left)}` : 'اكتملت أصواتك في هذا المحور. اضغط على اختيارك لإلغائه.';
    // ترتيب ثابت أثناء التصويت كي لا تتحرك البطاقات تحت الإصبع
    sync(list, inQuad(tab), c => h('li', {}, h('button', { class: 'card pick' + (c.voted ? ' sel' : ''), 'aria-pressed': String(c.voted), onclick: () => vote(c.id) },
      h('span', { class: 'tick' }, icon('check')), h('span', { class: 'txt' }, c.body))), 'لا توجد أفكار في هذا المحور');
  }
}
function vote(id) {
  const c = S.cards.find(x => x.id === id), on = !c.voted;
  if (on && inQuad(c.quad).filter(x => x.voted).length >= S.votes_per) return toast(ERRORS.NO_VOTES_LEFT);
  S = { ...S, cards: S.cards.map(x => x.id === id ? { ...x, voted: on } : x) }; // استجابة فورية
  renderPhone();
  act('vote', { p_client: client, p_card: id, p_on: on });
}
function saveDraft() { const t = $('.compose textarea'); if (t) drafts[tab] = t.value; }
function composer() {
  const ta = h('textarea', { id: 'idea', rows: 2, maxlength: 200, enterkeyhint: 'send', placeholder: 'اكتب فكرة واحدة بجملة قصيرة' });
  const btn = h('button', { class: 'btn' }, 'إضافة');
  const form = h('form', { class: 'compose', onsubmit: async e => {
    e.preventDefault();
    const text = ta.value.trim(); if (!text || btn.disabled) return ta.focus();
    const at = tab; btn.disabled = true;
    const ok = await act('add', { p_client: client, p_quad: at, p_body: text });
    btn.disabled = false;
    if (ok) { drafts[at] = ''; if (tab === at) ta.value = ''; toast('أُضيفت فكرتك'); }
    ta.focus();
  } }, h('label', { for: 'idea' }), ta, btn);
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  return form;
}
function phoneFinal() {
  const ok = S.cards.filter(c => c.approved);
  $('#final').replaceChildren(...(ok.length ? QUADS.map(([k, n]) => {
    const l = ok.filter(c => c.quad === k).sort(byVotes);
    return l.length ? h('section', { class: 'group', 'data-q': k }, h('h2', {}, n), h('ul', { class: 'list' }, l.map(c => h('li', { class: 'card' }, h('div', { class: 'txt' }, c.body), votePill(c))))) : '';
  }) : [h('p', { class: 'note' }, 'انتهى التصويت، شكرًا لمشاركتك. ستظهر النقاط المعتمدة هنا.')]));
}

/* ===== التشغيل ===== */
if (!sb) message('الأداة غير مربوطة بقاعدة البيانات', 'أضف رابط Supabase والمفتاح العام في ملف config.js.');
else if (mode === 'home') q.has('new') ? home() : hub();
else {
  if (mode === 'admin') {
    const key = location.hash.slice(1);
    if (/^[0-9a-f]{64}$/.test(key)) { admins[code] = { title: '', at: Date.now(), ...admins[code], key }; store.set('admins', admins); }
    // يُزال مفتاح المدير من شريط العنوان كي لا يظهر عند عرض الشاشة
    history.replaceState(null, '', `${base}?s=${code}&admin`);
    if (q.has('new')) { const w = setInterval(() => { if (S) { clearInterval(w); if (S.is_admin) shareDialog(); } }, 80); }
  }
  connect();
}
