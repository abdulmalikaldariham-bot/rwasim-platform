'use strict';
// بناء الخطة: الهدف العام ← البرنامج ← المشروع
const STAGES = ['البرامج', 'الأهداف', 'التوزيع', 'المشاريع', 'المراجعة'];
const HINTS = {
  1: 'يضيف كل مدير برامج إدارته ومشاريعها من جواله.',
  2: 'يقترح الفريق الأهداف العامة، ثم تصوّتون ويعتمد مدير الجلسة النهائي منها.',
  3: 'اسحب كل برنامج إلى الهدف المناسب.',
  4: 'أضف المشاريع تحت كل برنامج، واسحب المشروع لنقله إلى برنامج آخر.',
  5: 'راجعوا الخطة كاملة، ثم اعتمد التصور النهائي وصدّره.',
};
const OPENING = { 1: true, 2: true, 3: false, 4: true, 5: false }; // هل تُفتح مشاركة الفريق عند دخول المرحلة
const COLORS = ['#23785c', '#b4610a', '#1f6586', '#a83a5b', '#6b4c93', '#6f6a12', '#ad3b33', '#2f7f8c', '#8a5a3c', '#4a5a8c'];
const DEFAULT_DEPTS = ['الإدارة التنفيذية', 'إدارة المشاريع', 'إدارة الخدمات المساندة', 'إدارة الاتصال المؤسسي', 'إدارة تمكين'];
const KIND = { goal: 'الهدف', program: 'البرنامج', project: 'المشروع' };
const ERRORS = {
  NOT_ADMIN: 'هذا الإجراء لمدير الجلسة فقط', NO_SESSION: 'الجلسة غير موجودة', LOCKED: 'الخطة معتمدة. ألغِ الاعتماد لتتمكن من التعديل',
  CLOSED: 'المشاركة مغلقة الآن', NOT_JOINED: 'سجّل اسمك أولًا', NOT_YOURS: 'يمكنك تعديل ما يخص إدارتك فقط', BAD_TEXT: 'اكتب نصًا مناسب الطول',
  TOO_MANY: 'بلغت الحد الأقصى المسموح', NO_ITEM: 'تغيّر العنصر، أعد المحاولة', NO_DEPT: 'اختر الإدارة', DEPT_USED: 'لهذه الإدارة برامج. انقلها أو احذفها أولًا',
  NO_VOTES_LEFT: 'استخدمت كل أصواتك',
};
const programsTxt = n => plural(n, 'برنامج واحد', 'برنامجان', 'برامج', 'برنامجًا');
const projectsTxt = n => plural(n, 'مشروع واحد', 'مشروعان', 'مشاريع', 'مشروعًا');

/* ===== الجلسة والمزامنة ===== */
const q = new URLSearchParams(location.search);
const code = (q.get('s') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const mode = !code ? 'home' : q.has('admin') ? 'admin' : q.has('screen') ? 'screen' : 'phone';
const base = location.origin + location.pathname;
let admins = store.get('planAdmins', {});
let S = null, busy = 0, mutations = 0, channel;

async function rpc(fn, args) {
  const { data, error } = await sb.rpc('planner_' + fn, args).abortSignal(AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined);
  if (error) throw error;
  return data;
}
const errText = e => ERRORS[e?.message] || 'تعذّر الاتصال، حاول مرة أخرى';
async function act(fn, args) {
  busy++; mutations++;
  let ok = false;
  try {
    await rpc(fn, { p_code: code, ...args }); ok = true;
    channel?.send({ type: 'broadcast', event: 'changed', payload: {} }).catch(() => {});
  } catch (e) { toast(errText(e)); S = S && { ...S, stale: 1 }; }
  busy--; mutations++;
  refresh();
  return ok;
}
const adminAct = (fn, args) => act(fn, { p_key: admins[code]?.key, ...args });
// إضافة وتعديل وحذف: للمدير بمفتاحه، وللمشارك بهويته
const itemAct = (fn, args) => act(fn, { p_client: client, p_key: mode === 'admin' ? admins[code]?.key : null, ...args });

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
  } catch {
    if (++fails >= 2 || !S) $('#offline').hidden = false;
  }
  loading = false;
  if (again) { again = false; setTimeout(refresh, 60); }
}
let poll, pingTimer;
function connect() {
  refresh();
  channel = sb.channel('plan:' + code, { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'changed' }, () => { clearTimeout(pingTimer); pingTimer = setTimeout(refresh, 120); })
    .subscribe(status => { if (status === 'SUBSCRIBED') refresh(); });
  poll = setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  addEventListener('online', refresh);
}

/* ===== قراءة الحالة ===== */
let X = null; // فهرس العناصر
const asc = (a, b) => a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : 0;
function index() {
  const by = new Map(S.items.map(i => [i.id, i])), of = k => S.items.filter(i => i.kind === k);
  const goals = of('goal').filter(g => g.approved).sort(asc);
  X = { by, goals, proposals: of('goal'), programs: of('program').sort(asc), projects: of('project').sort(asc), num: new Map(goals.map((g, i) => [g.id, i + 1])) };
  X.free = X.programs.filter(p => !goalOf(p));
}
const goalOf = p => { const g = p.parent && X.by.get(p.parent); return g && g.approved ? g : null; };
const programsOf = g => X.programs.filter(p => goalOf(p) === g);
const projectsOf = p => X.projects.filter(j => j.parent === p.id);
const deptIds = p => [...new Set([p.dept, ...p.parts.map(x => x.dept)].filter(Boolean))];
const programsOfDept = d => X.programs.filter(p => deptIds(p).includes(d.id));
const deptOf = id => S.depts.find(d => d.id === id);
const colorOf = d => COLORS[(d?.color ?? 0) % COLORS.length];
const colorVar = d => `--d:${colorOf(d)}`;
const tags = p => h('span', { class: 'tags' }, deptIds(p).map(id => { const d = deptOf(id); return h('span', { class: 'tag', style: colorVar(d) }, d.name); }));
const byVotes = (a, b) => b.votes - a.votes || (a.at < b.at ? -1 : 1);
function topSuggestion(p) {
  const [id, n] = Object.entries(p.sug).filter(([id]) => X.num.has(id)).sort((a, b) => b[1] - a[1] || X.num.get(a[0]) - X.num.get(b[0]))[0] || [];
  return id ? { goal: X.by.get(id), n } : null;
}

/* ===== التحديث دون وميض ===== */
// لا يُعاد الرسم أثناء الضغط أو السحب، كي لا تضيع النقرة أو البطاقة من تحت الإصبع
let holding = false, dirty = false;
function render() {
  if (holding) { dirty = true; return; }
  index();
  ({ admin: renderAdmin, screen: renderScreen, phone: renderPhone })[mode]();
}
const release = () => setTimeout(() => { if (drag?.on) return; holding = false; if (dirty) { dirty = false; render(); } }, 0);
addEventListener('pointerdown', () => { holding = true; }, true);
addEventListener('pointerup', release, true); addEventListener('pointercancel', release, true);

