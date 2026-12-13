'use strict';

const $ = (id) => document.getElementById(id);

/** Tiny element builder: h('td', { className: 'x', onclick }, 'text', child) */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v !== undefined && v !== null && v !== false) el[k] = v;
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.replace('/login?next=/admin'); throw new Error('Please log in'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

function showMessage(el, text, kind = 'error') {
  el.textContent = text;
  el.className = `message ${kind}`;
  el.hidden = !text;
}
const flash = (text, kind) => showMessage($('global-msg'), text, kind);

/** Run an action; report errors in the global message bar. */
async function act(fn) {
  try { await fn(); } catch (err) { if (err.message !== 'Please log in') flash(err.message); }
}

let state = { sports: [], emailConfigured: false, today: '' };

// ---------- auth ----------
$('logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.replace('/login');
});

async function start() {
  const me = await api('/api/admin/me');
  state.emailConfigured = me.emailConfigured;
  state.today = me.today;
  state.user = me.user;
  $('whoami').textContent = `Logged in as ${me.user.name || me.user.email} (${me.user.role})`;
  $('nav-users').hidden = me.user.role !== 'admin';
  if (!$('signin-date').value) $('signin-date').value = me.today;
  await loadSports();
  await showView(currentView);
}

// ---------- views ----------
let currentView = 'today';
const loaders = {
  today: () => Promise.all([loadPreview(), loadSignIns()]),
  sports: () => Promise.all([loadSports().then(renderSports), loadSeasonDates()]),
  students: () => loadSports().then(loadStudents),
  history: loadHistory,
  bests: () => loadSports().then(loadBests),
  users: loadUsers,
  workouts: loadPrograms,
  account: async () => {},
};

