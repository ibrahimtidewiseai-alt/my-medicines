/* My Medicines — dose schedule, stock and reorder tracker.
   All data stays on this device (localStorage). */
'use strict';

const STORE_KEY = 'medtracker.v1';
const DAY = 86400000;

// ---------- dates (local calendar days as "YYYY-MM-DD") ----------
const pad = (n) => String(n).padStart(2, '0');
const toDs = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromDs = (ds) => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const todayDs = () => toDs(new Date());
const addDays = (ds, n) => { const d = fromDs(ds); d.setDate(d.getDate() + n); return toDs(d); };
const daysBetween = (a, b) => Math.round((fromDs(b) - fromDs(a)) / DAY);
function addMonths(ds, n) {
  const d = fromDs(ds);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return toDs(d);
}
const fmtDate = (ds, opts = { weekday: 'short', day: 'numeric', month: 'short' }) =>
  fromDs(ds).toLocaleDateString(undefined, opts);
function fmtTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
function relDay(ds) {
  const n = daysBetween(todayDs(), ds);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  if (n > 1 && n < 7) return fmtDate(ds, { weekday: 'long' });
  if (n < 0) return `${-n} days ago`;
  return fmtDate(ds);
}

// ---------- state ----------
let state = load();
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && Array.isArray(s.meds)) return { log: {}, diary: {}, ...s };
  } catch (e) { /* fall through */ }
  return { meds: [], log: {}, diary: {} };
}
function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}
const logKey = (medId, ds) => `${medId}|${ds}`;
const isTaken = (med, ds) => Boolean(state.log[logKey(med.id, ds)]);

// ---------- schedule ----------
function isDue(med, ds) {
  const s = med.schedule;
  const d = daysBetween(s.start, ds);
  if (d < 0) return false;
  if (s.type === 'daily') return true;
  if (s.type === 'cycle') {
    if (d % 7 !== 0) return false;
    const cycle = s.onWeeks + s.offWeeks;
    return Math.floor(d / 7) % cycle < s.onWeeks;
  }
  if (s.type === 'months') {
    const a = fromDs(s.start), b = fromDs(ds);
    const k = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
    return k >= 0 && k % s.months === 0 && addMonths(s.start, k) === ds;
  }
  return false;
}

/** Due dates from `fromDsInc` (inclusive), up to `limit` dates within `horizonDays`. */
function dueDates(med, fromDsInc, limit = 1, horizonDays = 800) {
  const out = [];
  const s = med.schedule;
  if (s.type === 'months') {
    let k = 0;
    while (out.length < limit && k < 400) {
      const ds = addMonths(s.start, k * s.months);
      if (daysBetween(fromDsInc, ds) > horizonDays) break;
      if (ds >= fromDsInc) out.push(ds);
      k++;
    }
    return out;
  }
  let ds = fromDsInc < s.start ? s.start : fromDsInc;
  for (let i = 0; i <= horizonDays && out.length < limit; i++, ds = addDays(ds, 1)) {
    if (isDue(med, ds)) out.push(ds);
  }
  return out;
}

function scheduleText(med) {
  const s = med.schedule;
  const at = fmtTime(med.time);
  if (s.type === 'daily') return `Every day at ${at}`;
  if (s.type === 'cycle') {
    const wd = fmtDate(s.start, { weekday: 'long' });
    return s.offWeeks
      ? `${wd}s at ${at} — ${s.onWeeks} week${s.onWeeks > 1 ? 's' : ''} on, ${s.offWeeks} off`
      : `Every ${wd} at ${at}`;
  }
  return `Every ${s.months} month${s.months > 1 ? 's' : ''}`;
}

// ---------- stock forecast ----------
/** When will stock run out, and by when must it be ordered? */
function forecast(med) {
  const today = todayDs();
  const per = Number(med.perDose) || 0;
  const res = { runOut: null, orderBy: null, dosesLeft: Infinity, level: 'ok' };
  if (per <= 0) return res;
  res.dosesLeft = Math.floor((med.stock + 1e-9) / per);
  // Next dose not yet taken, from today on.
  const upcoming = dueDates(med, today, res.dosesLeft + 2, 1500)
    .filter((ds) => !(ds === today && isTaken(med, ds)));
  // The first due date that stock can't cover.
  const firstUncovered = upcoming[res.dosesLeft];
  if (firstUncovered) {
    res.runOut = firstUncovered;
    res.orderBy = addDays(firstUncovered, -(Number(med.leadDays) || 0));
    const untilOrder = daysBetween(today, res.orderBy);
    res.level = untilOrder <= 0 ? 'bad' : untilOrder <= 7 ? 'warn' : 'ok';
  }
  return res;
}