const calm = matchMedia('(prefers-reduced-motion:reduce)');
function flip(root, mutate) {
  const all = () => root.querySelectorAll('[data-id]');
  const old = new Map([...all()].map(e => [e.dataset.id, e.getBoundingClientRect()])), first = !old.size;
  const focus = root.contains(document.activeElement) ? document.activeElement.dataset.f : null;
  mutate();
  if (focus) root.querySelector(`[data-f="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  if (calm.matches || first) return;
  const els = [...all()], now = els.map(e => e.getBoundingClientRect());
  els.forEach((e, i) => {
    const a = old.get(e.dataset.id), b = now[i];
    if (!a) return e.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'ease-out' });
    const up = e.parentElement.closest('[data-id]'), j = up ? els.indexOf(up) : -1, pa = up && old.get(up.dataset.id);
    // حركة العنصر الداخلي نسبة إلى بطاقته
    const dx = a.left - b.left - (pa ? pa.left - now[j].left : 0), dy = a.top - b.top - (pa ? pa.top - now[j].top : 0);
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) e.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 350, easing: 'ease-out' });
  });
}
// يبني محتوى الجزء فقط عند تغيّر ما يعتمد عليه
function slot(el, key, build, after) {
  key = JSON.stringify(key); if (el.key === key) return; el.key = key;
  flip(el, () => { el.replaceChildren(...[build()].flat(3).filter(k => k != null && k !== false)); after?.(); });
}

/* ===== البداية ===== */
function home() {
  const input = h('input', { type: 'text', id: 'title', maxlength: 120, required: true, placeholder: 'مثال: خطة رواسم 2027', autocomplete: 'off' });
  const depts = h('textarea', { id: 'depts', rows: 6 }, DEFAULT_DEPTS.join('\n'));
  const go = h('button', { class: 'btn main' }, 'إنشاء الجلسة');
  app.replaceChildren(h('div', { class: 'home' },
    h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }), h('h1', {}, 'جلسة بناء الخطة'),
    h('form', { onsubmit: async e => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      go.disabled = true;
      try {
        const r = await rpc('create', { p_title: input.value, p_depts: depts.value.split('\n').map(x => x.trim()).filter(Boolean) });
        admins[r.code] = { key: r.key, title: input.value.trim(), at: Date.now() };
        store.set('planAdmins', admins);
        location.href = `${base}?s=${r.code}&admin&new#${r.key}`;
      } catch (err) { toast(errText(err)); go.disabled = false; }
    } }, h('label', { for: 'title' }, 'عنوان الجلسة'), input,
      h('label', { for: 'depts' }, 'الإدارات المشاركة، كل إدارة في سطر'), depts, go),
    h('a', { class: 'back', href: '/swot' }, 'العودة إلى الصفحة الرئيسية')));
  input.focus();
}

/* ===== النوافذ ===== */
function itemDialog({ title, body = '', note = null, dept = null, pick = null, extra = null, label = 'حفظ', save }) {
  const ta = h('textarea', { rows: 2, maxlength: 200, 'aria-label': 'النص', id: 'dbody' }, body);
  const nt = note == null ? null : h('textarea', { rows: 2, maxlength: 400, id: 'dnote' }, note);
  let chosen = dept;
  const pills = pick && h('div', { class: 'pills' }, pick.map(d => h('button', { type: 'button', style: colorVar(d), class: 'dept', 'aria-pressed': String(d.id === chosen),
    onclick: e => { chosen = d.id; pills.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === e.target)); } }, d.name)));
  const ok = h('button', { class: 'btn main' }, label);
  const d = dialog(h('form', { onsubmit: async e => {
    e.preventDefault(); if (!ta.value.trim() || ok.disabled) return ta.focus();
    ok.disabled = true;
    if (await save({ body: ta.value, note: nt ? nt.value : '', dept: chosen })) d.close(); else ok.disabled = false;
  } }, h('h2', {}, title), extra?.(ta), ta, nt && h('label', { for: 'dnote' }, 'وصف مختصر (اختياري)'), nt,
    pills && [h('p', { class: 'muted' }, 'الإدارة المسؤولة'), pills], h('div', { class: 'row' }, ok, closeBtn())));
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ta.form.requestSubmit(); } });
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}
const addDialog = (kind, { parent = null, dept = null } = {}) => itemDialog({
  title: kind === 'goal' ? 'هدف عام جديد' : kind === 'program' ? `برنامج جديد: ${deptOf(dept).name}` : `مشروع جديد ضمن «${X.by.get(parent).body}»`,
  note: kind === 'program' ? '' : null, label: 'إضافة',
  save: v => itemAct('add', { p_kind: kind, p_body: v.body, p_note: v.note, p_parent: parent, p_dept: dept }) });
const editDialog = i => itemDialog({
  title: `تعديل ${KIND[i.kind]}`, body: i.body, note: i.kind === 'program' ? i.note : null, dept: i.dept, pick: i.kind === 'program' && mode === 'admin' ? S.depts : null,
  save: v => itemAct('edit', { p_id: i.id, p_body: v.body, p_note: v.note, p_dept: v.dept }) });
function deleteDialog(i) {
  const n = i.kind === 'program' ? projectsOf(i).length : i.kind === 'goal' ? programsOf(i).length : 0;
  ask(`حذف ${KIND[i.kind]}؟`, i.body + (n ? (i.kind === 'program' ? ` (يُحذف معه: ${projectsTxt(n)})` : ` (تعود برامجه إلى غير الموزعة: ${n})`) : ''), 'حذف', () => itemAct('delete', { p_id: i.id }));
}
const unmergeDialog = i => ask('فك الدمج؟', `تعود العناصر الأصلية كما كانت: ${i.parts.map(p => p.body).join('، ')}`, 'فك الدمج', () => adminAct('unmerge', { p_id: i.id }));
function mergeDialog() {
  const items = [...sel].map(id => X.by.get(id)).filter(Boolean); if (items.length < 2) return;
  const kind = items[0].kind, notes = items.map(i => i.note).filter(Boolean).join(' - ').slice(0, 400);
  const pick = kind === 'program' ? [...new Set(items.map(i => i.dept))].map(deptOf) : null;
  itemDialog({
    title: { goal: 'دمج الأهداف المحددة', program: 'دمج البرامج المحددة', project: 'دمج المشاريع المحددة' }[kind], label: 'دمج', body: items[0].body, note: kind === 'program' ? notes : null,
    dept: pick?.[0].id, pick,
    extra: ta => [h('p', { class: 'muted' }, 'اختر الصياغة الأنسب أو اكتب صياغة جديدة:'), h('div', { class: 'src' }, items.map(i => h('button', { type: 'button', onclick: () => { ta.value = i.body; ta.focus(); } }, i.body)))],
    save: async v => { const ok = await adminAct('merge', { p_ids: items.map(i => i.id), p_body: v.body, p_note: v.note, p_dept: v.dept }); if (ok) { sel.clear(); render(); toast('تم الدمج'); } return ok; },
  });
}
function chooseDialog(title, options, current, fn) {
  const d = dialog(h('h2', {}, title), h('div', { class: 'opts' }, options.map(o => h('button', { type: 'button', class: 'opt', 'aria-pressed': String(o.id === current), onclick: () => { d.close(); fn(o.id); } },
    o.n ? h('b', { class: 'no' }, String(o.n)) : null, h('span', {}, o.text), o.count ? h('small', {}, votesTxt(o.count)) : null))), h('div', { class: 'row' }, closeBtn()));
}
const goalOptions = p => X.goals.map(g => ({ id: g.id, n: X.num.get(g.id), text: g.body, count: p?.sug[g.id] }));
function moveDialog(i) {
  if (i.kind === 'program') chooseDialog(`نقل «${i.body}» إلى`, [...goalOptions(i), { id: null, text: 'غير موزع' }], goalOf(i)?.id ?? null, id => move(i.id, id));
  else chooseDialog(`نقل «${i.body}» إلى`, X.programs.map(p => ({ id: p.id, text: p.body })), i.parent, id => move(i.id, id));
}
function move(id, parent) {
  const i = X.by.get(id); if (!i || (i.kind === 'program' ? goalOf(i)?.id ?? null : i.parent) === parent) return;
  S = { ...S, items: S.items.map(x => x.id === id ? { ...x, parent, pos: '9999' } : x) }; // استجابة فورية
  render(); adminAct('move', { p_id: id, p_parent: parent });
}
function deptDialog(d) {
  const input = h('input', { type: 'text', maxlength: 60, value: d?.name || '', 'aria-label': 'اسم الإدارة' }), ok = h('button', { class: 'btn main' }, d ? 'حفظ' : 'إضافة');
  const run = async name => { if (await adminAct('dept', { p_id: d?.id ?? null, p_name: name })) w.close(); };
  const w = dialog(h('form', { onsubmit: e => { e.preventDefault(); if (input.value.trim()) run(input.value); } }, h('h2', {}, d ? 'تعديل الإدارة' : 'إدارة جديدة'), input,
    h('div', { class: 'row' }, ok, d && h('button', { type: 'button', class: 'btn', onclick: () => run('') }, 'حذف الإدارة'), closeBtn())));
  input.focus();
}
const pollDialog = () => itemDialog({ title: 'تصويت سريع على قرار', label: 'بدء التصويت', extra: () => h('p', { class: 'muted' }, 'اكتب المقترح، ويصوّت الفريق من الجوال بموافق أو غير موافق.'),
  save: v => adminAct('poll', { p_question: v.body }) });