async function showView(view) {
  currentView = view;
  document.querySelectorAll('.nav button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== view; });
  flash('');
  await act(loaders[view]);
}
document.querySelectorAll('.nav button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

async function loadSports() {
  state.sports = (await api('/api/admin/sports')).sports;
}

/** A compact "pick several sports" control: shows the chosen names; tap to open checkboxes. */
function sportPicker(selectedIds) {
  const chosen = new Set(selectedIds);
  const summary = h('summary', {});
  const update = () => {
    const names = state.sports.filter((sp) => chosen.has(sp.id)).map((sp) => sp.name);
    summary.textContent = names.length ? names.join(', ') : 'Choose sports…';
  };
  const list = h('div', { className: 'picker-list' }, state.sports.map((sp) => h('label', { className: 'picker-option' },
    h('input', {
      type: 'checkbox', checked: chosen.has(sp.id),
      onchange: (e) => { if (e.target.checked) chosen.add(sp.id); else chosen.delete(sp.id); update(); },
    }), sp.name)));
  update();
  return { el: h('details', { className: 'sport-picker' }, summary, list), value: () => [...chosen] };
}

// ---------- notify ----------
async function loadPreview() {
  const { groups, emailConfigured } = await api('/api/admin/notify/preview');
  const box = $('notify-preview');
  box.replaceChildren();
  $('notify-btn').disabled = !groups.length;

  if (!emailConfigured) {
    showMessage($('notify-msg'), 'Email is not set up yet. You can see what would be sent below, but nothing will go out until SMTP settings are added (see README).', 'warn');
  } else if (!$('notify-msg').classList.contains('ok')) {
    showMessage($('notify-msg'), '');
  }

  if (!groups.length) {
    box.append(h('p', { className: 'muted' }, 'No new sign-ins to report. Coaches are up to date.'));
    return;
  }
  for (const g of groups) {
    const withEmail = g.coaches.filter((c) => c.email);
    const noEmail = g.coaches.filter((c) => !c.email);
    const coaches = withEmail.length
      ? withEmail.map((c) => (c.name ? `${c.name} <${c.email}>` : c.email)).join(', ')
      : null;
    box.append(h('div', { className: 'notify-group' },
      h('h3', {}, h('span', {}, g.sportName), h('span', { className: 'pill' }, `${g.signIns.length} sign-in${g.signIns.length === 1 ? '' : 's'}`)),
      coaches
        ? h('div', { className: 'small' }, h('span', { className: 'muted' }, 'To: '), coaches)
        : h('div', { className: 'small', style: 'color:var(--warn)' }, !g.sportId
          ? 'These sign-ins have no sport, so there is no one to email.'
          : g.coaches.length
            ? 'No coach email addresses on file for this sport. Add one under Sports, Seasons & Coaches.'
            : 'No coaches on file for this sport. Add one under Sports, Seasons & Coaches.'),
      coaches && noEmail.length
        ? h('div', { className: 'small', style: 'color:var(--warn)' }, `Not emailed (no address on file): ${noEmail.map((c) => c.name).join(', ')}`)
        : null,
      h('details', {}, h('summary', {}, 'Preview email'),
        h('p', { className: 'small' }, h('strong', {}, 'Subject: '), g.email.subject),
        h('pre', { className: 'email' }, g.email.text)),
    ));
  }
}

$('notify-btn').addEventListener('click', () => act(async () => {
  const btn = $('notify-btn');
  if (!state.emailConfigured) {
    showMessage($('notify-msg'), 'Email is not set up yet, so nothing can be sent. Add SMTP settings (see README) and restart the app.', 'warn');
    return;
  }
  if (!confirm('Send sign-in emails to coaches now?')) return;
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
    const { results } = await api('/api/admin/notify', { method: 'POST' });
    const sent = results.filter((r) => r.status === 'sent');
    const lines = results.map((r) => (r.status === 'sent'
      ? `✓ ${r.sportName}: ${r.count} sign-in${r.count === 1 ? '' : 's'} sent to ${r.to.join(', ')}`
      : `✗ ${r.sportName}: ${r.reason}`));
    const kind = sent.length === results.length ? 'ok' : sent.length ? 'warn' : 'error';
    showMessage($('notify-msg'), results.length ? lines.join('\n') : 'Nothing to send.', kind);
    $('notify-msg').style.whiteSpace = 'pre-line';
  } finally {
    btn.textContent = 'Notify Coaches';
    await Promise.all([loadPreview(), loadSignIns()]);
  }
}));

// ---------- sign-ins ----------
async function loadSignIns() {
  const date = $('signin-date').value || state.today;
  const { signIns } = await api(`/api/admin/signins?date=${date}`);
  const body = $('signin-rows');
  body.replaceChildren();
  if (!signIns.length) {
    body.append(h('tr', {}, h('td', { colSpan: 5, className: 'muted' }, 'No sign-ins on this day.')));
    return;
  }
  for (const s of signIns) {
    body.append(h('tr', {},
      h('td', {}, s.time),
      h('td', {}, s.name),
      h('td', {}, s.sportName || '—'),
      h('td', {}, h('span', { className: `pill ${s.notified ? 'ok' : 'warn'}` }, s.notified ? 'Notified' : 'Pending')),
      h('td', { className: 'actions' }, h('button', {
        className: 'link danger',
        onclick: () => act(async () => {
          if (!confirm(`Remove ${s.name}'s sign-in at ${s.time}?`)) return;
          await api(`/api/admin/signins/${s.id}`, { method: 'DELETE' });
          await Promise.all([loadSignIns(), loadPreview()]);
        }),
      }, 'Remove')),
    ));
  }
}
$('signin-date').addEventListener('change', () => act(loadSignIns));

// ---------- sports, seasons, coaches ----------
$('add-sport-form').addEventListener('submit', (e) => act(async () => {
  e.preventDefault();
  await api('/api/admin/sports', { method: 'POST', body: { name: $('new-sport').value } });
  $('new-sport').value = '';
  await loadSports();
  renderSports();
}));

// Which sport entries are expanded (remembered on this device).
const expandedSports = new Set((() => {
  try { return JSON.parse(localStorage.getItem('wr-expanded-sports') || '[]'); } catch { return []; }
})());
function saveExpanded() {
  try { localStorage.setItem('wr-expanded-sports', JSON.stringify([...expandedSports])); } catch { /* ignore */ }
}

const SEASON_KEYS = ['fall', 'winter', 'spring'];
const SEASON_NAMES = { fall: 'Fall', winter: 'Winter', spring: 'Spring' };

// ---------- school season dates ----------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function monthDayPicker(id, value, label) {
  const [m, d] = value.split('-').map(Number);
  const month = h('select', { id: `${id}-m`, ariaLabel: `${label} month` });
  MONTHS.forEach((name, i) => month.append(new Option(name, String(i + 1).padStart(2, '0'), false, i + 1 === m)));
  const day = h('input', { id: `${id}-d`, type: 'number', min: 1, max: 31, value: d, inputMode: 'numeric', ariaLabel: `${label} day` });
  return { el: h('span', { className: 'month-day' }, month, day), value: () => `${month.value}-${String(day.value).padStart(2, '0')}` };
}