// ---------- actions ----------
function takeDose(medId, ds) {
  const med = state.meds.find((m) => m.id === medId);
  if (!med || isTaken(med, ds)) return;
  state.log[logKey(med.id, ds)] = new Date().toISOString();
  med.stock = Math.max(0, round(med.stock - (Number(med.perDose) || 0)));
  save();
  render();
  toast(`${med.name} marked as taken`, 'Undo', () => undoDose(medId, ds));
}
function undoDose(medId, ds) {
  const med = state.meds.find((m) => m.id === medId);
  if (!med || !isTaken(med, ds)) return;
  delete state.log[logKey(med.id, ds)];
  med.stock = round(med.stock + (Number(med.perDose) || 0));
  save();
  render();
}
const round = (n) => Math.round(n * 1000) / 1000;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// ---------- rendering ----------
const view = document.getElementById('view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let tab = 'today';

function render() {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  const titles = { today: 'Today', meds: 'Medicines', diary: 'Health diary', stock: 'Stock & orders', more: 'More' };
  document.getElementById('title').textContent = titles[tab];
  document.getElementById('subtitle').textContent =
    tab === 'today' ? fmtDate(todayDs(), { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  view.innerHTML = { today: renderToday, meds: renderMeds, diary: renderDiary, stock: renderStock, more: renderMore }[tab]();
}

function emptyState() {
  return `<div class="empty"><span class="emoji">💊</span>
    No medicines yet.<br><br>
    <button class="primary" data-act="add">Add the first medicine</button></div>`;
}

function doseCard(med, ds, { missed = false } = {}) {
  const taken = state.log[logKey(med.id, ds)];
  const amount = med.dose ? `${esc(med.dose)} · ` : '';
  if (taken) {
    const t = new Date(taken).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return `<div class="card dose done">
      <div class="info"><div class="name">✓ ${esc(med.name)}</div>
      <div class="meta">Taken at ${t}</div></div>
      <button class="ghost small" data-act="undo" data-id="${med.id}" data-ds="${ds}">Undo</button></div>`;
  }
  const kind = med.schedule.type === 'months' ? 'Injection due' : fmtTime(med.time);
  return `<div class="card dose ${missed ? 'alert-warn' : ''}">
    <div class="info"><div class="name">${esc(med.name)}</div>
    <div class="meta">${amount}${missed ? `Missed ${relDay(ds)}` : kind}</div></div>
    ${missed ? `<button class="ghost small" data-act="skip" data-id="${med.id}" data-ds="${ds}" aria-label="Dismiss missed ${esc(med.name)}">Skip</button>` : ''}
    <button class="primary big" data-act="take" data-id="${med.id}" data-ds="${ds}">${missed ? 'Taken' : 'Take'}</button></div>`;
}

function renderToday() {
  if (!state.meds.length) return emptyState();
  const today = todayDs();
  const meds = [...state.meds].sort((a, b) => a.time.localeCompare(b.time));
  let html = '';

  // Reorder alerts
  const alerts = meds.map((m) => ({ m, f: forecast(m) })).filter(({ f }) => f.level !== 'ok');
  for (const { m, f } of alerts) {
    const bad = f.level === 'bad';
    html += `<div class="card ${bad ? 'alert-bad' : 'alert-warn'}" role="alert">
      <strong>${bad ? '⚠️ Order now' : '🛒 Order soon'}: ${esc(m.name)}</strong><br>
      <span class="meta">${bad ? 'Should have been ordered by' : 'Order by'} ${fmtDate(f.orderBy)}
      — runs out ${relDay(f.runOut)}</span></div>`;
  }

  // Missed in the last 3 days (only since the app was tracking that medicine)
  let missed = '';
  for (const m of meds) {
    for (let i = 3; i >= 1; i--) {
      const ds = addDays(today, -i);
      if (ds >= (m.createdOn || m.schedule.start) && isDue(m, ds) && !isTaken(m, ds) && !(m.skipped || {})[ds]) {
        missed += doseCard(m, ds, { missed: true });
      }
    }
  }
  if (missed) html += `<h2 class="section">Not marked yet</h2>${missed}`;

  const due = meds.filter((m) => isDue(m, today));
  html += `<h2 class="section">Due today</h2>`;
  html += due.length ? due.map((m) => doseCard(m, today)).join('')
    : `<div class="card"><span class="meta">Nothing due today. 🌿</span></div>`;

  // Coming up in the next 8 days (non-daily meds) + off-week notes
  const rows = [];
  for (const m of meds) {
    if (m.schedule.type === 'daily') continue;
    const next = dueDates(m, addDays(today, 1), 1, 800)[0];
    if (!next) continue;
    const gap = daysBetween(today, next);
    const s = m.schedule;
    const dToday = daysBetween(s.start, today);
    const offWeek = s.type === 'cycle' && dToday >= 0 && Math.floor(dToday / 7) % (s.onWeeks + s.offWeeks) >= s.onWeeks;
    if (offWeek) {
      rows.push({ ds: next, text: `${esc(m.name)} <span class="pill">off week</span><br><span class="meta">next dose</span>`, sort: gap });
    } else if (gap <= 8 || s.type === 'months') {
      const label = s.type === 'months' && !/inject/i.test(m.name) ? ' injection' : '';
      rows.push({ ds: next, text: esc(m.name) + label, sort: gap });
    }
  }
  if (rows.length) {
    rows.sort((a, b) => a.sort - b.sort);
    html += `<h2 class="section">Coming up</h2><div class="card">${rows.map((r) =>
      `<div class="upcoming"><span>${r.text}</span><span class="when">${relDay(r.ds)}</span></div>`).join('')}</div>`;
  }
  return html;
}

function renderMeds() {
  if (!state.meds.length) return emptyState();
  return state.meds.map((m) => `
    <button class="list-item" data-act="edit" data-id="${m.id}">
      <div class="info"><div class="name"><strong>${esc(m.name)}</strong> ${m.dose ? `<span class="meta">· ${esc(m.dose)}</span>` : ''}</div>
      <div class="meta">${scheduleText(m)}</div>
      <div class="meta">Next: ${(() => { const n = dueDates(m, todayDs(), 2).filter((d) => !isTaken(m, d))[0]; return n ? relDay(n) : '—'; })()}</div></div>
      <span class="chev" aria-hidden="true">›</span>
    </button>`).join('') +
    `<button class="primary block" data-act="add">+ Add medicine</button>`;
}

function renderStock() {
  if (!state.meds.length) return emptyState();
  return state.meds.map((m) => {
    const f = forecast(m);
    const unit = esc(m.unit || 'units');
    let status;
    if (!f.runOut) status = Number(m.perDose) > 0 ? '<span class="pill ok">Plenty</span>' : '';
    else if (f.level === 'bad') status = `<span class="pill bad">Order now</span>`;
    else if (f.level === 'warn') status = `<span class="pill warn">Order by ${fmtDate(f.orderBy)}</span>`;
    else status = `<span class="pill ok">Order by ${fmtDate(f.orderBy)}</span>`;
    const daysLeft = f.runOut ? daysBetween(todayDs(), f.runOut) : null;
    const pct = daysLeft === null ? 100 : Math.max(4, Math.min(100, (daysLeft / 60) * 100));
    const detail = f.runOut && f.dosesLeft === 0
      ? `None in stock · next needed ${fmtDate(f.runOut)}`
      : f.runOut
      ? `${f.dosesLeft} dose${f.dosesLeft === 1 ? '' : 's'} left · runs out ${fmtDate(f.runOut)}`
      : (Number(m.perDose) > 0 ? `${f.dosesLeft} doses left` : 'Not tracking stock');
    return `<div class="card stockrow">
      <div><div class="name"><strong>${esc(m.name)}</strong></div>
        <div class="meta">${detail}</div><div>${status}</div></div>
      <div class="qty">${round(m.stock)}<small>${unit}</small></div>
      <div class="bar ${f.level}"><i style="width:${pct}%"></i></div>
      <div class="btns">
        <button class="primary small" data-act="received" data-id="${m.id}">+ Order arrived</button>
        <button class="small" data-act="count" data-id="${m.id}">Correct count</button>
      </div></div>`;
  }).join('') + `<p class="hint">“Order by” leaves each medicine’s “order ahead” days before it runs out. Taking a dose subtracts from stock automatically.</p>`;
}

function renderMore() {
  return `
    <h2 class="section">Reminders on her phone</h2>
    <div class="card">
      <p style="margin-top:0">Adds every dose to her Google Calendar with an alarm, so the phone rings even when this app is closed. Also adds a reminder on each “order by” date.</p>
      <button class="primary block" data-act="ics">Download calendar reminders</button>
      <ol class="steps hint">
        <li>On a computer, open <b>calendar.google.com</b> signed in as her. Create a new calendar called <b>Medicines</b>.</li>
        <li>In that calendar’s settings, set <b>Event notifications</b> to “0 minutes before” and <b>All-day event notifications</b> to “On the day at 9am”. (Google ignores the alarms inside imported files and uses these instead.)</li>
        <li>⚙️ Settings → <b>Import & export</b> → choose the downloaded file and the Medicines calendar. It appears on her phone within a minute.</li>
        <li>For the injection, add an extra “2 weeks before” notification on that event so there’s time to book it.</li>
        <li>After changing a schedule or receiving an order, delete the Medicines calendar and repeat (order dates move).</li>
      </ol>
    </div>

    <h2 class="section">Backup</h2>
    <div class="card">
      <p style="margin-top:0">Everything is stored only on this phone. Save a backup now and then.</p>
      <div class="actions" style="margin-top:0;flex-wrap:wrap">
        <button data-act="export">Save backup file</button>
        <button data-act="import">Restore from backup</button>
      </div>
    </div>

    <h2 class="section">Install</h2>
    <div class="card hint" style="font-size:16px">
      In Chrome on Android: tap ⋮ → <b>Add to Home screen</b> (or <b>Install app</b>). It then opens like a normal app and works offline.
    </div>`;
}

// ---------- health diary ----------
const MOODS = ['😣', '😕', '😐', '🙂', '😄'];
const MOOD_WORDS = ['Very bad', 'Not good', 'Okay', 'Good', 'Very good'];
const SYMPTOMS = ['Tired', 'Nausea', 'Vomiting', 'Pain', 'Headache', 'Diarrhoea', 'Constipation', 'Mouth sores',
  'No appetite', 'Hot flushes', 'Joint aches', 'Poor sleep', 'Fever', 'Low mood', 'Rash'];

/** Doses due / taken / skipped on a day, only for days the app was tracking. */
function dayDoses(ds) {
  let due = 0, taken = 0, skipped = 0;
  for (const m of state.meds) {
    if (ds < (m.createdOn || m.schedule.start) || !isDue(m, ds)) continue;
    due++;
    if (isTaken(m, ds)) taken++;
    else if ((m.skipped || {})[ds]) skipped++;
  }
  return { due, taken, skipped };
}

function diaryEntry(ds) { return (state.diary ||= {})[ds] ||= { mood: null, symptoms: [], note: '' }; }
function cleanDiary(ds) {
  const e = state.diary[ds];
  if (e && e.mood == null && !e.symptoms.length && !e.note) delete state.diary[ds];
}

function renderDiary() {
  const today = todayDs();
  const e = state.diary?.[today] || { mood: null, symptoms: [], note: '' };
  let html = `<h2 class="section">How are you feeling today?</h2><div class="card">
    <div class="moods" role="group" aria-label="Mood">${MOODS.map((m, i) =>
      `<button class="mood ${e.mood === i ? 'on' : ''}" data-act="mood" data-v="${i}" aria-pressed="${e.mood === i}" aria-label="${MOOD_WORDS[i]}">${m}</button>`).join('')}</div>
    <p class="hint" style="margin-top:12px">Any side effects today? Tap all that apply.</p>
    <div class="chips">${SYMPTOMS.map((sy) =>
      `<button class="chip ${e.symptoms.includes(sy) ? 'on' : ''}" data-act="symptom" data-v="${esc(sy)}" aria-pressed="${e.symptoms.includes(sy)}">${esc(sy)}</button>`).join('')}</div>
    <label>Notes for the doctor
      <textarea id="diaryNote" rows="3" placeholder="e.g. temperature 37.9 in the evening, nausea after dinner…">${esc(e.note)}</textarea>
    </label></div>`;

  html += `<button class="primary block" data-act="report">📄 Report for the doctor</button>`;

  html += `<h2 class="section">Last 14 days</h2><div class="card">`;
  for (let i = 0; i < 14; i++) {
    const ds = addDays(today, -i);
    const d = dayDoses(ds);
    const de = state.diary?.[ds];
    const doses = d.due ? `${d.taken}/${d.due} doses` : 'no doses';
    const pill = !d.due ? '' : d.taken === d.due ? 'ok' : i === 0 ? '' : 'warn';
    html += `<div class="upcoming"><span><b>${i === 0 ? 'Today' : fmtDate(ds)}</b>
      ${de?.mood != null ? ` ${MOODS[de.mood]}` : ''}
      ${de?.symptoms?.length ? `<br><span class="meta">${de.symptoms.map(esc).join(', ')}</span>` : ''}
      ${de?.note ? `<br><span class="meta">“${esc(de.note)}”</span>` : ''}</span>
      <span class="when"><span class="pill ${pill}">${doses}</span></span></div>`;
  }
  return html + '</div>';
}

function openReport() {
  const today = todayDs();
  const from = addDays(today, -29);
  let due = 0, taken = 0, skipped = 0;
  const rows = [];
  const symptomCount = {};
  for (let i = 29; i >= 0; i--) {
    const ds = addDays(today, -i);
    const d = dayDoses(ds);
    // Today's doses only count once taken or skipped — the day isn't over yet.
    due += ds === today ? d.taken + d.skipped : d.due; taken += d.taken; skipped += d.skipped;
    const de = state.diary?.[ds];
    (de?.symptoms || []).forEach((sy) => { symptomCount[sy] = (symptomCount[sy] || 0) + 1; });
    const missedNames = ds === today ? [] : state.meds.filter((m) => !(m.skipped || {})[ds] && ds >= (m.createdOn || m.schedule.start) && isDue(m, ds) && !isTaken(m, ds)).map((m) => m.name);
    if (de || missedNames.length) {
      rows.push(`<tr><td>${fmtDate(ds)}</td><td>${de?.mood != null ? MOOD_WORDS[de.mood] : ''}</td>
        <td>${(de?.symptoms || []).map(esc).join(', ')}</td><td>${esc(de?.note || '')}</td>
        <td>${missedNames.map(esc).join(', ')}</td></tr>`);
    }
  }
  const pct = due ? Math.round((taken / due) * 100) : null;
  const meds = state.meds.map((m) => `<tr><td><b>${esc(m.name)}</b></td><td>${esc(m.dose)}</td><td>${scheduleText(m)}</td></tr>`).join('');
  const sym = Object.entries(symptomCount).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${esc(k)} (${v} day${v > 1 ? 's' : ''})`).join(', ') || 'None recorded';
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Medication report ${fmtDate(from, { day: 'numeric', month: 'short' })} – ${fmtDate(today, { day: 'numeric', month: 'short', year: 'numeric' })}</title>
    <style>body{font:14px/1.45 system-ui,sans-serif;color:#111;margin:24px;max-width:820px}h1{font-size:22px;margin:0}
    h2{font-size:16px;margin:22px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px}table{border-collapse:collapse;width:100%}
    td,th{border-bottom:1px solid #e3e3e3;padding:5px 6px;text-align:left;vertical-align:top}th{font-size:12px;color:#555}
    .big{font-size:28px;font-weight:700}.btn{margin:16px 0;padding:10px 16px;font:inherit;border:0;border-radius:10px;background:#2f6f62;color:#fff}
    @media print{.btn{display:none}body{margin:0}}</style></head><body>
    <button class="btn" onclick="print()">Print / Save as PDF</button>
    <h1>Medication &amp; symptom report</h1>
    <div>${fmtDate(from, { day: 'numeric', month: 'long', year: 'numeric' })} – ${fmtDate(today, { day: 'numeric', month: 'long', year: 'numeric' })}</div>
    <h2>Current medicines</h2><table>${meds || '<tr><td>None</td></tr>'}</table>
    <h2>Doses</h2><div><span class="big">${pct == null ? '—' : pct + '%'}</span> taken
      (${taken} of ${due} scheduled doses${skipped ? `, ${skipped} skipped on purpose` : ''})</div>
    <h2>Side effects</h2><div>${sym}</div>
    <h2>Day by day</h2>${rows.length ? `<table><tr><th>Date</th><th>Feeling</th><th>Side effects</th><th>Notes</th><th>Not taken</th></tr>${rows.join('')}</table>` : '<div>No entries.</div>'}
    <p style="color:#777;font-size:12px;margin-top:24px">Created ${new Date().toLocaleString()} with My Medicines.</p></body></html>`;
  const w = window.open('', '_blank');
  if (!w) return download(`medication-report-${today}.html`, html, 'text/html');
  w.document.write(html);
  w.document.close();
}

// ---------- toast ----------
let toastTimer;
function toast(msg, actionLabel, action) {
  const el = document.getElementById('toast');
  el.innerHTML = `<span>${esc(msg)}</span>${actionLabel ? `<button type="button">${esc(actionLabel)}</button>` : ''}`;
  el.hidden = false;
  if (actionLabel) el.querySelector('button').onclick = () => { el.hidden = true; action(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

// ---------- medicine form ----------
const medDialog = document.getElementById('medDialog');
const medForm = document.getElementById('medForm');
let editingId = null;

function syncFormType() {
  const type = medForm.type.value;
  medForm.querySelector('.when-cycle').hidden = type !== 'cycle';
  medForm.querySelector('.when-months').hidden = type !== 'months';
  medForm.time.closest('label').hidden = false;
  document.getElementById('startLabel').textContent =
    type === 'daily' ? 'Start date' : type === 'cycle' ? 'Date of the first dose of a cycle' : 'Date of the last (or next) injection';
  document.getElementById('startHint').textContent =
    type === 'cycle' ? 'Pick the first day of the “on” weeks. Doses repeat on that weekday.' :
    type === 'months' ? 'Future injections are counted from this date.' : '';
}
medForm.addEventListener('change', (e) => {
  if (e.target.name !== 'type') return;
  syncFormType();
  const unit = medForm.elements.unit;
  if (e.target.value === 'months' && unit.value === 'tablets') unit.value = 'injections';
  if (e.target.value !== 'months' && unit.value === 'injections') unit.value = 'tablets';
});

function openMedForm(med) {
  editingId = med ? med.id : null;
  medForm.reset();
  document.getElementById('medFormTitle').textContent = med ? 'Edit medicine' : 'Add medicine';
  document.getElementById('deleteMed').hidden = !med;
  const s = med ? med.schedule : { type: 'daily', start: todayDs(), onWeeks: 3, offWeeks: 1, months: 6 };
  const f = medForm.elements;
  f.name.value = med?.name ?? '';
  f.dose.value = med?.dose ?? '';
  f.time.value = med?.time ?? '09:00';
  medForm.querySelector(`input[name=type][value=${s.type}]`).checked = true;
  f.onWeeks.value = s.onWeeks ?? 3;
  f.offWeeks.value = s.offWeeks ?? 1;
  f.months.value = s.months ?? 6;
  f.start.value = s.start;
  f.perDose.value = med?.perDose ?? 1;
  f.unit.value = med?.unit ?? 'tablets';
  f.stock.value = med?.stock ?? 0;
  f.leadDays.value = med?.leadDays ?? 10;
  f.notes.value = med?.notes ?? '';
  syncFormType();
  medDialog.showModal();
}

medForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = medForm.elements;
  const type = medForm.type.value;
  const num = (v, d) => (v === '' || isNaN(Number(v)) ? d : Number(v));
  const data = {
    name: f.name.value.trim(),
    dose: f.dose.value.trim(),
    time: f.time.value || '09:00',
    schedule: {
      type,
      start: f.start.value || todayDs(),
      onWeeks: Math.max(1, num(f.onWeeks.value, 3)),
      offWeeks: Math.max(0, num(f.offWeeks.value, 1)),
      months: Math.max(1, num(f.months.value, 6)),
    },
    perDose: Math.max(0, num(f.perDose.value, 1)),
    unit: f.unit.value.trim() || 'units',
    stock: Math.max(0, num(f.stock.value, 0)),
    leadDays: Math.max(0, num(f.leadDays.value, 10)),
    notes: f.notes.value.trim(),
  };
  if (!data.name) return;
  if (editingId) {
    Object.assign(state.meds.find((m) => m.id === editingId), data);
  } else {
    state.meds.push({ id: uid(), createdOn: todayDs(), skipped: {}, ...data });
  }
  save();
  medDialog.close();
  render();
  toast('Saved');
});
document.getElementById('cancelMed').onclick = () => medDialog.close();
document.getElementById('deleteMed').onclick = () => {
  const med = state.meds.find((m) => m.id === editingId);
  if (!med || !confirm(`Delete ${med.name}? Its history will be removed too.`)) return;
  state.meds = state.meds.filter((m) => m.id !== editingId);
  for (const k of Object.keys(state.log)) if (k.startsWith(editingId + '|')) delete state.log[k];
  save();
  medDialog.close();
  render();
};

// ---------- quantity dialog ----------
const qtyDialog = document.getElementById('qtyDialog');
const qtyForm = document.getElementById('qtyForm');
let qtyCtx = null;
function openQty(med, mode) {
  qtyCtx = { id: med.id, mode };
  qtyForm.reset();
  document.getElementById('qtyTitle').textContent = mode === 'received' ? `Order arrived: ${med.name}` : `Correct count: ${med.name}`;
  document.getElementById('qtyLabel').textContent = mode === 'received' ? `How many ${med.unit} arrived?` : `How many ${med.unit} are on hand right now?`;
  document.getElementById('qtyHint').textContent = `Currently ${round(med.stock)} ${med.unit}.`;
  qtyDialog.showModal();
  qtyForm.qty.focus();
}
qtyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const med = state.meds.find((m) => m.id === qtyCtx?.id);
  const n = Number(qtyForm.qty.value);
  if (!med || isNaN(n) || n < 0) return;
  med.stock = round(qtyCtx.mode === 'received' ? med.stock + n : n);
  save();
  qtyDialog.close();
  render();
  toast(`${med.name}: ${med.stock} ${med.unit} on hand`);
});
document.getElementById('cancelQty').onclick = () => qtyDialog.close();

// ---------- calendar export (.ics) ----------
function icsEscape(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n'); }
function icsFold(line) {
  const chars = Array.from(line); // keep emoji intact
  const out = [];
  while (chars.length > 60) out.push(chars.splice(0, 60).join(''));
  out.push(chars.join(''));
  return out.join('\r\n ');
}
const icsDate = (ds) => ds.replace(/-/g, '');
const icsDateTime = (ds, hhmm) => `${icsDate(ds)}T${hhmm.replace(':', '')}00`;
function icsEndTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const t = Math.min(h * 60 + m + 15, 23 * 60 + 59);
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

function buildIcs() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//My Medicines//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Medicines'];
  const alarm = (trigger, text) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(text)}`, `TRIGGER:${trigger}`, 'END:VALARM'];
  const event = ({ uidPart, start, time, rrule, summary, desc, alarms, allDay }) => {
    const ev = ['BEGIN:VEVENT', `UID:${uidPart}@my-medicines`, `DTSTAMP:${stamp}`];
    if (allDay) ev.push(`DTSTART;VALUE=DATE:${icsDate(start)}`, `DTEND;VALUE=DATE:${icsDate(addDays(start, 1))}`);
    else ev.push(`DTSTART:${icsDateTime(start, time)}`, `DTEND:${icsDateTime(start, icsEndTime(time))}`);
    if (rrule) ev.push(`RRULE:${rrule}`);
    ev.push(`SUMMARY:${icsEscape(summary)}`);
    if (desc) ev.push(`DESCRIPTION:${icsEscape(desc)}`);
    for (const a of alarms) ev.push(...a);
    ev.push('END:VEVENT');
    lines.push(...ev);
  };

  for (const m of state.meds) {
    const s = m.schedule;
    const label = `💊 ${m.name}${m.dose ? ` (${m.dose})` : ''}`;
    const desc = [m.notes, 'Mark it as taken in the My Medicines app.'].filter(Boolean).join('\n');
    const now = alarm('PT0M', label);
    if (s.type === 'daily') {
      event({ uidPart: `${m.id}-daily`, start: s.start, time: m.time, rrule: 'FREQ=DAILY', summary: label, desc, alarms: [now] });
    } else if (s.type === 'cycle') {
      // One weekly series per "on" week, each repeating every (on + off) weeks.
      const cycle = s.onWeeks + s.offWeeks;
      for (let k = 0; k < s.onWeeks; k++) {
        event({ uidPart: `${m.id}-w${k}`, start: addDays(s.start, 7 * k), time: m.time,
          rrule: `FREQ=WEEKLY;INTERVAL=${cycle}`, summary: label, desc, alarms: [now] });
      }
    } else if (s.type === 'months') {
      event({ uidPart: `${m.id}-months`, start: s.start, time: m.time, rrule: `FREQ=MONTHLY;INTERVAL=${s.months}`,
        summary: `💉 ${m.name}${/inject/i.test(m.name) ? '' : ' injection'}`, desc: [m.notes, 'Book the appointment if not done yet.'].filter(Boolean).join('\n'),
        alarms: [alarm('-P14D', `${m.name} due in 2 weeks`), alarm('-P1D', `${m.name} due tomorrow`), now] });
    }
    const f = forecast(m);
    if (f.orderBy) {
      const when = daysBetween(todayDs(), f.orderBy) < 0 ? todayDs() : f.orderBy;
      event({ uidPart: `${m.id}-order-${f.orderBy}`, start: when, allDay: true,
        summary: `🛒 Order ${m.name}`, desc: `Stock runs out around ${fmtDate(f.runOut)}.`,
        alarms: [alarm('PT9H', `Order ${m.name} today`)] });
    }
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------- backup ----------
function exportBackup() {
  download(`medicines-backup-${todayDs()}.json`, JSON.stringify(state, null, 2), 'application/json');
}
function importBackup() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
  input.onchange = async () => {
    try {
      const data = JSON.parse(await input.files[0].text());
      if (!Array.isArray(data.meds)) throw new Error('not a backup');
      if (!confirm(`Replace current data with this backup (${data.meds.length} medicines)?`)) return;
      state = { log: {}, diary: {}, ...data };
      save();
      render();
      toast('Backup restored');
    } catch {
      alert('That file is not a My Medicines backup.');
    }
  };
  input.click();
}

// ---------- events ----------
document.querySelector('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  tab = b.dataset.tab;
  render();
  window.scrollTo(0, 0);
});
view.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const med = state.meds.find((m) => m.id === b.dataset.id);
  switch (b.dataset.act) {
    case 'add': return openMedForm(null);
    case 'edit': return openMedForm(med);
    case 'take': return takeDose(b.dataset.id, b.dataset.ds);
    case 'undo': return undoDose(b.dataset.id, b.dataset.ds);
    case 'skip':
      med.skipped = { ...(med.skipped || {}), [b.dataset.ds]: true };
      save(); return render();
    case 'received': return openQty(med, 'received');
    case 'count': return openQty(med, 'count');
    case 'ics':
      if (!state.meds.length) return toast('Add a medicine first');
      download('medicine-reminders.ics', buildIcs(), 'text/calendar');
      return toast('Calendar file downloaded');
    case 'mood': {
      const e = diaryEntry(todayDs());
      const v = Number(b.dataset.v);
      e.mood = e.mood === v ? null : v;
      cleanDiary(todayDs()); save(); return render();
    }
    case 'symptom': {
      const e = diaryEntry(todayDs());
      const v = b.dataset.v;
      e.symptoms = e.symptoms.includes(v) ? e.symptoms.filter((x) => x !== v) : [...e.symptoms, v];
      cleanDiary(todayDs()); save(); return render();
    }
    case 'report': return openReport();
    case 'export': return exportBackup();
    case 'import': return importBackup();
  }
});

// Diary note saves as she types.
view.addEventListener('input', (e) => {
  if (e.target.id !== 'diaryNote') return;
  diaryEntry(todayDs()).note = e.target.value.trim();
  cleanDiary(todayDs());
  save();
});

// Re-render when the day changes or the app comes back to the front.
let lastDay = todayDs();
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
setInterval(() => { if (todayDs() !== lastDay) { lastDay = todayDs(); render(); } }, 60000);

// Ask the browser not to clear our data, and enable offline use.
if (navigator.storage?.persist) navigator.storage.persist();
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js');
}

render();