function shareDialog() {
  const url = `${base}?s=${code}`, adminURL = `${url}&admin#${admins[code].key}`;
  const people = S.members.map(m => m.name + (m.dept ? ` (${deptOf(m.dept)?.name})` : ''));
  dialog(h('h2', {}, 'مشاركة الجلسة مع الفريق'), qr(url), h('p', { class: 'lnk' }, url),
    h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: () => copy(url, 'نُسخ رابط الفريق') }, 'نسخ رابط الفريق'), closeBtn('إغلاق')),
    people.length ? h('p', { class: 'muted' }, `انضم ${people.length}: ${people.join('، ')}`) : null,
    h('p', { class: 'muted' }, 'لإدارة الجلسة من جهاز آخر أو استكمالها لاحقًا استخدم رابط المدير، ولا ترسله للفريق. ',
      h('button', { style: 'text-decoration:underline;padding:8px 0;font-weight:500', onclick: () => copy(adminURL, 'نُسخ رابط المدير') }, 'نسخ رابط المدير')));
}

/* ===== المدير ===== */
const sel = new Set();
function toggleSel(i) {
  if (sel.has(i.id)) sel.delete(i.id);
  else { const other = X.by.get([...sel][0]); if (other && other.kind !== i.kind) sel.clear(); sel.add(i.id); }
  render();
}
const locked = () => !!S.final;
const tool = (name, label, id, fn) => h('button', { class: 'ico', title: label, 'aria-label': label, 'data-f': name + id, onclick: fn }, icon(name));
const tick = i => locked() ? null : h('button', { class: 'tick' + (sel.has(i.id) ? ' on' : ''), 'aria-pressed': String(sel.has(i.id)), 'aria-label': `تحديد للدمج: ${i.body}`, 'data-f': 't' + i.id, onclick: () => toggleSel(i) }, icon('check'));
const tools = (i, movable) => locked() ? null : h('span', { class: 'tools' }, i.parts.length ? tool('split', 'فك الدمج', i.id, () => unmergeDialog(i)) : null,
  movable ? tool('move', 'نقل', i.id, () => moveDialog(i)) : null, tool('edit', 'تعديل', i.id, () => editDialog(i)), tool('trash', 'حذف', i.id, () => deleteDialog(i)));
const addBtn = (text, id, fn) => locked() ? null : h('button', { class: 'add', 'data-f': 'a' + id, onclick: fn }, icon('plus'), text);

function programCard(p, { movable = true, projects = true, goal = false } = {}) {
  const list = projectsOf(p), top = S.stage === 3 && topSuggestion(p), g = goalOf(p);
  return h('li', { class: 'pc' + (sel.has(p.id) ? ' sel' : '') + (movable && !locked() ? ' grab' : ''), 'data-id': p.id, style: colorVar(deptOf(p.dept)), 'data-drag': movable && !locked() ? 'program' : null, 'data-program': p.id },
    h('div', { class: 'hd' }, tick(p), h('strong', {}, p.body)),
    p.note ? h('p', { class: 'nt' }, p.note) : null,
    h('div', { class: 'ft' }, tags(p), tools(p, movable && X.goals.length)),
    goal && g ? h('p', { class: 'gl' }, `الهدف ${X.num.get(g.id)}: ${g.body}`) : null,
    top && top.goal !== g ? h('button', { class: 'sug', 'data-f': 's' + p.id, disabled: locked(), onclick: () => move(p.id, top.goal.id) }, `يرشّح الفريق الهدف ${X.num.get(top.goal.id)} (${votesTxt(top.n)})، انقله`) : null,
    projects ? [h('ul', { class: 'pjs' }, list.map(projectRow)), addBtn('مشروع', p.id, () => addDialog('project', { parent: p.id }))]
      : list.length ? h('p', { class: 'nt' }, projectsTxt(list.length)) : null);
}
const projectRow = j => h('li', { class: 'pj' + (sel.has(j.id) ? ' sel' : '') + (locked() ? '' : ' grab'), 'data-id': j.id, 'data-drag': locked() ? null : 'project' }, tick(j), h('span', { class: 'txt' }, j.body), tools(j, true));