async function loadSeasonDates() {
  const { ranges, currentSeasons } = await api('/api/admin/season-dates');
  const box = $('season-dates');
  const pickers = {};
  box.replaceChildren(...SEASON_KEYS.map((key) => {
    const start = monthDayPicker(`sd-${key}-start`, ranges[key].start, `${SEASON_NAMES[key]} start`);
    const end = monthDayPicker(`sd-${key}-end`, ranges[key].end, `${SEASON_NAMES[key]} end`);
    pickers[key] = { start, end };
    return h('div', { className: 'season-date-row' },
      h('strong', {}, SEASON_NAMES[key], currentSeasons.includes(key) ? h('span', { className: 'pill ok', style: 'margin-left:6px' }, 'Now') : null),
      start.el, h('span', { className: 'muted' }, 'to'), end.el);
  }));
  $('season-dates-save').onclick = () => act(async () => {
    const body = { ranges: Object.fromEntries(SEASON_KEYS.map((k) => [k, { start: pickers[k].start.value(), end: pickers[k].end.value() }])) };
    await api('/api/admin/season-dates', { method: 'PUT', body });
    flash('Season dates saved.', 'ok');
    await loadSeasonDates();
    await loadSports();
    renderSports();
  });
}

const fmtDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function renderSports() {
  const list = $('sports-list');
  list.replaceChildren();
  if (!state.sports.length) {
    list.append(h('p', { className: 'muted' }, 'No sports yet. Add your first one above.'));
    return;
  }
  const refresh = async () => { await loadSports(); renderSports(); };

  for (const sport of state.sports) {
    const coachName = h('input', { placeholder: 'Coach name' , maxLength: 80 });
    const coachEmail = h('input', { type: 'email', placeholder: 'coach@school.org (optional)' });

    const missingEmail = sport.coaches.filter((c) => !c.email).length;
    const coachCount = `${sport.coaches.length} coach${sport.coaches.length === 1 ? '' : 'es'}`
      + (missingEmail ? ` · ${missingEmail} need${missingEmail === 1 ? 's' : ''} email` : '');
    const details = h('details', {
      className: 'sport',
      open: expandedSports.has(sport.id),
      ontoggle: () => {
        if (details.open) expandedSports.add(sport.id); else expandedSports.delete(sport.id);
        saveExpanded();
      },
    },
      h('summary', { className: 'sport-head' },
        h('span', { className: 'chevron', ariaHidden: 'true' }),
        h('h3', {}, sport.name),
        h('span', { className: `pill ${sport.inSeason ? 'ok' : ''}` }, sport.inSeason ? 'In season' : 'Out of season'),
        h('span', { className: `pill ${sport.seasons.length ? '' : 'warn'}` },
          sport.seasons.length ? sport.seasons.map((x) => SEASON_NAMES[x]).join(' · ') : 'No season set'),
        h('span', { className: `pill ${sport.gender ? '' : 'warn'}` },
          sport.gender === 'boys' ? 'Boys' : sport.gender === 'girls' ? 'Girls' : 'Boys/Girls not set'),
        h('span', { className: 'spacer' }),
        h('span', { className: 'muted small' }, coachCount),
      ),
      h('div', { className: 'sport-actions' },
        // Boys/girls decides which Hall of Fame list this sport's students appear in.
        h('span', { className: 'muted small' }, 'Hall of Fame list:'),
        h('div', { className: 'segmented', role: 'radiogroup', ariaLabel: `${sport.name}: boys or girls` },
          ['boys', 'girls'].map((g) => h('button', {
            type: 'button', role: 'radio', ariaChecked: String(sport.gender === g),
            onclick: () => act(async () => {
              await api(`/api/admin/sports/${sport.id}/gender`, { method: 'PUT', body: { gender: g } });
              await refresh();
            }),
          }, g === 'boys' ? 'Boys' : 'Girls'))),
        h('span', { className: 'spacer' }),
        h('button', {
          className: 'link',
          onclick: () => act(async () => {
            const name = prompt('Rename sport', sport.name);
            if (!name || name === sport.name) return;
            await api(`/api/admin/sports/${sport.id}`, { method: 'PUT', body: { name } });
            await refresh();
          }),
        }, 'Rename'),
        h('button', {
          className: 'link danger',
          onclick: () => act(async () => {
            if (!confirm(`Delete ${sport.name}? Its seasons and coaches are removed too. Students keep their records but lose this sport.`)) return;
            await api(`/api/admin/sports/${sport.id}`, { method: 'DELETE' });
            await refresh();
          }),
        }, 'Delete'),
      ),

      h('div', { className: 'sub' }, 'Seasons'),
      // Fall / Winter / Spring: any combination (e.g. Cheerleading is Fall and Winter).
      h('div', { className: 'segmented', role: 'group', ariaLabel: `${sport.name} seasons` },
        SEASON_KEYS.map((key) => h('button', {
          type: 'button', ariaPressed: String(sport.seasons.includes(key)),
          onclick: () => act(async () => {
            const next = sport.seasons.includes(key) ? sport.seasons.filter((x) => x !== key) : [...sport.seasons, key];
            await api(`/api/admin/sports/${sport.id}/seasons`, { method: 'PUT', body: { seasons: next } });
            await refresh();
          }),
        }, SEASON_NAMES[key]))),

      h('div', { className: 'sub' }, 'Coaches'),
      sport.coaches.length
        ? h('ul', { className: 'list' }, sport.coaches.map((c) => h('li', {},
          h('span', {},
            c.name ? h('strong', {}, `${c.name} `) : null,
            c.email ? h('span', { className: 'muted' }, c.email) : h('span', { className: 'pill warn' }, 'No email')),
          h('span', {},
            h('button', { className: 'link', onclick: () => act(async () => {
              const name = prompt('Coach name', c.name);
              if (name === null) return;
              const email = prompt(`Email for ${name || 'this coach'}`, c.email);
              if (email === null) return;
              await api(`/api/admin/coaches/${c.id}`, { method: 'PUT', body: { name, email } });
              await refresh();
            }) }, c.email ? 'Edit' : 'Add Email'),
            h('button', { className: 'link danger', onclick: () => act(async () => {
              if (!confirm(`Remove ${c.name || c.email}?`)) return;
              await api(`/api/admin/coaches/${c.id}`, { method: 'DELETE' });
              await refresh();
            }) }, 'Remove')),
        )))
        : h('p', { className: 'muted small' }, 'No coaches yet. Add one so they get sign-in emails.'),
      h('form', {
        className: 'inline-form',
        onsubmit: (e) => act(async () => {
          e.preventDefault();
          await api(`/api/admin/sports/${sport.id}/coaches`, {
            method: 'POST', body: { name: coachName.value, email: coachEmail.value },
          });
          await refresh();
        }),
      }, coachName, coachEmail, h('button', { type: 'submit' }, 'Add Coach')),
    );
    list.append(details);
  }
}

