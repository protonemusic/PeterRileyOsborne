'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { createUser } = require('../src/users');
const { parseProgramFile, parseRows } = require('../src/programParser');
const workouts = require('../src/workouts');

const PDF = fs.readFileSync(path.join(__dirname, 'fixtures', 'football-program.pdf'));

async function setup() {
  const db = openDb(':memory:');
  await createUser(db, { email: 'admin@test.org', role: 'admin', password: 'admin-pass' });
  const clock = { now: new Date('2026-11-16T18:00:00Z') }; // Mon Nov 16, 10 AM Pacific
  const app = createApp({
    db,
    mailer: { configured: false, async send() {} },
    config: { timeZone: 'America/Los_Angeles', appName: 'Weight Room', now: () => clock.now, publicUrl: 'https://wr.example.org' },
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  async function call(method, url, body, { raw, type } = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': type || 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  // Anonymous fetch (a student's phone: no login cookie).
  async function phone(method, url, body) {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  await call('POST', '/api/login', { email: 'admin@test.org', password: 'admin-pass' });
  const sport = (await call('POST', '/api/admin/sports', { name: 'Football' })).body;
  // Signing up also signs the student in (on the current test day).
  const student = async (first) => {
    const body = (await call('POST', '/api/signup', { firstName: first, lastName: 'Test', sportId: sport.id })).body;
    return { ...body.student, signup: body };
  };
  const day = (iso) => { clock.now = new Date(`${iso}T18:00:00Z`); };
  const signIn = async (s) => {
    let r = await call('POST', '/api/signin', { studentId: s.id });
    if (r.status === 401) { // the test clock jumped past the 14-day login
      await call('POST', '/api/login', { email: 'admin@test.org', password: 'admin-pass' });
      r = await call('POST', '/api/signin', { studentId: s.id });
    }
    return r.body;
  };
  // The session starts Monday Nov 16, 2026 unless another start date is given.
  const uploadPdf = (name = 'Football 8-Week', startDate = '2026-11-16') =>
    call('POST', `/api/admin/programs?name=${encodeURIComponent(name)}&filename=program.pdf${startDate ? `&startDate=${startDate}` : ''}`,
      null, { raw: PDF, type: 'application/octet-stream' });
  return { db, base, call, phone, student, day, signIn, uploadPdf, close: () => new Promise((r) => server.close(r)) };
}

test('parses all 40 workouts from the football PDF', async () => {
  const { days, warnings } = await parseProgramFile(PDF);
  assert.deepEqual(warnings, []);
  assert.equal(days.length, 40);
  assert.deepEqual(days.slice(0, 5).map((d) => `${d.weekday} ${d.kind}`),
    ['Monday weights', 'Tuesday run', 'Wednesday weights', 'Thursday run', 'Friday weights']);
  assert.deepEqual(days[0].items[0], { code: 'A1', name: 'High pull', priority: true, prescription: '5 x 3 (heavy)', sets: 5, reps: '3 (heavy)' });
  assert.deepEqual(days[1].items[0], { name: 'Form work', plan: '8 min' });
  assert.equal(days[0].weekTitle, 'Foundation (Mini Cycle 1)');
  assert.match(days[5].weekNote, /^Week 2 of this phase/);
  assert.equal(days[34].items.length, 8); // includes "Ladders | 3 passes"
  assert.deepEqual(days[34].items[1], { code: 'A2', name: 'Ladders', priority: false, prescription: '3 passes', sets: 1, reps: '3 passes' });
  assert.ok(days.every((d) => d.items.length >= 6));
});

test('parses Word-style rows (paragraphs and table rows)', () => {
  const { days } = parseRows([
    ['Week 1: Base'],
    ['Day 1: Lower', 'Sets x Reps', 'Set 1', 'Set 2'],
    ['Back squat*', '5 x 5'],
    ['Plank', '3 x 30 sec'],
    ['Day 2: Conditioning', 'Plan'],
    ['Sprints', '6 x 40 yd'],
    ['Some unrelated paragraph that ends the table'],
    ['Sled push', '4 x 20 yd'],
  ]);
  assert.equal(days.length, 2);
  assert.deepEqual(days[0].items.map((i) => [i.name, i.sets, i.priority]), [['Back squat', 5, true], ['Plank', 3, false]]);
  assert.deepEqual(days[1].items, [{ name: 'Sprints', plan: '6 x 40 yd' }]);
});

test('parses a Word (.docx) program', async () => {
  const { days } = await parseProgramFile(fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-program.docx')));
  assert.deepEqual(days.map((d) => [d.weekday, d.kind, d.items.length]), [['Monday', 'weights', 2], ['Tuesday', 'run', 2]]);
  assert.equal(days[0].weekNote, 'Week 1 of this phase: learn the lifts.');
  assert.deepEqual(days[0].items[0], { code: 'A1', name: 'Back squat', priority: true, prescription: '5 x 5', sets: 5, reps: '5' });
  assert.deepEqual(days[1].items[1], { name: 'Shuttle (timed)', plan: '4 reps' });
});

test('rejects files that are not PDF or Word', async () => {
  const t = await setup();
  try {
    const r = await t.call('POST', '/api/admin/programs/preview', null, { raw: Buffer.from('hello'), type: 'application/octet-stream' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /PDF or a Word/);
  } finally { await t.close(); }
});

test('no program uploaded: sign-in works without a workout', async () => {
  const t = await setup();
  try {
    const s = await t.student('Ava');
    const r = await t.signIn(s);
    assert.deepEqual(r.workout, { status: 'none' });
    assert.equal(r.qrSvg, undefined);
  } finally { await t.close(); }
});

test('preview and upload a program (with testing days added)', async () => {
  const t = await setup();
  try {
    const preview = await t.call('POST', '/api/admin/programs/preview', null, { raw: PDF, type: 'application/octet-stream' });
    const labels = preview.body.days.map((d) => d.label);
    assert.equal(labels.length, 42);
    assert.equal(labels[0], 'Orientation & Strength Testing');
    assert.equal(labels[1], 'Week 1 · Monday: Weights');
    assert.equal(labels[40], 'Week 8 · Friday: Weights');
    assert.equal(labels[41], 'Final Strength Testing');
    assert.deepEqual(preview.body.days[0].items.map((i) => i.name), ['Orientation completed', 'Bench Press', 'Squat', 'Deadlift']);
    assert.deepEqual(preview.body.days[41].items.map((i) => i.name), ['Bench Press', 'Squat', 'Deadlift']);
    assert.equal((await t.call('GET', '/api/admin/programs')).body.programs.length, 0, 'preview saves nothing');
    assert.equal((await t.uploadPdf('')).status, 400, 'name required');
    assert.equal((await t.uploadPdf('Football 8-Week', '')).status, 400, 'start date required');
    const r = await t.uploadPdf('Football 8-Week', '2026-11-18'); // a Wednesday: the session starts that Monday
    assert.equal(r.status, 201);
    assert.equal(r.body.days, 42);
    const list = (await t.call('GET', '/api/admin/programs')).body.programs;
    assert.deepEqual(list.map((p) => [p.name, p.totalDays, p.active, p.startDate, p.endDate]),
      [['Football 8-Week', 42, true, '2026-11-16', '2027-01-08']]); // Week 8 Friday
    // Moving the start date.
    assert.equal((await t.call('PUT', `/api/admin/programs/${r.body.id}/start-date`, { startDate: '2027-01-06' })).body.startDate, '2027-01-04');
  } finally { await t.close(); }
});

test('shared calendar: first visit is the test, then everyone gets that date\'s workout', async () => {
  const t = await setup();
  try {
    await t.uploadPdf(); // starts Mon Nov 16
    t.day('2026-11-16');
    const s = await t.student('Ava');
    const up = s.signup;
    assert.equal(up.signedIn, true);
    assert.equal(up.workout.status, 'assigned');
    assert.equal(up.workout.dayNumber, 1);
    assert.equal(up.workout.totalDays, 42);
    assert.equal(up.workout.label, 'Orientation & Strength Testing');
    assert.match(up.dashboardUrl, /^https:\/\/wr\.example\.org\/w\/[A-Za-z0-9_-]{24}$/);
    assert.match(up.qrSvg, /^<svg/);

    const r = await t.signIn(s); // same day again
    assert.equal(r.alreadySignedIn, true);
    assert.equal(r.workout.dayNumber, 1);

    // Skipping days doesn't matter: it's whatever the calendar says.
    t.day('2026-11-19'); // Week 1 Thursday
    assert.equal((await t.signIn(s)).workout.label, 'Week 1 · Thursday: Run (Quickness + Agility)');
    t.day('2026-12-02'); // Week 3 Wednesday
    const r3 = await t.signIn(s);
    assert.equal(r3.workout.label, 'Week 3 · Wednesday: Weights');
    assert.equal(r3.dashboardUrl, up.dashboardUrl, 'same link every time');

    // A student joining late takes the test on their first visit, then follows the calendar.
    const ben = await t.student('Ben'); // also Dec 2
    assert.equal(ben.signup.workout.label, 'Orientation & Strength Testing');
    t.day('2026-12-03');
    assert.equal((await t.signIn(ben)).workout.label, 'Week 3 · Thursday: Run (Quickness + Agility)');
    assert.equal((await t.signIn(s)).workout.label, 'Week 3 · Thursday: Run (Quickness + Agility)', 'same workout for everyone');
  } finally { await t.close(); }
});

test('shared calendar: weekends, before the start, the final test day, and after the end', async () => {
  const t = await setup();
  try {
    await t.uploadPdf('Football 8-Week', '2026-11-23'); // starts Mon Nov 23
    t.day('2026-11-20'); // before the session
    const s = await t.student('Ava');
    assert.deepEqual(s.signup.workout, { status: 'none' });
    t.day('2026-11-23');
    assert.equal((await t.signIn(s)).workout.label, 'Orientation & Strength Testing');
    t.day('2026-11-28'); // Saturday
    assert.deepEqual((await t.signIn(s)).workout, { status: 'none' });
    t.day('2027-01-14'); // Week 8 Thursday
    assert.equal((await t.signIn(s)).workout.label, 'Week 8 · Thursday: Run (Quickness + Agility)');
    t.day('2027-01-15'); // Week 8 Friday: the final test replaces that workout
    const fin = await t.signIn(s);
    assert.equal(fin.workout.label, 'Final Strength Testing');
    assert.equal(fin.workout.dayNumber, 42);
    t.day('2027-01-18'); // after the session
    const done = await t.signIn(s);
    assert.equal(done.workout.status, 'complete');
    assert.ok(done.qrSvg, 'still gets a link to their history');
  } finally { await t.close(); }
});

test('after the final testing day the program is complete', async () => {
  const t = await setup();
  try {
    // Testing, Lift (Mon), Run (Tue, replaced by the final test), Testing.
    workouts.saveProgram(t.db, {
      name: 'Two day', startDate: '2026-11-16', days: [
        { dayNumber: 1, week: 1, weekday: 'Monday', title: 'Lift', kind: 'weights', items: [{ name: 'Squat', sets: 2, reps: '5', prescription: '2 x 5' }] },
        { dayNumber: 2, week: 1, weekday: 'Tuesday', title: 'Run', kind: 'run', items: [{ name: 'Sprints', plan: '4 x 20 yd' }] },
      ],
    }, new Date().toISOString());
    t.day('2026-11-13'); // the Friday before: no workout yet
    const s = await t.student('Ava');
    t.day('2026-11-16');
    assert.equal((await t.signIn(s)).workout.label, 'Orientation & Strength Testing');
    t.day('2026-11-17');
    assert.equal((await t.signIn(s)).workout.label, 'Final Strength Testing');
    t.day('2026-11-18');
    const r = await t.signIn(s);
    assert.equal(r.workout.status, 'complete');
    const token = r.dashboardUrl.split('/w/')[1];
    assert.equal((await t.phone('GET', `/api/w/${token}`)).body.complete, true);
  } finally { await t.close(); }
});

test('a new program starts everyone at Day 1', async () => {
  const t = await setup();
  try {
    await t.uploadPdf('Program A');
    const s = await t.student('Ava');
    t.day('2026-11-16'); await t.signIn(s);
    t.day('2026-11-17'); await t.signIn(s);
    await t.uploadPdf('Program B');
    t.day('2026-11-18');
    assert.equal((await t.signIn(s)).workout.dayNumber, 1);
  } finally { await t.close(); }
});

test('student dashboard: testing day, warm-up/cool-down, log weights and reps, see last time', async () => {
  const t = await setup();
  try {
    await t.uploadPdf();
    t.day('2026-11-16');
    const s = await t.student('Ava');
    const token = s.signup.dashboardUrl.split('/w/')[1];

    // No login needed on the phone; a bad token is a 404.
    assert.equal((await t.phone('GET', '/api/w/not-a-real-token-123456')).status, 404);
    let dash = (await t.phone('GET', `/api/w/${token}`)).body;
    assert.deepEqual(dash.student, { firstName: 'Ava', lastName: 'Test', sportName: 'Football' });
    assert.equal(dash.workouts.length, 1);

    // Day 1: orientation check + 3 test lifts, with the lifting warm-up and stretch.
    const testId = dash.workouts[0].id;
    let detail = (await t.phone('GET', `/api/w/${token}/workouts/${testId}`)).body.workout;
    assert.equal(detail.kind, 'test');
    assert.equal(detail.oneRepMaxFactor, 1.18);
    assert.equal(detail.warmup.name, 'Warm-up');
    assert.equal(detail.warmup.steps.length, 10);
    assert.equal(detail.warmup.steps[0], 'Easy Jog');
    assert.equal(detail.warmup.steps[9], 'Body Weight Squats');
    assert.equal(detail.cooldown.name, 'Cool-down');
    assert.equal(detail.cooldown.steps.length, 7);
    assert.equal(detail.cooldown.steps[6], "Child's Pose");
    assert.deepEqual(detail.items.map((i) => i.name), ['Orientation completed', 'Bench Press', 'Squat', 'Deadlift']);
    const testResults = {
      warmup: true, cooldown: true,
      items: [{ done: true }, { sets: [{ weight: '135', reps: '6' }] }, { sets: [{ weight: '185', reps: '6' }] }, { sets: [{ weight: '225', reps: '6' }] }],
    };
    await t.phone('PUT', `/api/w/${token}/workouts/${testId}`, { results: testResults, completed: true });
    detail = (await t.phone('GET', `/api/w/${token}/workouts/${testId}`)).body.workout;
    assert.equal(detail.results.warmup, true);
    assert.equal(detail.results.cooldown, true);
    assert.deepEqual(detail.results.items[0], { done: true });
    // The recorded result is the 1 rep max (135 x 1.18), worked out on the server.
    assert.deepEqual(detail.results.items[1], { sets: [{ weight: '135', reps: '6' }], oneRepMax: 159 });
    const saved = JSON.parse(t.db.prepare('SELECT results FROM student_workouts WHERE id = ?').get(testId).results);
    assert.deepEqual(saved.items.slice(1).map((x) => x.oneRepMax), [159, 218, 266]);
    // A 1 rep max sent from the browser is ignored.
    const tampered = { items: [{ done: true }, { sets: [{ weight: '135', reps: '6' }], oneRepMax: 999 }] };
    await t.phone('PUT', `/api/w/${token}/workouts/${testId}`, { results: tampered });
    assert.equal(JSON.parse(t.db.prepare('SELECT results FROM student_workouts WHERE id = ?').get(testId).results).items[1].oneRepMax, 159);
    await t.phone('PUT', `/api/w/${token}/workouts/${testId}`, { results: testResults, completed: true });

    // Wednesday: Week 1 Wednesday weights.
    t.day('2026-11-18');
    await t.signIn(s);
    dash = (await t.phone('GET', `/api/w/${token}`)).body;
    const w1 = dash.workouts[0];
    assert.equal(w1.dayNumber, 4);
    detail = (await t.phone('GET', `/api/w/${token}/workouts/${w1.id}`)).body.workout;
    assert.equal(detail.kind, 'weights');
    assert.equal(detail.items[0].name, 'Push press');
    assert.equal(detail.results.items[0].sets.length, 5);
    const results = { items: detail.items.map((it) => ({ sets: Array.from({ length: it.sets }, () => ({ weight: '95', reps: '3' })) })), notes: 'felt good' };
    assert.equal((await t.phone('PUT', `/api/w/${token}/workouts/${w1.id}`, { results, completed: true })).status, 200);
    detail = (await t.phone('GET', `/api/w/${token}/workouts/${w1.id}`)).body.workout;
    assert.equal(detail.completed, true);
    assert.equal(detail.results.notes, 'felt good');
    assert.deepEqual(detail.results.items[0].sets[0], { weight: '95', reps: '3' });

    // Week 2 Wednesday repeats Push press: shows what they did last time.
    for (const d of ['2026-11-19', '2026-11-25']) { t.day(d); await t.signIn(s); }
    dash = (await t.phone('GET', `/api/w/${token}`)).body;
    assert.equal(dash.workouts[0].dayNumber, 9);
    detail = (await t.phone('GET', `/api/w/${token}/workouts/${dash.workouts[0].id}`)).body.workout;
    assert.equal(detail.items[0].name, 'Push press');
    assert.equal(detail.items[0].lastTime, '95 × 3, 95 × 3, 95 × 3, 95 × 3, 95 × 3');

    // Running day (Week 1 Thursday): done / result, with the same warm-up and cool-down.
    const run = dash.workouts.find((w) => w.dayNumber === 5);
    const runResults = { cooldown: true, warmup: true, items: [{ done: true, result: '', notes: '' }, { done: true, result: '5.2s' }] };
    await t.phone('PUT', `/api/w/${token}/workouts/${run.id}`, { results: runResults });
    detail = (await t.phone('GET', `/api/w/${token}/workouts/${run.id}`)).body.workout;
    assert.equal(detail.kind, 'run');
    assert.equal(detail.warmup.steps[0], 'Easy Jog');
    assert.equal(detail.cooldown.name, 'Cool-down');
    assert.equal(detail.cooldown.steps[0], 'Hamstring Stretch');
    assert.equal(detail.results.warmup, true);
    assert.equal(detail.results.cooldown, true);
    assert.deepEqual(detail.results.items[1], { done: true, result: '5.2s', notes: '' });
    assert.equal(detail.completed, false);

    // Another student's token can't open this workout.
    const ben = await t.student('Ben');
    const benToken = ben.signup.dashboardUrl.split('/w/')[1];
    assert.equal((await t.phone('GET', `/api/w/${benToken}/workouts/${w1.id}`)).status, 404);
    assert.equal((await t.phone('PUT', `/api/w/${benToken}/workouts/${w1.id}`, { results: {} })).status, 404);
  } finally { await t.close(); }
});

test('final testing day shows the first test as last time', async () => {
  const t = await setup();
  try {
    workouts.saveProgram(t.db, {
      name: 'Short', startDate: '2026-11-16', days: [
        { dayNumber: 1, week: 1, weekday: 'Monday', title: 'Lift', kind: 'weights', items: [{ name: 'Squat', sets: 1, reps: '5', prescription: '1 x 5' }] },
        { dayNumber: 2, week: 1, weekday: 'Tuesday', title: 'Run', kind: 'run', items: [{ name: 'Sprints', plan: '4 x 20 yd' }] },
      ],
    }, new Date().toISOString());
    t.day('2026-11-16');
    const s = await t.student('Ava');
    const token = s.signup.dashboardUrl.split('/w/')[1];
    let dash = (await t.phone('GET', `/api/w/${token}`)).body;
    await t.phone('PUT', `/api/w/${token}/workouts/${dash.workouts[0].id}`, {
      results: { items: [{ done: true }, { sets: [{ weight: '135', reps: '6' }] }, { sets: [] }, { sets: [] }] },
    });
    t.day('2026-11-17'); await t.signIn(s); // Tuesday: the final test
    dash = (await t.phone('GET', `/api/w/${token}`)).body;
    const detail = (await t.phone('GET', `/api/w/${token}/workouts/${dash.workouts[0].id}`)).body.workout;
    assert.equal(detail.label, 'Final Strength Testing');
    assert.equal(detail.items[0].name, 'Bench Press');
    assert.equal(detail.items[0].lastTime, '1 rep max: 159 lbs');
  } finally { await t.close(); }
});

test('admin sees progress, can reset a link; removing a sign-in removes its workout', async () => {
  const t = await setup();
  try {
    await t.uploadPdf();
    const s = await t.student('Ava');
    const r = s.signup;
    let list = (await t.call('GET', '/api/admin/students')).body.students;
    assert.equal(list[0].workout, 'Day 1 of 42');

    const reset = (await t.call('POST', `/api/admin/students/${s.id}/workout-link`, { reset: true })).body;
    assert.notEqual(reset.url, r.dashboardUrl);
    assert.equal((await t.phone('GET', `/api/w/${r.dashboardUrl.split('/w/')[1]}`)).status, 404, 'old link stops working');
    assert.equal((await t.phone('GET', `/api/w/${reset.url.split('/w/')[1]}`)).status, 200);

    await t.call('DELETE', `/api/admin/signins/${r.signInId}`);
    list = (await t.call('GET', '/api/admin/students')).body.students;
    assert.equal(list[0].workout, 'Not started');
  } finally { await t.close(); }
});

test('existing databases get the new student column', () => {
  const os = require('node:os');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wr-')), 'db.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE students (id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
    sport_id INTEGER, created_at TEXT NOT NULL)`);
  old.exec("INSERT INTO students (first_name, last_name, created_at) VALUES ('Old', 'Student', '2026-01-01')");
  old.close();
  const db = openDb(file);
  assert.equal(db.prepare('SELECT workout_token FROM students').get().workout_token, null);
  assert.ok(workouts.ensureToken(db, 1));
  db.close();
});

test('a student who signed in before the program was made active gets a workout on their next sign-in that day', async () => {
  const t = await setup();
  try {
    const s = await t.student('Ava');
    assert.deepEqual(s.signup.workout, { status: 'none' });
    assert.equal(s.signup.qrSvg, undefined);
    await t.uploadPdf();
    const r = await t.signIn(s);
    assert.equal(r.alreadySignedIn, true);
    assert.equal(r.workout.dayNumber, 1);
    assert.ok(r.qrSvg);
    t.day('2026-11-17');
    assert.equal((await t.signIn(s)).workout.dayNumber, 3); // Week 1 Tuesday on the calendar
  } finally { await t.close(); }
});

test('programs saved before testing days existed get them, keeping everyone in place', async () => {
  const t = await setup();
  try {
    // An old-style program: two days, no testing days, a student on Day 1.
    const pid = Number(t.db.prepare("INSERT INTO programs (name, created_at, active) VALUES ('Old', '2026-11-01', 1)").run().lastInsertRowid);
    const ins = t.db.prepare("INSERT INTO program_days (program_id, day_number, weekday, title, kind, items) VALUES (?, ?, ?, ?, ?, ?)");
    ins.run(pid, 1, 'Monday', 'Lift', 'weights', JSON.stringify([{ name: 'Squat', sets: 1, reps: '5', prescription: '1 x 5' }]));
    ins.run(pid, 2, 'Tuesday', 'Run', 'run', JSON.stringify([{ name: 'Sprints', plan: '4 x 20 yd' }]));
    const sid = Number(t.db.prepare("INSERT INTO students (first_name, last_name, created_at) VALUES ('Old', 'Timer', '2026-11-01')").run().lastInsertRowid);
    t.db.prepare("INSERT INTO student_workouts (student_id, program_id, day_number, assigned_date) VALUES (?, ?, 1, '2026-11-13')").run(sid, pid);

    assert.equal(workouts.addMissingTestDays(t.db), 1);
    assert.equal(workouts.addMissingTestDays(t.db), 0, 'only once');
    const days = t.db.prepare('SELECT day_number, title, kind FROM program_days WHERE program_id = ? ORDER BY day_number').all(pid);
    assert.deepEqual(days.map((d) => [d.day_number, d.title]), [
      [1, 'Orientation & Strength Testing'], [2, 'Lift'], [3, 'Run'], [4, 'Final Strength Testing']]);
    // The student who had done "Lift" is still on "Lift".
    assert.equal(t.db.prepare('SELECT day_number FROM student_workouts WHERE student_id = ?').get(sid).day_number, 2);
    // It gets a session start date: the Monday of its first workout (Fri Nov 13 -> Mon Nov 9).
    t.db.prepare('UPDATE programs SET start_date = NULL WHERE id = ?').run(pid);
    workouts.addMissingStartDates(t.db);
    assert.equal(t.db.prepare('SELECT start_date FROM programs WHERE id = ?').get(pid).start_date, '2026-11-09');
  } finally { await t.close(); }
});

test('static files tell browsers to check for new versions', async () => {
  const t = await setup();
  try {
    const res = await fetch(`${t.base}/kiosk.js`);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
  } finally { await t.close(); }
});

test('coaches enter a student\'s workouts from the Students tab (any day of the session)', async () => {
  const t = await setup();
  try {
    await t.uploadPdf(); // starts Mon Nov 16
    t.day('2026-11-18');
    const s = await t.student('Ava'); // first visit Wed Nov 18: the test

    let session = (await t.call('GET', `/api/admin/students/${s.id}/session`)).body;
    assert.deepEqual(session.student, { firstName: 'Ava', lastName: 'Test', sportName: 'Football' });
    assert.deepEqual([session.program.start, session.program.end], ['2026-11-16', '2027-01-08']);
    assert.equal(session.days.length, 41, '40 workouts with Week 8 Friday replaced by the final test, plus the first test');
    assert.deepEqual(session.days[0], { dayNumber: 1, label: 'Orientation & Strength Testing', date: '2026-11-18', workoutId: session.days[0].workoutId, completed: false, logged: false });
    assert.ok(session.days[0].workoutId);
    assert.deepEqual([session.days[1].label, session.days[1].date, session.days[1].workoutId],
      ['Week 1 · Monday: Weights', '2026-11-16', null]);
    const last = session.days[session.days.length - 1];
    assert.deepEqual([last.dayNumber, last.label, last.date], [42, 'Final Strength Testing', '2027-01-08']);

    // Fill in Week 1 Monday from the printout.
    const { workoutId } = (await t.call('POST', `/api/admin/students/${s.id}/session/2`)).body;
    assert.equal((await t.call('POST', `/api/admin/students/${s.id}/session/2`)).body.workoutId, workoutId, 'same row each time');
    assert.equal((await t.call('POST', `/api/admin/students/${s.id}/session/41`)).status, 404, 'Week 8 Friday is the final test');
    const detail = (await t.call('GET', `/api/admin/students/${s.id}/workouts/${workoutId}`)).body.workout;
    assert.equal(detail.items[0].name, 'High pull');
    const results = { items: detail.items.map((it) => ({ sets: Array.from({ length: it.sets }, () => ({ weight: '100', reps: '3' })) })) };
    assert.equal((await t.call('PUT', `/api/admin/students/${s.id}/workouts/${workoutId}`, { results, completed: true })).status, 200);
    session = (await t.call('GET', `/api/admin/students/${s.id}/session`)).body;
    assert.deepEqual([session.days[1].logged, session.days[1].completed], [true, true]);

    // The student sees it on their phone too.
    const token = s.signup.dashboardUrl.split('/w/')[1];
    const dash = (await t.phone('GET', `/api/w/${token}`)).body;
    assert.ok(dash.workouts.some((w) => w.id === workoutId && w.completed));

    // Kiosk accounts can't use these; another student's workout id doesn't work.
    const ben = await t.student('Ben');
    assert.equal((await t.call('GET', `/api/admin/students/${ben.id}/workouts/${workoutId}`)).status, 404);
    assert.equal((await t.call('GET', '/api/admin/students/9999/session')).status, 404);
    assert.equal((await t.call('GET', `/admin/students/${s.id}/workouts`)).status, 200);
  } finally { await t.close(); }
});

test('a workout a coach entered ahead of time is the one the student gets that day', async () => {
  const t = await setup();
  try {
    await t.uploadPdf();
    t.day('2026-11-16');
    const s = await t.student('Ava');
    const { workoutId } = (await t.call('POST', `/api/admin/students/${s.id}/session/3`)).body; // Week 1 Tuesday
    t.day('2026-11-17');
    const r = await t.signIn(s);
    assert.equal(r.workout.id, workoutId);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM student_workouts WHERE student_id = ? AND day_number = 3').get(s.id).n, 1);
  } finally { await t.close(); }
});

test('team programs: in-season players of that sport get it, everyone else the default', async () => {
  const t = await setup();
  try {
    // Seasons: fall Aug 17-Nov 15, winter Nov 16-Mar 1, spring Mar 2-Jun 6 (defaults).
    const baseball = (await t.call('POST', '/api/admin/sports', { name: 'Baseball' })).body;
    await t.call('PUT', `/api/admin/sports/${baseball.id}/seasons`, { seasons: ['spring'] });
    await t.uploadPdf('Default Program', '2027-03-01');
    const up = await t.call('POST', `/api/admin/programs?name=Baseball%20Program&filename=b.docx&startDate=2027-03-01&sportIds=${baseball.id}`, null,
      { raw: fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-program.docx')), type: 'application/octet-stream' });
    assert.equal(up.status, 201);
    let list = (await t.call('GET', '/api/admin/programs')).body.programs;
    assert.deepEqual(list.map((p) => [p.name, p.active, p.teams.map((x) => x.name)]).sort(),
      [['Baseball Program', true, ['Baseball']], ['Default Program', true, []]], 'both active');

    t.day('2027-03-02'); // spring
    await t.call('POST', '/api/login', { email: 'admin@test.org', password: 'admin-pass' }); // clock jumped past the 14-day login
    const ava = await t.student('Ava'); // Football only -> default
    const bo = (await t.call('POST', '/api/signup', { firstName: 'Bo', lastName: 'Two', sportIds: [ava.sportIds[0], baseball.id] })).body;
    t.day('2027-03-03');
    assert.equal((await t.signIn(ava)).workout.label, 'Week 1 · Wednesday: Weights');
    // Bo plays baseball (in season): the short baseball program (test, Mon, Tue -> final test) is
    // already over by Wednesday, while Ava continues the default program.
    assert.equal(bo.workout.totalDays, 4, 'sign-up gave the baseball program\'s test');
    assert.equal(bo.workout.label, 'Orientation & Strength Testing');
    assert.equal((await t.signIn(bo.student)).workout.status, 'complete');

    // Out of baseball season Bo is back on the default program (and takes its test first).
    t.day('2027-03-10'); // still inside the default session; baseball taken out of season
    await t.call('PUT', `/api/admin/sports/${baseball.id}/seasons`, { seasons: [] });
    const r = await t.signIn(bo.student);
    assert.equal(r.workout.label, 'Orientation & Strength Testing');
    assert.equal(r.workout.totalDays, 42);

    // A new default replaces the old default but leaves the baseball program alone.
    await t.uploadPdf('Default v2', '2027-03-01');
    list = (await t.call('GET', '/api/admin/programs')).body.programs;
    assert.deepEqual(list.filter((p) => p.active).map((p) => p.name).sort(), ['Baseball Program', 'Default v2']);
    // Deactivating a team program.
    assert.equal((await t.call('POST', `/api/admin/programs/${up.body.id}/deactivate`)).status, 200);
    list = (await t.call('GET', '/api/admin/programs')).body.programs;
    assert.deepEqual(list.filter((p) => p.active).map((p) => p.name), ['Default v2']);
  } finally { await t.close(); }
});

test('replacing a program with an edited file keeps its start date, place and logged workouts', async () => {
  const t = await setup();
  try {
    const { body: { id } } = await t.uploadPdf(); // starts Mon Nov 16
    t.day('2026-11-16');
    const s = await t.student('Ava');
    t.day('2026-11-18');
    const before = await t.signIn(s); // Week 1 Wednesday
    const token = before.dashboardUrl.split('/w/')[1];
    await t.phone('PUT', `/api/w/${token}/workouts/${before.workout.id}`, { results: { notes: 'kept' } });

    // Upload the "edited" file (here: the same PDF) over it.
    const r = await t.call('POST', `/api/admin/programs/${id}/replace?filename=edited.pdf`, null, { raw: PDF, type: 'application/octet-stream' });
    assert.deepEqual(r.body, { id, days: 42 });
    const list = (await t.call('GET', '/api/admin/programs')).body.programs;
    assert.deepEqual(list.map((p) => [p.id, p.startDate, p.filename, p.active]), [[id, '2026-11-16', 'edited.pdf', true]]);

    // Same workout and notes on the phone; tomorrow is still Week 1 Thursday.
    const detail = (await t.phone('GET', `/api/w/${token}/workouts/${before.workout.id}`)).body.workout;
    assert.equal(detail.label, 'Week 1 · Wednesday: Weights');
    assert.equal(detail.results.notes, 'kept');
    t.day('2026-11-19');
    assert.equal((await t.signIn(s)).workout.label, 'Week 1 · Thursday: Run (Quickness + Agility)');
    assert.equal((await t.call('POST', '/api/admin/programs/999/replace', null, { raw: PDF, type: 'application/octet-stream' })).status, 404);
  } finally { await t.close(); }
});