function renderAdmin() {
  if (!S.is_admin) return message('هذه الصفحة لمدير الجلسة', 'افتحها من رابط المدير الخاص بك، أو شارك من رابط الفريق.');
  document.title = S.title;
  if (!$('.plan')) {
    app.replaceChildren(h('div', { class: 'plan admin2' }, h('div', { class: 'bar' }), h('div', { class: 'sub' }), h('div', { class: 'pollbar' }), h('div', { class: 'work' }), h('div', { class: 'mergebar', hidden: true })));
    enableDrag($('.work'));
  }
  for (const id of sel) if (!X.by.has(id)) sel.delete(id);
  const st = S.stage;
  slot($('.bar'), [S.title, st, S.members.length, X.programs.length, X.projects.length, S.final], () => [
    h('a', { href: '/swot', 'aria-label': 'الصفحة الرئيسية' }, h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' })),
    h('div', { class: 'ttl' }, h('h1', {}, S.title), h('p', {}, `انضم ${S.members.length}، ${programsTxt(X.programs.length)}، ${projectsTxt(X.projects.length)}`.replace('0 برنامجًا', 'لا برامج بعد').replace('، 0 مشروعًا', ''))),
    h('div', { class: 'steps', role: 'group', 'aria-label': 'مراحل بناء الخطة' }, STAGES.map((n, i) => h('button', { 'aria-pressed': String(st === i + 1), 'data-stage': i + 1, 'data-f': 'st' + i,
      onclick: () => { if (st !== i + 1) { sel.clear(); adminAct('settings', { p_stage: i + 1, p_open: OPENING[i + 1], p_voting: false }).then(ok => ok && scrollTo(0, 0)); } } }, n))),
    h('div', { class: 'acts' }, h('button', { class: 'btn', id: 'share', onclick: shareDialog }, 'مشاركة الرابط'), h('button', { class: 'btn', id: 'poll', onclick: pollDialog }, 'تصويت سريع'),
      h('a', { class: 'btn', href: `${base}?s=${code}&screen`, target: '_blank' }, 'شاشة العرض'))]);
  slot($('.sub'), [st, S.open, S.voting, S.votes_per, S.target, S.final, X.goals.length, X.programs.length, X.free.length, S.voters], () => {
    const set = v => adminAct('settings', v);
    const sw = (id, label, on, key) => h('button', { class: 'sw', role: 'switch', id, 'aria-checked': String(on), onclick: () => set({ [key]: !on }) }, h('i'), label);
    const step = (label, val, key, max) => h('div', { class: 'per' }, label, h('button', { 'aria-label': 'إنقاص', onclick: () => val > 1 && set({ [key]: val - 1 }) }, '−'), h('b', { class: 'num' }, String(val)), h('button', { 'aria-label': 'زيادة', onclick: () => val < max && set({ [key]: val + 1 }) }, '+'));
    if (S.final) return [h('span', { class: 'okay' }, `اعتُمدت الخطة في ${dateTxt(new Date(S.final))}`), exports(), h('button', { class: 'btn', id: 'unfinal', onclick: () => adminAct('finalize', { p_on: false }) }, 'إلغاء الاعتماد للتعديل')];
    return [h('span', { class: 'hint2' }, HINTS[st]),
      st === 1 || st === 2 || st === 4 ? sw('open', 'مشاركة الفريق', S.open, 'p_open') : null,
      st === 2 ? [sw('voting', 'التصويت', S.voting, 'p_voting'), step('أصوات كل شخص:', S.votes_per, 'p_votes_per', 20), step('العدد المستهدف:', S.target, 'p_target', 20),
        h('b', { class: 'prog' + (X.goals.length >= S.target ? ' done' : '') }, `اعتُمد ${X.goals.length} من ${S.target}`), S.voters ? h('span', {}, `عدد المصوّتين: ${S.voters}`) : null] : null,
      st === 3 ? [sw('voting', 'ترشيح الفريق للأهداف', S.voting, 'p_voting'), S.voters ? h('span', {}, `عدد المرشّحين: ${S.voters}`) : null] : null,
      st >= 3 && X.programs.length ? h('b', { class: 'prog' + (X.free.length ? '' : ' done') }, `وُزّع ${X.programs.length - X.free.length} من ${X.programs.length}`) : null,
      st === 5 ? [exports(), h('button', { class: 'btn main', id: 'final', onclick: finalDialog }, 'اعتماد الخطة')] : null];
  });
  slot($('.pollbar'), S.poll, () => S.poll && pollView(S.poll, true));
  slot($('.work'), [st, S.items, S.depts, S.final, S.voting, [...sel]], () => st === 1 ? deptBoard() : st === 2 ? goalBoard() : planBoard(st >= 4));
  const bar = $('.mergebar'); bar.hidden = !sel.size;
  if (sel.size) {
    const kind = X.by.get([...sel][0]).kind;
    bar.replaceChildren(h('span', {}, sel.size < 2 ? 'حدد عنصرًا آخر لدمجهما' : `حُدد ${sel.size} من ${{ goal: 'الأهداف', program: 'البرامج', project: 'المشاريع' }[kind]}`),
      h('button', { class: 'btn go', disabled: sel.size < 2, onclick: mergeDialog }, 'دمج'), h('button', { class: 'btn txtb', onclick: () => { sel.clear(); render(); } }, 'إلغاء'));
  }
}
const exports = () => [h('button', { class: 'btn', id: 'pdf', onclick: exportPDF }, 'تصدير PDF'), h('button', { class: 'btn', id: 'xlsx', onclick: exportExcel }, 'تصدير Excel')];
function finalDialog() {
  const warn = X.free.length ? ` تنبيه: ما زالت هناك برامج غير موزعة (${X.free.length}).` : '';
  const d = dialog(h('h2', {}, 'اعتماد التصور النهائي؟'), h('p', {}, `تتكون الخطة من ${X.goals.length} أهداف و${programsTxt(X.programs.length)} و${projectsTxt(X.projects.length)}.${warn} يتوقف التعديل بعد الاعتماد، ويمكنك إلغاؤه لاحقًا.`),
    h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: async () => { sel.clear(); if (await adminAct('finalize', { p_on: true })) d.close(); } }, 'اعتماد'), closeBtn()));
}
function deptBoard() {
  return h('div', { class: 'cols' }, S.depts.map(d => {
    const list = X.programs.filter(p => p.dept === d.id);
    return h('section', { class: 'col', style: colorVar(d) }, h('header', { class: 'dh' }, h('h2', {}, d.name), h('span', { class: 'num' }, list.length || ''), locked() ? null : tool('edit', 'تعديل الإدارة', d.id, () => deptDialog(d))),
      h('ul', { class: 'pcs' }, list.map(p => programCard(p, { movable: false }))), addBtn('برنامج', d.id, () => addDialog('program', { dept: d.id })));
  }), locked() ? null : h('button', { class: 'add newcol', 'data-f': 'newdept', onclick: () => deptDialog() }, icon('plus'), 'إدارة'));
}
function goalBoard() {
  const list = [...X.proposals].sort(byVotes);
  return [h('ul', { class: 'gcs' }, list.map(g => h('li', { class: 'gc' + (g.approved ? ' ok' : '') + (sel.has(g.id) ? ' sel' : ''), 'data-id': g.id },
    h('div', { class: 'hd' }, tick(g), h('strong', {}, g.body), h('span', { class: 'votes', title: votesTxt(g.votes) }, String(g.votes))),
    g.parts.length || g.by ? h('p', { class: 'nt' }, g.parts.length ? `دُمج من: ${g.parts.map(x => x.body).join('، ')}` : `اقترحه ${g.by}`) : null,
    h('div', { class: 'ft' }, locked() ? null : h('button', { class: 'btn okb' + (g.approved ? ' on' : ''), 'data-f': 'ok' + g.id, 'aria-pressed': String(g.approved), onclick: () => adminAct('approve', { p_id: g.id, p_on: !g.approved }) }, g.approved ? `معتمد: الهدف ${X.num.get(g.id)}` : 'اعتماد'), tools(g)))),
    locked() ? null : h('li', {}, addBtn('هدف عام', 'goal', () => addDialog('goal')))), list.length ? null : h('p', { class: 'note' }, 'بانتظار مقترحات الفريق.')];
}
function planBoard(projects) {
  if (!X.goals.length) return h('p', { class: 'note' }, 'لا توجد أهداف معتمدة بعد. ارجع إلى مرحلة «الأهداف» واعتمد الأهداف العامة أولًا.');
  return [S.stage === 3 || X.free.length ? h('section', { class: 'tray' + (X.free.length ? '' : ' empty'), 'data-goal': '' }, h('h2', {}, X.free.length ? `برامج لم تُوزّع بعد (${X.free.length})` : X.programs.length ? 'وُزّعت كل البرامج' : 'لا توجد برامج مسجلة'),
    h('ul', { class: 'pcs' }, X.free.map(p => programCard(p, { projects })))) : null,
    h('div', { class: 'cols goals' }, X.goals.map(g => { const list = programsOf(g); return h('section', { class: 'col', 'data-goal': g.id },
      h('header', { class: 'gh' }, h('b', { class: 'no' }, String(X.num.get(g.id))), h('h2', {}, g.body), locked() ? null : tool('edit', 'تعديل الهدف', g.id, () => editDialog(g))),
      h('ul', { class: 'pcs' }, list.map(p => programCard(p, { projects })), list.length ? null : h('li', { class: 'drop' }, locked() ? 'لا برامج' : 'اسحب برنامجًا إلى هنا'))); }))];
}