// ---------- students ----------
let students = [];
async function loadStudents() {
  students = (await api('/api/admin/students')).students;
  renderStudents();
}

function renderStudents() {
  const q = $('student-filter').value.trim().toLowerCase();
  const body = $('student-rows');
  body.replaceChildren();
  const shown = students.filter((s) => `${s.firstName} ${s.lastName}`.toLowerCase().includes(q));
  if (!shown.length) {
    body.append(h('tr', {}, h('td', { colSpan: 7, className: 'muted' }, students.length ? 'No matches.' : 'No students have signed up yet.')));
    return;
  }
  for (const s of shown) {
    const first = h('input', { value: s.firstName, maxLength: 50 });
    const last = h('input', { value: s.lastName, maxLength: 50 });
    const sport = sportPicker(s.sportIds || []);
    body.append(h('tr', {},
      h('td', {}, first), h('td', {}, last), h('td', {}, sport.el),
      h('td', {}, String(s.signInCount)),
      h('td', { className: 'small' }, s.lastSignIn || '—'),
      h('td', { className: 'small' }, s.workout || '—'),
      h('td', { className: 'actions' },
        h('a', { className: 'link', href: `/admin/students/${s.id}/workouts`, title: 'Enter workouts from their printout' }, 'Enter Workouts'),
        h('button', { className: 'link', title: "Open this student's workout page", onclick: () => act(async () => {
          // Open the window first so iPad Safari doesn't block it as a pop-up.
          const win = window.open('', '_blank');
          const { url } = await api(`/api/admin/students/${s.id}/workout-link`, { method: 'POST', body: {} });
          if (win) win.location = url; else location.href = url;
        }) }, 'Workouts'),
        h('button', { className: 'link', title: 'Make a new workout link; the old QR link stops working', onclick: () => act(async () => {
          if (!confirm(`Make a new workout link for ${s.firstName}? Their old link stops working. They'll get the new one next time they sign in.`)) return;
          await api(`/api/admin/students/${s.id}/workout-link`, { method: 'POST', body: { reset: true } });
          flash(`New workout link made for ${s.firstName} ${s.lastName}.`, 'ok');
        }) }, 'New Link'),
        h('button', { className: 'link', onclick: () => act(async () => {
          await api(`/api/admin/students/${s.id}`, {
            method: 'PUT', body: { firstName: first.value, lastName: last.value, sportIds: sport.value() },
          });
          flash(`Saved ${first.value} ${last.value}.`, 'ok');
          await loadStudents();
        }) }, 'Save'),
        h('button', { className: 'link danger', onclick: () => act(async () => {
          if (!confirm(`Delete ${s.firstName} ${s.lastName} and all of their sign-ins?`)) return;
          await api(`/api/admin/students/${s.id}`, { method: 'DELETE' });
          await loadStudents();
        }) }, 'Delete')),
    ));
  }
}
$('student-filter').addEventListener('input', renderStudents);