/* ===== السحب والإفلات (فأرة ولمس) ===== */
let drag = null;
function enableDrag(root) {
  root.addEventListener('pointerdown', e => {
    const card = e.target.closest('[data-drag]'); if (!card || e.button || drag || e.target.closest('button')) return;
    drag = { card, kind: card.dataset.drag, id: card.dataset.id, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', pid: e.pointerId };
    if (drag.touch) drag.timer = setTimeout(start, 220); // ضغطة مطوّلة باللمس، كي يبقى التمرير طبيعيًا
  });
  addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.pid) return;
    const far = Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > (drag.touch ? 10 : 5);
    if (!drag.on) { if (!far) return; if (drag.touch) return stop(); start(); }
    drag.cx = e.clientX; drag.cy = e.clientY; place();
  });
  addEventListener('touchmove', e => { if (drag?.on) e.preventDefault(); }, { passive: false });
  addEventListener('contextmenu', e => { if (drag?.touch) e.preventDefault(); });
  addEventListener('pointerup', e => { if (drag && e.pointerId === drag.pid) drop(); });
  addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.pid) stop(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && drag?.on) stop(); });
  function start() {
    if (!drag) return;
    const r = drag.card.getBoundingClientRect(), g = drag.card.cloneNode(true);
    g.classList.add('ghost'); g.removeAttribute('data-id'); g.style.width = r.width + 'px'; g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
    document.body.append(g); drag.on = true; drag.ghost = g; drag.cx = drag.x; drag.cy = drag.y;
    drag.card.classList.add('lifted'); document.body.classList.add('dragging', 'drag-' + drag.kind);
    getSelection()?.removeAllRanges(); if (drag.touch) navigator.vibrate?.(15);
    scroll();
  }
  function place() {
    drag.ghost.style.transform = `translate(${drag.cx - drag.x}px,${drag.cy - drag.y}px) rotate(-1.5deg)`;
    const at = document.elementFromPoint(drag.cx, drag.cy)?.closest(drag.kind === 'program' ? '[data-goal]' : '[data-program]');
    if (at !== drag.at) { drag.at?.classList.remove('over'); at?.classList.add('over'); drag.at = at; }
  }
  function scroll() {
    if (!drag?.on) return;
    const e = 80, y = drag.cy < e ? -1 : drag.cy > innerHeight - e ? 1 : 0;
    if (y) { scrollBy(0, y * 14); place(); }
    requestAnimationFrame(scroll);
  }
  function stop() {
    if (!drag) return;
    clearTimeout(drag.timer); drag.ghost?.remove(); drag.card.classList.remove('lifted'); drag.at?.classList.remove('over');
    document.body.classList.remove('dragging', 'drag-program', 'drag-project');
    drag = null; release();
  }
  function drop() {
    const { on, at, id, kind } = drag; stop();
    if (on && at) setTimeout(() => move(id, kind === 'program' ? at.dataset.goal || null : at.dataset.program), 0);
  }
}

/* ===== التصويت السريع ===== */
function pollView(p, admin) {
  const all = p.yes + p.no, pct = n => all ? Math.round(n / all * 100) : 0;
  const row = (label, n, cls) => h('div', { class: 'pr ' + cls }, h('span', {}, label), h('span', { class: 'track' }, h('i', { style: `width:${pct(n)}%` })), h('b', { class: 'num' }, String(n)));
  const set = s => adminAct('poll', { p_id: p.id, p_status: s });
  return h('div', { class: 'pollbox' }, h('h2', {}, p.question, p.status === 'closed' ? h('small', {}, ' (انتهى التصويت)') : null), h('div', { class: 'prs' }, row('موافق', p.yes, 'y'), row('غير موافق', p.no, 'n')),
    admin ? h('div', { class: 'row' }, p.status === 'open' ? h('button', { class: 'btn', onclick: () => set('closed') }, 'إنهاء التصويت') : h('button', { class: 'btn', onclick: () => set('open') }, 'إعادة الفتح'), h('button', { class: 'btn', onclick: () => set('hidden') }, 'إخفاء')) : null);
}

/* ===== جوال المشارك ===== */
let joining = false;
function renderPhone() {
  document.title = S.title;
  if (!S.me || joining) return joinView();
  if (!$('.phone.p2')) app.replaceChildren(h('div', { class: 'phone p2' }, h('div', { class: 'top' }), h('div', { class: 'poll' }), h('div', { class: 'comp' }), h('div', { class: 'list2' })));
  const st = S.stage, my = deptOf(S.me.dept), can = S.open && !S.final;
  slot($('.phone .top'), [S.title, S.me, st, S.depts, S.final], () => [h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }), h('div', {}, h('h1', {}, S.title),
    h('p', {}, `${S.final ? 'الخطة المعتمدة' : `المرحلة ${st}: ${STAGES[st - 1]}`}، `, h('button', { class: 'lnkb', onclick: () => { joining = true; render(); } }, S.me.name + (my ? ` (${my.name})` : ''))))]);
  slot($('.phone .poll'), S.poll && [S.poll.id, S.poll.question, S.poll.status, S.poll.mine], () => S.poll?.status === 'open' && h('div', { class: 'pollask' }, h('h2', {}, S.poll.question),
    h('div', { class: 'row' }, [[true, 'موافق'], [false, 'غير موافق']].map(([v, t]) => h('button', { class: 'btn', 'aria-pressed': String(S.poll.mine === v), onclick: () => act('poll_vote', { p_client: client, p_id: S.poll.id, p_yes: v }) }, t)))));
  const comp = can && (st === 1 && my ? 'program' : st === 2 ? 'goal' : null);
  slot($('.phone .comp'), [comp, my], () => comp && composer(comp, my));
  slot($('.phone .list2'), [st, S.items, S.depts, S.open, S.voting, S.final, S.me, S.votes_per], () => {
    if (S.final || st === 5) return [S.final ? null : h('p', { class: 'note' }, 'يراجع الفريق الخطة الآن على شاشة العرض.'), readPlan()];
    if (st === 1 || st === 4) {
      if (!my) return h('p', { class: 'note' }, 'اضغط على اسمك في الأعلى واختر إدارتك لتضيف برامجها ومشاريعها.');
      const mine = programsOfDept(my);
      return [can ? null : h('p', { class: 'note' }, 'المشاركة مغلقة الآن.'), st === 4 && can ? h('p', { class: 'muted' }, 'أضف المشاريع التابعة لكل برنامج من برامج إدارتك.') : null,
        h('ul', { class: 'list' }, mine.map(p => myProgram(p, can && st === 1, can))), mine.length ? null : h('p', { class: 'note' }, st === 1 ? 'لم تُضف إدارتك برامج بعد.' : 'لا توجد برامج مسجلة لإدارتك.')];
    }
    if (st === 2) {
      const used = X.proposals.filter(g => g.voted).length, left = S.votes_per - used;
      if (S.voting) return [h('p', { class: 'left', role: 'status' }, left > 0 ? `اختر أهم الأهداف. متبقٍ لك: ${votesTxt(left)}` : 'اكتملت أصواتك. اضغط على اختيارك لإلغائه.'),
        h('ul', { class: 'list' }, X.proposals.map(g => h('li', { 'data-id': g.id }, h('button', { class: 'card pick' + (g.voted ? ' sel' : ''), 'aria-pressed': String(g.voted), 'data-f': 'v' + g.id, onclick: () => voteGoal(g) }, h('span', { class: 'tick' }, icon('check')), h('span', { class: 'txt' }, g.body)))))];
      return [can ? null : h('p', { class: 'note' }, 'المشاركة مغلقة الآن.'), h('ul', { class: 'list' }, [...X.proposals].reverse().map(g => h('li', { class: 'card' + (g.approved ? ' ok' : ''), 'data-id': g.id }, h('div', { class: 'txt' }, g.body, g.approved ? h('small', {}, 'هدف معتمد') : g.mine ? h('small', {}, 'اقتراحك') : null),
        g.mine && can && !g.approved ? h('span', { class: 'tools' }, tool('edit', 'تعديل', g.id, () => editDialog(g)), tool('trash', 'حذف', g.id, () => deleteDialog(g))) : null))),
        X.proposals.length ? null : h('p', { class: 'note' }, 'كن أول من يقترح هدفًا.')];
    }
    if (S.voting && X.goals.length) return [h('p', { class: 'left' }, `رشّح الهدف الأنسب لكل برنامج. رشّحت ${X.programs.filter(p => p.my_goal).length} من ${X.programs.length}`),
      h('ul', { class: 'list' }, X.programs.map(p => { const g = X.by.get(p.my_goal); return h('li', { class: 'pc', 'data-id': p.id, style: colorVar(deptOf(p.dept)) }, h('strong', {}, p.body), tags(p),
        h('button', { class: 'choose' + (g ? ' on' : ''), 'data-f': 'c' + p.id, onclick: () => chooseDialog(`الهدف الأنسب لبرنامج «${p.body}»`, [...X.goals.map(x => ({ id: x.id, n: X.num.get(x.id), text: x.body })), ...(g ? [{ id: null, text: 'إلغاء ترشيحي' }] : [])], p.my_goal, id => act('suggest', { p_client: client, p_id: p.id, p_goal: id })) }, g ? `الهدف ${X.num.get(g.id)}: ${g.body}` : 'اختر الهدف الأنسب')); }))];
    return [h('p', { class: 'note' }, 'تُوزّع البرامج على الأهداف الآن. تابع شاشة العرض.'), readPlan()];
  });
}
function voteGoal(g) {
  const on = !g.voted;
  if (on && X.proposals.filter(x => x.voted).length >= S.votes_per) return toast(ERRORS.NO_VOTES_LEFT);
  S = { ...S, items: S.items.map(x => x.id === g.id ? { ...x, voted: on } : x) }; render();
  act('vote', { p_client: client, p_id: g.id, p_on: on });
}
function myProgram(p, canProgram, canProject) {
  const g = goalOf(p), t = i => h('span', { class: 'tools' }, tool('edit', 'تعديل', i.id, () => editDialog(i)), tool('trash', 'حذف', i.id, () => deleteDialog(i)));
  return h('li', { class: 'pc', 'data-id': p.id, style: colorVar(deptOf(p.dept)) }, h('div', { class: 'hd' }, h('strong', {}, p.body), canProgram ? t(p) : null), p.note ? h('p', { class: 'nt' }, p.note) : null,
    g ? h('p', { class: 'gl' }, `الهدف ${X.num.get(g.id)}: ${g.body}`) : null, p.parts.length ? tags(p) : null,
    h('ul', { class: 'pjs' }, projectsOf(p).map(j => h('li', { class: 'pj', 'data-id': j.id }, h('span', { class: 'txt' }, j.body), canProject ? t(j) : null))),
    canProject ? h('button', { class: 'add', 'data-f': 'a' + p.id, onclick: () => addDialog('project', { parent: p.id }) }, icon('plus'), 'مشروع') : null);
}
function readPlan() {
  const card = p => h('li', { class: 'pc', style: colorVar(deptOf(p.dept)) }, h('strong', {}, p.body), tags(p), h('ul', { class: 'pjs' }, projectsOf(p).map(j => h('li', { class: 'pj' }, h('span', { class: 'txt' }, j.body)))));
  return [X.goals.map(g => h('section', { class: 'rg' }, h('header', { class: 'gh' }, h('b', { class: 'no' }, String(X.num.get(g.id))), h('h2', {}, g.body)), h('ul', { class: 'list' }, programsOf(g).map(card)))),
    X.free.length ? h('section', { class: 'rg' }, h('h2', { class: 'fr' }, 'برامج لم تُوزّع بعد'), h('ul', { class: 'list' }, X.free.map(card))) : null];
}
function composer(kind, my) {
  const ta = h('textarea', { id: 'idea', rows: 2, maxlength: 200, enterkeyhint: kind === 'goal' ? 'send' : 'next', placeholder: kind === 'goal' ? 'مثال: رفع كفاءة البرامج القيمية' : 'اسم البرنامج' });
  const nt = kind === 'program' && h('textarea', { id: 'idea2', rows: 2, maxlength: 400, placeholder: 'وصف مختصر (اختياري)', 'aria-label': 'وصف مختصر' }), btn = h('button', { class: 'btn' }, 'إضافة');
  const form = h('form', { class: 'compose', style: my && kind === 'program' ? `--q:${colorOf(my)};--soft:color-mix(in srgb,${colorOf(my)} 14%,#fff)` : null, onsubmit: async e => {
    e.preventDefault(); if (!ta.value.trim() || btn.disabled) return ta.focus();
    btn.disabled = true;
    const ok = await itemAct('add', { p_kind: kind, p_body: ta.value, p_note: nt ? nt.value : '', p_parent: null, p_dept: kind === 'program' ? S.me.dept : null });
    btn.disabled = false;
    if (ok) { ta.value = ''; if (nt) nt.value = ''; toast(kind === 'goal' ? 'أُضيف اقتراحك' : 'أُضيف البرنامج'); }
    ta.focus();
  } }, h('label', { for: 'idea' }, kind === 'goal' ? 'اقترح هدفًا عامًا للجمعية' : `برنامج جديد: ${my.name}`), ta, nt || null, btn);
  if (kind === 'goal') ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  return form;
}
function joinView() {
  const root = $('.join2'), key = JSON.stringify(S.depts);
  if (root?.dataset.key === key) return;
  const name = h('input', { type: 'text', id: 'name', maxlength: 60, autocomplete: 'name', value: $('#name')?.value ?? S.me?.name ?? store.get('name', '') });
  let dept = S.me?.dept ?? null, picked = !!S.me;
  const opts = h('div', { class: 'opts' }, [...S.depts, { id: null, name: 'مشارك دون إدارة' }].map(d => h('button', { type: 'button', class: 'opt', style: d.id ? colorVar(d) : null, 'aria-pressed': String(picked && d.id === dept),
    onclick: e => { dept = d.id; picked = true; opts.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === e.currentTarget)); } }, d.id ? h('i', { class: 'dot' }) : null, h('span', {}, d.name))));
  const go = h('button', { class: 'btn main' }, 'دخول');
  app.replaceChildren(h('div', { class: 'home join2', 'data-key': key }, h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }), h('h1', {}, S.title),
    h('form', { onsubmit: async e => {
      e.preventDefault(); if (!name.value.trim()) return name.focus(); if (!picked) return toast('اختر إدارتك');
      go.disabled = true; store.set('name', name.value.trim()); joining = false;
      if (await act('join', { p_client: client, p_name: name.value, p_dept: dept })) S = { ...S, stale: 1 }; else go.disabled = false;
    } }, h('label', { for: 'name' }, 'الاسم'), name, h('p', { style: 'font-weight:500' }, 'الإدارة'), opts, go)));
}