// ---------- history ----------
async function loadHistory() {
  const { notifications } = await api('/api/admin/notifications');
  const body = $('history-rows');
  body.replaceChildren();
  if (!notifications.length) {
    body.append(h('tr', {}, h('td', { colSpan: 4, className: 'muted' }, 'No emails sent yet.')));
    return;
  }
  for (const n of notifications) {
    body.append(h('tr', {}, h('td', {}, n.when), h('td', {}, n.sportName), h('td', {}, String(n.count)), h('td', { className: 'small' }, n.recipients)));
  }
}

// ---------- import ----------
function importBody(dryRun) {
  return { text: $('import-text').value, dryRun };
}

function renderImportResult({ dryRun, warnings, sports }) {
  const box = $('import-result');
  box.replaceChildren();
  const added = (r) => r.sportAdded || r.seasonsAdded.length || r.coachesAdded.length || r.coachesUpdated.length;
  const changes = sports.filter(added);
  box.append(h('p', {}, h('strong', {}, dryRun
    ? (changes.length ? `Preview: ${changes.length} of ${sports.length} sports will change. Nothing has been saved yet.` : 'Everything in this list is already in the app. Nothing to import.')
    : `Imported. ${changes.length} of ${sports.length} sports changed.`)));
  for (const w of warnings) box.append(h('div', { className: 'small', style: 'color:var(--warn)' }, w));
  const rows = sports.map((r) => h('tr', {},
    h('td', {}, r.name, r.sportAdded ? h('span', { className: 'pill ok', style: 'margin-left:6px' }, 'New') : null),
    h('td', { className: 'small' }, r.seasonsAdded.join(', ') || '—'),
    h('td', { className: 'small' }, [...r.coachesAdded, ...r.coachesUpdated.map((n) => `${n} (email added)`)].join(', ') || '—'),
  ));
  box.append(h('div', { className: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Sport'), h('th', {}, dryRun ? 'Seasons to add' : 'Seasons added'), h('th', {}, dryRun ? 'Coaches to add' : 'Coaches added'))),
    h('tbody', {}, rows))));
  $('import-run').disabled = !(dryRun && changes.length);
}

$('import-preview').addEventListener('click', () => act(async () => {
  renderImportResult(await api('/api/admin/import', { method: 'POST', body: importBody(true) }));
}));
// Any change after a preview means it has to be previewed again.
$('import-card').addEventListener('input', () => { $('import-run').disabled = true; });
$('import-run').addEventListener('click', () => act(async () => {
  const result = await api('/api/admin/import', { method: 'POST', body: importBody(false) });
  renderImportResult(result);
  $('import-run').disabled = true;
  await loadSports();
  renderSports();
}));

// ---------- workout programs ----------
let teamPicker = null;
const teamsText = (p) => (p.teams.length ? p.teams.map((x) => x.name).join(', ') : 'Default (everyone)');