/* ===== شاشة العرض ===== */
let view = null, viewStage = 0, zoom = null, allOpen = false; const opened = new Set();
function renderScreen() {
  document.title = S.title;
  if (viewStage !== S.stage) { viewStage = S.stage; view = null; allOpen = S.stage >= 4 && X.projects.length <= 20; opened.clear(); }
  if (!$('.show')) {
    app.replaceChildren(h('div', { class: 'show' }, h('div', { class: 'bar' }), h('div', { class: 'pollbar' }), h('div', { class: 'stagebox' }, h('div', { class: 'fitbox' }))));
    addEventListener('resize', fit); document.fonts?.ready.then(fit);
    document.addEventListener('fullscreenchange', () => { S && render(); setTimeout(fit, 100); });
    addEventListener('keydown', e => { if (!zoom) return; if (e.key === 'Escape') setZoom(null); if (e.key === 'ArrowLeft') step(1); if (e.key === 'ArrowRight') step(-1); });
  }
  const v = view || (S.stage === 1 ? 'depts' : S.stage === 2 ? 'props' : 'goals');
  if (zoom && !(v === 'depts' ? S.depts : X.goals).some(x => x.id === zoom)) zoom = null;
  const live = !S.final && (S.open || S.voting || S.poll?.status === 'open');
  slot($('.show .bar'), [S.title, S.stage, v, allOpen, live, S.final, S.members.length, S.voting, S.voters, S.poll?.status, !!document.fullscreenElement], () => [
    h('img', { src: '/brand/logo.png', alt: 'جمعية رواسم' }),
    h('div', { class: 'ttl' }, h('h1', {}, S.title), h('p', {}, S.final ? 'الخطة المعتمدة' : [`المرحلة ${S.stage}: ${STAGES[S.stage - 1]}`, S.voting ? (S.stage === 3 ? `ترشيح الهدف الأنسب مفتوح، شارك ${S.voters}` : `التصويت مفتوح، عدد المصوّتين: ${S.voters}`) : `عدد الحاضرين: ${S.members.length}`].join('، '))),
    h('div', { class: 'steps', role: 'group', 'aria-label': 'طريقة العرض' }, [S.stage === 2 && ['props', 'الأهداف المقترحة'], ['goals', 'بحسب الأهداف'], ['depts', 'بحسب الإدارات']].filter(Boolean).map(([k, t]) =>
      h('button', { 'aria-pressed': String(v === k), 'data-v': k, onclick: () => { view = k; zoom = null; render(); } }, t))),
    v === 'props' ? null : h('button', { class: 'btn', id: 'expand', onclick: () => { allOpen = !allOpen; opened.clear(); render(); } }, allOpen ? 'طي المشاريع' : 'إظهار المشاريع'),
    document.fullscreenEnabled ? h('button', { class: 'btn fs', 'aria-label': 'ملء الشاشة', title: 'ملء الشاشة', onclick: () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}) }, icon(document.fullscreenElement ? 'close' : 'full')) : null,
    live ? h('div', { class: 'join' }, h('p', {}, 'وجّه كاميرا جوالك', h('br'), 'للمشاركة'), qr(`${base}?s=${code}`)) : null]);
  slot($('.show .pollbar'), S.poll, () => S.poll && pollView(S.poll, false), fit);
  slot($('.fitbox'), [v, zoom, allOpen, [...opened], S.items, S.depts, S.stage, S.voting, S.final], () => zoom ? zoomView(v) : v === 'props' ? propsView() : v === 'depts' ? deptsView() : goalsView(), fit);
}
const setZoom = id => { zoom = id; render(); };
function step(n) {
  const list = view === 'depts' || (!view && S.stage === 1) ? S.depts : X.goals, i = list.findIndex(x => x.id === zoom);
  setZoom(list[(i + n + list.length) % list.length].id);
}
function showCard(p, { goal = false, big = false } = {}) {
  const list = projectsOf(p), g = goalOf(p), open = big || (allOpen !== opened.has(p.id)), top = !g && S.stage === 3 && topSuggestion(p);
  const flipOpen = () => { opened.has(p.id) ? opened.delete(p.id) : opened.add(p.id); render(); };
  return h('li', { class: 'pc', 'data-id': p.id, style: colorVar(deptOf(p.dept)) }, h('strong', {}, p.body), big && p.note ? h('p', { class: 'nt' }, p.note) : null,
    h('div', { class: 'ft' }, goal ? (deptIds(p).length > 1 ? tags(p) : null) : tags(p), list.length && !big ? h('button', { class: 'cnt', 'aria-expanded': String(open), 'data-f': 'x' + p.id, onclick: flipOpen }, projectsTxt(list.length)) : null),
    goal ? h('p', { class: 'gl' + (g ? '' : ' none') }, g ? `الهدف ${X.num.get(g.id)}: ${g.body}` : S.stage > 1 ? 'غير مرتبط بهدف' : '') : null,
    top ? h('p', { class: 'gl' }, `يرشّح الفريق الهدف ${X.num.get(top.goal.id)} (${votesTxt(top.n)})`) : null,
    open && list.length ? h('ul', { class: 'pjs' }, list.map(j => h('li', { class: 'pj', 'data-id': j.id }, h('span', { class: 'txt' }, j.body)))) : null);
}
const grid = n => `--n:${n > 6 ? Math.ceil(n / 2) : Math.max(n, 1)}`;
function goalsView() {
  if (!X.goals.length) return h('p', { class: 'note' }, 'لم تُعتمد الأهداف العامة بعد.');
  return [X.free.length ? h('section', { class: 'tray' }, h('h2', {}, `برامج لم تُوزّع بعد (${X.free.length})`), h('ul', { class: 'pcs' }, X.free.map(p => showCard(p)))) : null,
    h('div', { class: 'cols fixed', style: grid(X.goals.length) }, X.goals.map(g => h('section', { class: 'col' },
      h('button', { class: 'gh', 'data-f': 'z' + g.id, title: 'تكبير الهدف', onclick: () => setZoom(g.id) }, h('b', { class: 'no' }, String(X.num.get(g.id))), h('h2', {}, g.body)),
      h('ul', { class: 'pcs' }, programsOf(g).map(p => showCard(p))))))];
}
function deptsView() {
  return h('div', { class: 'cols fixed', style: grid(S.depts.length) }, S.depts.map(d => { const list = programsOfDept(d); return h('section', { class: 'col', style: colorVar(d) },
    h('button', { class: 'dh', 'data-f': 'z' + d.id, title: 'تكبير الإدارة', onclick: () => setZoom(d.id) }, h('h2', {}, d.name), h('span', { class: 'num' }, list.length || '')), h('ul', { class: 'pcs' }, list.map(p => showCard(p, { goal: true })))); }));
}
function propsView() {
  const list = [...X.proposals].sort(byVotes);
  return list.length ? h('ul', { class: 'gcs' }, list.map(g => h('li', { class: 'gc' + (g.approved ? ' ok' : ''), 'data-id': g.id }, h('div', { class: 'hd' }, h('strong', {}, g.body), S.voting || g.votes ? h('span', { class: 'votes' }, String(g.votes)) : null), g.approved ? h('p', { class: 'nt' }, 'هدف معتمد') : null)))
    : h('p', { class: 'note' }, 'اقترحوا الأهداف العامة من جوالاتكم.');
}
function zoomView(v) {
  const x = v === 'depts' ? deptOf(zoom) : X.by.get(zoom), list = v === 'depts' ? programsOfDept(x) : programsOf(x);
  return h('div', { class: 'zoom', style: v === 'depts' ? colorVar(x) : null }, h('header', { class: v === 'depts' ? 'dh' : 'gh' }, v === 'depts' ? null : h('b', { class: 'no' }, String(X.num.get(x.id))), h('h2', {}, x.body || x.name),
    h('span', { class: 'tools' }, h('button', { class: 'ico', 'aria-label': 'السابق', onclick: () => step(-1) }, icon('prev')), h('button', { class: 'ico', 'aria-label': 'التالي', onclick: () => step(1) }, icon('next')), h('button', { class: 'ico', 'aria-label': 'إغلاق التكبير', onclick: () => setZoom(null) }, icon('close')))),
    list.length ? h('ul', { class: 'pcs' }, list.map(p => showCard(p, { big: true, goal: v === 'depts' }))) : h('p', { class: 'note' }, 'لا توجد برامج بعد.'));
}
// أكبر خط يُظهر كل المحتوى دون تمرير
function fit() {
  const box = $('.stagebox'), inner = $('.fitbox'); if (!box) return;
  for (let f = (innerWidth >= 1600 ? 1.6 : 1.15) * (zoom || $('.fitbox .gcs') ? 1.25 : 1); ; f -= .06) {
    box.style.setProperty('--fit', f);
    if (f <= .68 || inner.offsetHeight <= box.clientHeight) break;
  }
}