async function loadPrograms() {
  const { programs } = await api('/api/admin/programs');
  if (!state.sports.length) await loadSports();
  const box = $('active-programs');
  const active = programs.filter((p) => p.active).sort((a, b) => a.teams.length - b.teams.length);
  box.replaceChildren(...(active.length ? active.map(activeProgramCard)
    : [h('p', { className: 'muted' }, 'No program yet. Upload one below. Until then, students sign in without a workout.')]));
  if (!$('program-start').value) $('program-start').value = nextMonday();
  if (!teamPicker) {
    teamPicker = sportPicker([]);
    $('program-teams').replaceChildren(teamPicker.el);
  }

  const body = $('program-rows');
  body.replaceChildren();
  if (!programs.length) {
    body.append(h('tr', {}, h('td', { colSpan: 6, className: 'muted' }, 'No programs uploaded yet.')));
  }
  for (const p of programs) {
    body.append(h('tr', {},
      h('td', {}, p.name, p.active ? h('span', { className: 'pill ok', style: 'margin-left:6px' }, 'Active') : null),
      h('td', { className: 'small' }, teamsText(p)),
      h('td', {}, String(p.totalDays)),
      h('td', { className: 'small' }, p.uploaded),
      h('td', {}, String(p.students)),
      h('td', { className: 'actions' },
        h('button', { className: 'link', onclick: () => act(async () => {
          const { days } = await api(`/api/admin/programs/${p.id}/days`);
          renderProgramDays($('program-result'), days, [], `${p.name}: ${days.length} workouts`);
          $('program-save').disabled = true;
          $('program-result').scrollIntoView({ behavior: 'smooth' });
        }) }, 'View'),
        p.active ? null : h('button', { className: 'link', onclick: () => act(async () => {
          const startDate = prompt(`Make "${p.name}" active for ${teamsText(p)}. It replaces the active program for the same teams. Session start date (a Monday, YYYY-MM-DD):`, p.startDate || nextMonday());
          if (!startDate) return;
          await api(`/api/admin/programs/${p.id}/activate`, { method: 'POST', body: { startDate } });
          await loadPrograms();
        }) }, 'Make Active'),
        h('button', { className: 'link danger', onclick: () => act(async () => {
          if (!confirm(`Delete "${p.name}"? Students' logged workouts for this program are deleted too.`)) return;
          await api(`/api/admin/programs/${p.id}`, { method: 'DELETE' });
          await loadPrograms();
        }) }, 'Delete')),
    ));
  }
}

/** One active program: teams, dates, start date, and replacing its file with an edited version. */
function activeProgramCard(p) {
  const start = h('input', { type: 'date', value: p.startDate, ariaLabel: `${p.name} start date` });
  const file = h('input', { type: 'file', accept: '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document', ariaLabel: `Edited file for ${p.name}` });
  const result = h('div', { className: 'small' });
  const replaceBtn = h('button', { type: 'button', className: 'primary', disabled: true, onclick: () => onReplace() }, 'Replace');
  file.addEventListener('change', () => { replaceBtn.disabled = true; result.replaceChildren(); });
  return h('div', { className: 'sport program-card' },
    h('div', { className: 'sport-head', style: 'cursor:default' },
      h('h3', {}, p.name),
      h('span', { className: `pill ${p.teams.length ? '' : 'ok'}` }, teamsText(p)),
      h('span', { className: 'spacer' }),
      h('span', { className: 'muted small' }, `${fmtDay(p.startDate)} – ${fmtDay(p.endDate)} · ${p.students} student${p.students === 1 ? '' : 's'}`)),
    h('div', { className: 'filter-row' },
      h('div', { className: 'field' }, h('label', {}, 'Session start (Week 1 Monday)'), start),
      h('button', { type: 'button', onclick: () => act(async () => {
        if (!start.value) throw new Error('Please choose a start date');
        await api(`/api/admin/programs/${p.id}/start-date`, { method: 'PUT', body: { startDate: start.value } });
        flash(`${p.name}: start date changed. (It always starts on a Monday.)`, 'ok');
        await loadPrograms();
      }) }, 'Change Start Date'),
      p.teams.length ? h('button', { type: 'button', className: 'link danger', onclick: () => act(async () => {
        if (!confirm(`Stop using "${p.name}"? Its players go back to the default program.`)) return;
        await api(`/api/admin/programs/${p.id}/deactivate`, { method: 'POST' });
        await loadPrograms();
      }) }, 'Stop Using') : null),
    h('details', { className: 'replace-box' },
      h('summary', {}, 'Replace with Edited File'),
      h('p', { className: 'muted small' }, 'Upload an edited version of this program. The start date, teams and everything students have logged stay, so everyone stays on the same day of the calendar.'),
      h('div', { className: 'filter-row' },
        h('div', { className: 'field' }, file),
        h('button', { type: 'button', onclick: () => act(async () => {
          const f = file.files[0];
          if (!f) throw new Error('Please choose the edited PDF or Word file');
          const { days, warnings } = await uploadProgram('/api/admin/programs/preview', f);
          const same = days.length === p.totalDays;
          renderProgramDays(result, days, warnings, `Found ${days.length} days (now ${p.totalDays}).${same ? '' : ' The number of days changed: check that the weeks still line up.'} Nothing is saved until you tap Replace.`);
          replaceBtn.disabled = false;
        }) }, 'Preview'),
        replaceBtn),
      result));
  function onReplace() {
    return act(async () => {
      const f = file.files[0];
      if (!f) throw new Error('Please choose the edited PDF or Word file');
      if (!confirm(`Replace "${p.name}" with ${f.name}? Students keep their place and logged workouts.`)) return;
      replaceBtn.disabled = true;
      const r = await uploadProgram(`/api/admin/programs/${p.id}/replace?filename=${encodeURIComponent(f.name)}`, f);
      flash(`"${p.name}" updated from ${f.name} (${r.days} days). Everyone stays on the same day.`, 'ok');
      await loadPrograms();
    });
  }
}