/* ===== التصدير ===== */
function rows() {
  return [...X.goals.map(g => ({ goal: `${X.num.get(g.id)}. ${g.body}`, programs: programsOf(g) })), ...(X.free.length ? [{ goal: 'برامج غير مرتبطة بهدف', programs: X.free, free: true }] : [])]
    .map(r => ({ ...r, programs: r.programs.map(p => ({ body: p.body, note: p.note, depts: deptIds(p).map(id => deptOf(id)), projects: projectsOf(p).map(j => j.body) })) }));
}
const statusTxt = () => S.final ? `الخطة المعتمدة، ${dateTxt(new Date(S.final))}` : `مسودة غير معتمدة، ${dateTxt(Date.now())}`;
function exportPDF() {
  if (!X.goals.length) return toast('لا توجد أهداف معتمدة للتصدير');
  $('#print').replaceChildren(h('div', { class: 'head' }, h('img', { src: '/brand/logo.png', alt: '' }), h('div', {}, h('h1', {}, S.title), h('p', {}, statusTxt()))),
    ...rows().map(r => h('table', { class: 'pt' + (r.free ? ' free' : '') }, h('thead', {}, h('tr', {}, h('th', { colspan: 3 }, r.goal)), h('tr', { class: 'sh' }, h('th', {}, 'البرنامج'), h('th', {}, 'الإدارة المسؤولة'), h('th', {}, 'المشاريع'))),
      h('tbody', {}, r.programs.length ? r.programs.map(p => h('tr', {}, h('td', {}, h('b', {}, p.body), p.note ? h('p', {}, p.note) : null), h('td', {}, p.depts.map(d => h('span', { class: 'tag', style: colorVar(d) }, d.name))),
        h('td', {}, p.projects.length ? h('ul', {}, p.projects.map(j => h('li', {}, j))) : h('span', { class: 'none' }, 'لم تُحدد مشاريع')))) : h('tr', {}, h('td', { colspan: 3 }, 'لا توجد برامج'))))));
  const img = $('#print img');
  (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(() => window.print());
}
const script = src => new Promise((ok, no) => { const s = h('script', { src }); s.onload = ok; s.onerror = no; document.head.append(s); });
async function exportExcel() {
  if (!X.goals.length) return toast('لا توجد أهداف معتمدة للتصدير');
  try {
    if (!window.ExcelJS) { toast('يجري تجهيز الملف…'); await script('vendor/exceljs.js'); }
    const buf = await workbook().xlsx.writeBuffer(), url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const a = h('a', { href: url, download: `${S.title.replace(/[^\p{L}\p{N} ._-]/gu, ' ').trim() || 'الخطة'}.xlsx` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch { toast('تعذّر إنشاء الملف، حاول مرة أخرى'); }
}
function workbook() {
  const wb = new ExcelJS.Workbook(), notes = X.programs.some(p => p.note);
  const cols = [['الهدف العام', 34], ['البرنامج', 32], ['الإدارة المسؤولة', 24], ...(notes ? [['وصف البرنامج', 38]] : []), ['المشروع', 40]], last = cols.length;
  const ws = wb.addWorksheet('الخطة', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 3, showGridLines: false }], pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '3:3', margins: { left: .4, right: .4, top: .5, bottom: .5, header: .2, footer: .2 } } });
  const F = 'IBM Plex Sans Arabic', fill = c => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + c.replace('#', '').toUpperCase() } }), line = { style: 'thin', color: { argb: 'FFD3DEE3' } };
  ws.columns = cols.map(c => ({ width: c[1] }));
  const put = (r, c, value, o = {}) => { const x = ws.getCell(r, c); x.value = value; x.font = { name: F, size: 11, color: { argb: 'FF0E4156' }, ...o.font }; x.alignment = { horizontal: 'right', vertical: 'middle', wrapText: true, readingOrder: 'rtl', ...o.align }; if (o.fill) x.fill = fill(o.fill); x.border = o.plain ? {} : { top: line, bottom: line, left: line, right: line }; };
  ws.mergeCells(1, 1, 1, last); put(1, 1, S.title, { font: { size: 18, bold: true }, plain: true }); ws.getRow(1).height = 34;
  ws.mergeCells(2, 1, 2, last); put(2, 1, statusTxt(), { font: { color: { argb: 'FF4F7482' } }, plain: true }); ws.getRow(2).height = 22;
  cols.forEach((c, i) => put(3, i + 1, c[0], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: '#0e4156' })); ws.getRow(3).height = 26;
  const lines = (t, w) => Math.max(1, Math.ceil(String(t || '').length * 1.15 / w));
  let r = 4;
  for (const g of rows()) {
    const g0 = r, programs = g.programs.length ? g.programs : [{ body: 'لا توجد برامج', note: '', depts: [], projects: [] }], heights = [];
    for (const p of programs) {
      const n = Math.max(1, p.projects.length), p0 = r, need = Math.max(lines(p.body, 30), notes ? lines(p.note, 36) : 1, p.depts.length);
      for (let k = 0; k < n; k++, r++) {
        for (let c = 1; c < last; c++) put(r, c, null);
        put(r, last, p.projects[k] ?? (p.depts.length ? 'لم تُحدد مشاريع' : ''), p.projects[k] ? {} : { font: { color: { argb: 'FF7D97A1' } } });
        heights.push(Math.max(lines(p.projects[k], 38), need / n) * 19 + 6);
      }
      put(p0, 2, p.body, { font: { bold: true } });
      put(p0, 3, p.depts.map(d => d.name).join('\n'), p.depts.length ? { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: colorOf(p.depts[0]) } : {});
      if (notes) put(p0, 4, p.note);
      if (n > 1) for (let c = 2; c < last; c++) ws.mergeCells(p0, c, r - 1, c);
    }
    put(g0, 1, g.goal, { font: { size: 12, bold: true }, fill: g.free ? '#fdebd3' : '#e2eef1' });
    if (r - g0 > 1) ws.mergeCells(g0, 1, r - 1, 1);
    const extra = Math.max(0, lines(g.goal, 28) * 21 + 6 - heights.reduce((a, b) => a + b, 0)) / heights.length;
    heights.forEach((x, k) => { ws.getRow(g0 + k).height = x + extra; });
  }
  return wb;
}

/* ===== التشغيل ===== */
if (!sb) message('الأداة غير مربوطة بقاعدة البيانات', 'أضف رابط Supabase والمفتاح العام.');
else if (mode === 'home') home();
else {
  if (mode === 'admin') {
    const key = location.hash.slice(1);
    if (/^[0-9a-f]{64}$/.test(key)) { admins[code] = { title: '', at: Date.now(), ...admins[code], key }; store.set('planAdmins', admins); }
    history.replaceState(null, '', `${base}?s=${code}&admin`); // لا يظهر مفتاح المدير في شريط العنوان
    if (q.has('new')) { const w = setInterval(() => { if (S) { clearInterval(w); if (S.is_admin) shareDialog(); } }, 80); }
  }
  connect();
}