function renderProgramDays(box, days, warnings, heading) {
  box.replaceChildren(h('p', {}, h('strong', {}, heading)));
  for (const w of warnings) box.append(h('div', { className: 'small', style: 'color:var(--warn)' }, w));
  for (const d of days) {
    box.append(h('details', { className: 'day-preview' },
      h('summary', {}, h('strong', {}, `Day ${d.dayNumber}`), ` · ${d.label}`, h('span', { className: 'muted small' }, ` · ${d.items.length} ${d.kind === 'weights' ? 'lifts' : 'drills'}`)),
      d.weekNote ? h('p', { className: 'muted small' }, d.weekNote) : null,
      h('ul', { className: 'list' }, d.items.map((it) => h('li', {},
        h('span', {}, it.code ? h('span', { className: 'muted' }, `${it.code} `) : null, it.priority ? h('strong', {}, `${it.name} ★`) : it.name),
        h('span', { className: 'muted' }, it.prescription || it.plan || '')))),
    ));
  }
}

function programFile() {
  const file = $('program-file').files[0];
  if (!file) throw new Error('Please choose a PDF or Word file first');
  return file;
}

async function uploadProgram(url, file) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.replace('/login?next=/admin'); throw new Error('Please log in'); }
  if (!res.ok) throw new Error(data.error || 'Upload failed');
  return data;
}

$('program-file').addEventListener('change', () => {
  const file = $('program-file').files[0];
  $('program-save').disabled = true;
  $('program-result').replaceChildren();
  if (file && !$('program-name').value) {
    $('program-name').value = file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/^\d{6,}-/, '').trim();
  }
});

$('program-preview').addEventListener('click', () => act(async () => {
  const file = programFile();
  $('program-preview').disabled = true;
  try {
    const { days, warnings } = await uploadProgram('/api/admin/programs/preview', file);
    renderProgramDays($('program-result'), days, warnings,
      `Found ${days.length} workouts. Tap a day to check it. Nothing is saved until you tap Make Active.`);
    $('program-save').disabled = false;
  } finally {
    $('program-preview').disabled = false;
  }
}));

/** Today if it's a Monday, otherwise the coming Monday (YYYY-MM-DD). */
function nextMonday() {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7));
  return d.toLocaleDateString('en-CA');
}

$('program-save').addEventListener('click', () => act(async () => {
  const file = programFile();
  const name = $('program-name').value.trim();
  if (!name) throw new Error('Please give the program a name');
  const chosen = teamPicker ? teamPicker.value() : [];
  const forWho = chosen.length ? state.sports.filter((x) => chosen.includes(x.id)).map((x) => x.name).join(', ') + ' (in season)' : 'everyone (default)';
  if (!confirm(`Make "${name}" active for ${forWho}? It replaces the active program for the same teams. Each student's first visit in it is the orientation & strength test.`)) return;
  $('program-save').disabled = true;
  const startDate = $('program-start').value;
  if (!startDate) throw new Error('Please choose the session start date');
  const teams = teamPicker ? teamPicker.value() : [];
  const r = await uploadProgram(`/api/admin/programs?name=${encodeURIComponent(name)}&filename=${encodeURIComponent(file.name)}&startDate=${startDate}&sportIds=${teams.join(',')}`, file);
  flash(`"${name}" is now active for ${forWho} (${r.days} days).`, 'ok');
  $('program-file').value = '';
  $('program-name').value = '';
  $('program-result').replaceChildren();
  teamPicker = null;
  await loadPrograms();
}));

// ---------- personal bests ----------
const fmtLb = (n) => (n == null ? '—' : n.toLocaleString());
const fmtSigned = (n) => (n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString()}`);
const fmtPct = (n) => (n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}%`);
const fmtDay = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const changeClass = (n) => (n == null ? '' : n > 0 ? 'up' : n < 0 ? 'down' : '');

async function loadBests() {
  const sel = $('pb-sport');
  const chosen = sel.value;
  sel.replaceChildren(new Option('All', ''), ...state.sports.map((s) => new Option(s.name, s.id, false, String(s.id) === chosen)));
  const query = sel.value ? `?sportId=${sel.value}` : '';
  $('pb-export').href = `/api/admin/personal-bests.csv${query}`; // exports what's shown
  const { rows, totals } = await api(`/api/admin/personal-bests${query}`);
  const body = $('pb-rows');
  body.replaceChildren();
  if (!rows.length) {
    body.append(h('tr', {}, h('td', { colSpan: 13, className: 'muted' }, 'No strength tests logged yet for this group.')));
  }
  const numCells = (r) => [
    h('td', { className: 'num' }, fmtLb(r.starting_bench)), h('td', { className: 'num' }, fmtLb(r.current_bench)),
    h('td', { className: 'num' }, fmtLb(r.starting_squat)), h('td', { className: 'num' }, fmtLb(r.current_squat)),
    h('td', { className: 'num' }, fmtLb(r.starting_deadlift)), h('td', { className: 'num' }, fmtLb(r.current_deadlift)),
    h('td', { className: 'num' }, fmtLb(r.startingCombined)), h('td', { className: 'num' }, fmtLb(r.currentCombined)),
    h('td', { className: `num ${changeClass(r.increase)}` }, fmtSigned(r.increase)),
    h('td', { className: `num ${changeClass(r.percent)}` }, fmtPct(r.percent)),
  ];
  for (const r of rows) {
    body.append(h('tr', {},
      h('th', { scope: 'row' }, r.name, r.sportName ? h('div', { className: 'small muted' }, r.sportName) : null),
      h('td', {}, fmtDay(r.startDate)), h('td', {}, fmtDay(r.recentDate)),
      numCells(r)));
  }
  $('pb-foot').replaceChildren(h('tr', {},
    h('th', { scope: 'row' }, `Totals (${totals.students} student${totals.students === 1 ? '' : 's'})`),
    h('td', {}, ''), h('td', {}, ''),
    numCells(totals)));
}
$('pb-sport').addEventListener('change', () => act(loadBests));

// ---------- users ----------
const ROLE_LABELS = { admin: 'Admin', staff: 'Staff', kiosk: 'Kiosk' };

async function loadUsers() {
  const { users } = await api('/api/admin/users');
  const body = $('user-rows');
  body.replaceChildren();
  for (const u of users) {
    const name = h('input', { value: u.name, maxLength: 80 });
    const email = h('input', { type: 'email', value: u.email, autocapitalize: 'off' });
    const role = h('select');
    for (const [v, label] of Object.entries(ROLE_LABELS)) role.append(new Option(label, v, false, v === u.role));
    const password = h('input', { type: 'password', placeholder: 'unchanged', autocomplete: 'new-password' });
    const isMe = u.id === state.user.id;
    body.append(h('tr', {},
      h('td', {}, name), h('td', {}, email), h('td', {}, role), h('td', {}, password),
      h('td', { className: 'actions' },
        h('button', { className: 'link', onclick: () => act(async () => {
          await api(`/api/admin/users/${u.id}`, {
            method: 'PUT',
            body: { name: name.value, email: email.value, role: role.value, password: password.value || undefined },
          });
          flash(`Saved ${name.value || email.value}.`, 'ok');
          await loadUsers();
        }) }, 'Save'),
        isMe ? h('span', { className: 'pill' }, 'You') : h('button', { className: 'link danger', onclick: () => act(async () => {
          if (!confirm(`Delete the account for ${u.name || u.email}?`)) return;
          await api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
          await loadUsers();
        }) }, 'Delete')),
    ));
  }
}

$('add-user-form').addEventListener('submit', (e) => act(async () => {
  e.preventDefault();
  await api('/api/admin/users', {
    method: 'POST',
    body: { name: $('nu-name').value, email: $('nu-email').value, role: $('nu-role').value, password: $('nu-password').value },
  });
  flash(`Added ${$('nu-name').value || $('nu-email').value}.`, 'ok');
  e.target.reset();
  await loadUsers();
}));

// ---------- my account ----------
$('password-form').addEventListener('submit', (e) => act(async () => {
  e.preventDefault();
  await api('/api/me/password', {
    method: 'PUT', body: { currentPassword: $('pw-current').value, newPassword: $('pw-new').value },
  });
  e.target.reset();
  flash('Password changed. Any other devices using your account have been logged out.', 'ok');
}));

// ---------- boot ----------
act(start);
