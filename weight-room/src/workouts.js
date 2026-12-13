'use strict';

const crypto = require('node:crypto');
const { tx } = require('./db');
const { label } = require('./programParser');

/** Workouts per week in the shared session (Monday to Friday). */
const DAYS_PER_WEEK = 5;

/** Warm-up: every day. */
const WARMUP = {
  name: 'Warm-up',
  plan: '5 min',
  steps: [
    'Easy Jog', 'High Knees', 'Butt Kicks', 'Walking Knee Hugs', 'Walking Lunge with Twist',
    "Frankenstein's", 'Lateral Shuffle', 'Inchworm to Spiderman', 'Arm Circles', 'Body Weight Squats',
  ],
};
/** Cool-down: every day. */
const COOLDOWN_STEPS = [
  'Hamstring Stretch', 'Half-kneeling hip flexor stretch', 'Figure-4 Glute Stretch', 'Butterflies',
  'Calf/Achilles Stretch', 'Cross-body shoulder stretch', "Child's Pose",
];
const ROUTINES = {
  weights: { warmup: WARMUP, cooldown: { name: 'Cool-down', plan: '3 min', steps: COOLDOWN_STEPS } },
  test: { warmup: WARMUP, cooldown: { name: 'Cool-down', plan: '3 min', steps: COOLDOWN_STEPS } },
  run: { warmup: WARMUP, cooldown: { name: 'Cool-down', plan: '4 min', steps: COOLDOWN_STEPS } },
};
const routineFor = (kind) => ROUTINES[kind] || { warmup: null, cooldown: null };

// ---------- strength testing (first and last day of every program) ----------
/** Estimated 1 rep max from a 6-rep set to failure: 6 reps is about 85% of a 1 rep max (x 1.18). */
const ONE_REP_MAX_FACTOR = 1.18;
const TEST_LIFTS = ['Bench Press', 'Squat', 'Deadlift'];

function testDay(first) {
  return {
    week: null,
    weekTitle: '',
    weekNote: 'Work up to a weight you can lift for 6 reps, then do 6 reps to failure. '
      + 'Your estimated 1 rep max is that weight × 1.18 (6 reps ≈ 85% of a 1 rep max).',
    weekday: '',
    title: first ? 'Orientation & Strength Testing' : 'Final Strength Testing',
    kind: 'test',
    items: [
      ...(first ? [{ type: 'check', name: 'Orientation completed', plan: 'Weight room rules, safety and how to use this page' }] : []),
      ...TEST_LIFTS.map((name) => ({ name, sets: 1, reps: '6 to failure', prescription: '6 reps to failure', test: true })),
    ],
  };
}

/** The uploaded days with a testing day added before the first and after the last. */
function withTestDays(days) {
  const middle = days.filter((d) => d.kind !== 'test');
  return [testDay(true), ...middle, testDay(false)].map((d, i) => ({ ...d, dayNumber: i + 1 }));
}

/** Programs saved before testing days existed get them added; everyone's place is kept. */
function addMissingTestDays(db) {
  const programs = db.prepare(`SELECT id FROM programs p WHERE NOT EXISTS
    (SELECT 1 FROM program_days d WHERE d.program_id = p.id AND d.kind = 'test')`).all();
  for (const { id } of programs) {
    tx(db, () => {
      // Shift every day up by one (via negative numbers to keep day numbers unique on the way).
      db.prepare('UPDATE program_days SET day_number = -day_number - 1 WHERE program_id = ?').run(id);
      db.prepare('UPDATE program_days SET day_number = -day_number WHERE program_id = ?').run(id);
      db.prepare('UPDATE student_workouts SET day_number = day_number + 1 WHERE program_id = ?').run(id);
      const last = db.prepare('SELECT MAX(day_number) AS n FROM program_days WHERE program_id = ?').get(id).n || 1;
      insertDay(db, id, { ...testDay(true), dayNumber: 1 });
      insertDay(db, id, { ...testDay(false), dayNumber: last + 1 });
    });
  }
  return programs.length;
}

function insertDay(db, programId, d) {
  db.prepare(`INSERT INTO program_days
    (program_id, day_number, week, week_title, week_note, weekday, title, kind, items)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(programId, d.dayNumber, d.week ?? null, d.weekTitle || '',
    d.weekNote || '', d.weekday || '', d.title || '', d.kind, JSON.stringify(d.items));
}

// ---------- programs ----------
// Several programs can be active at once: one default (no teams) for everyone, plus programs
// for specific teams. A student playing an in-season sport that has its own active program
// gets that program; everyone else gets the default.

const programTeams = (db, programId) => db.prepare(`SELECT sp.id, sp.name FROM program_sports ps
  JOIN sports sp ON sp.id = ps.sport_id WHERE ps.program_id = ? ORDER BY sp.name COLLATE NOCASE`).all(programId);

/**
 * Make a program active (in a transaction). It takes over from any active program for the same
 * teams: the default replaces the default; a team program replaces programs for any of its teams.
 */
function activate(db, programId) {
  const teams = programTeams(db, programId).map((t) => t.id);
  const others = db.prepare('SELECT id FROM programs WHERE active = 1 AND id <> ?').all(programId).map((r) => r.id);
  for (const other of others) {
    const otherTeams = programTeams(db, other).map((t) => t.id);
    const clash = teams.length ? otherTeams.some((t) => teams.includes(t)) : otherTeams.length === 0;
    if (clash) db.prepare('UPDATE programs SET active = 0 WHERE id = ?').run(other);
  }
  db.prepare('UPDATE programs SET active = 1 WHERE id = ?').run(programId);
}

function setProgramTeams(db, programId, sportIds) {
  db.prepare('DELETE FROM program_sports WHERE program_id = ?').run(programId);
  const ins = db.prepare('INSERT OR IGNORE INTO program_sports (program_id, sport_id) VALUES (?, ?)');
  for (const id of sportIds || []) ins.run(programId, id);
}

/** Saves uploaded days (testing days are added here) as a new active program. */
function saveProgram(db, { name, filename, days, startDate, sportIds = [] }, nowIso) {
  days = withTestDays(days);
  const start = mondayOf(startDate || nowIso.slice(0, 10));
  return tx(db, () => {
    const programId = Number(db.prepare(`INSERT INTO programs (name, filename, created_at, active, start_date)
      VALUES (?, ?, ?, 0, ?)`).run(name, filename || '', nowIso, start).lastInsertRowid);
    for (const d of days) insertDay(db, programId, d);
    setProgramTeams(db, programId, sportIds);
    activate(db, programId);
    return programId;
  });
}

function activateProgram(db, programId, startDate) {
  tx(db, () => {
    if (startDate) setStartDate(db, programId, startDate);
    activate(db, programId);
  });
}

/**
 * Replace a program's days with an edited version of the file. The program, its teams, its
 * start date and everything students logged stay, so everyone is still on the same calendar day.
 */
function replaceProgramDays(db, programId, days, filename) {
  days = withTestDays(days);
  tx(db, () => {
    db.prepare('DELETE FROM program_days WHERE program_id = ?').run(programId);
    for (const d of days) insertDay(db, programId, d);
    if (filename) db.prepare('UPDATE programs SET filename = ? WHERE id = ?').run(filename, programId);
  });
  return days.length;
}

// ---------- the shared session calendar ----------
// Everyone follows the same calendar: Week 1 Monday is the session's start date, and the
// workouts run Monday to Friday. Each student's first visit is their orientation & strength
// test; the final strength test replaces the session's last workout day for everyone.
const toUtc = (ymd) => Date.parse(`${ymd}T00:00:00Z`);
const addDays = (ymd, n) => new Date(toUtc(ymd) + n * 86400000).toISOString().slice(0, 10);
/** The Monday on or before a date (YYYY-MM-DD). */
function mondayOf(ymd) {
  const dow = new Date(toUtc(ymd)).getUTCDay(); // 0 = Sunday
  return addDays(ymd, -((dow + 6) % 7));
}

/**
 * The session's dates. Program day 1 is the orientation test (each student's first visit) and
 * day N the final test; days 2..N-1 are the workouts, in order, on consecutive weekdays.
 */
function schedule(program) {
  const total = program.totalDays;
  const workoutCount = Math.max(0, total - 2);
  const dateOf = (k) => addDays(program.startDate, Math.floor(k / DAYS_PER_WEEK) * 7 + (k % DAYS_PER_WEEK));
  const lastIndex = workoutCount - 1; // replaced by the final test
  const dates = new Map(); // dayNumber -> date
  for (let k = 0; k < lastIndex; k++) dates.set(k + 2, dateOf(k));
  if (lastIndex >= 0) dates.set(total, dateOf(lastIndex));
  return { start: program.startDate, end: lastIndex >= 0 ? dateOf(lastIndex) : program.startDate, lastIndex, dates };
}

/** Where a date falls in the session: { before } / { weekend } / { after } / { index }. */
function sessionIndex(program, date) {
  const days = Math.round((toUtc(date) - toUtc(program.startDate)) / 86400000);
  if (days < 0) return { before: true };
  if (days % 7 >= DAYS_PER_WEEK) return { weekend: true };
  const index = Math.floor(days / 7) * DAYS_PER_WEEK + (days % 7);
  return index > schedule(program).lastIndex ? { after: true } : { index };
}

function setStartDate(db, programId, date) {
  db.prepare('UPDATE programs SET start_date = ? WHERE id = ?').run(mondayOf(date), programId);
}

/** Programs saved before the shared calendar get a start date: the Monday of their first workout. */
function addMissingStartDates(db) {
  for (const p of db.prepare('SELECT id, created_at FROM programs WHERE start_date IS NULL').all()) {
    const first = db.prepare('SELECT MIN(assigned_date) AS d FROM student_workouts WHERE program_id = ?').get(p.id).d;
    setStartDate(db, p.id, first || p.created_at.slice(0, 10));
  }
}

const PROGRAM_COLUMNS = `p.id, p.name, p.filename, p.created_at AS createdAt, p.start_date AS startDate,
  (SELECT COUNT(*) FROM program_days d WHERE d.program_id = p.id) AS totalDays`;

/** The active default program (the one with no teams), used for anyone without a team program. */
function activeProgram(db) {
  return db.prepare(`SELECT ${PROGRAM_COLUMNS} FROM programs p WHERE p.active = 1
    AND NOT EXISTS (SELECT 1 FROM program_sports ps WHERE ps.program_id = p.id)
    ORDER BY p.created_at DESC LIMIT 1`).get() || null;
}

/** All active programs with their teams (an empty list = the default). */
function activePrograms(db) {
  return db.prepare(`SELECT ${PROGRAM_COLUMNS} FROM programs p WHERE p.active = 1 ORDER BY p.created_at DESC`).all()
    .map((p) => ({ ...p, teams: programTeams(db, p.id) }));
}

/**
 * The program a student follows on a date: an active program for one of their sports that is
 * in season that day (first by sport name), otherwise the default program.
 */
function programForStudent(db, studentId, today) {
  const { currentSeasons } = require('./sports');
  const seasons = currentSeasons(db, today);
  if (seasons.length) {
    const marks = seasons.map(() => '?').join(', ');
    const team = db.prepare(`SELECT ${PROGRAM_COLUMNS} FROM programs p
      JOIN program_sports ps ON ps.program_id = p.id
      JOIN student_sports ss ON ss.sport_id = ps.sport_id AND ss.student_id = ?
      JOIN sports sp ON sp.id = ps.sport_id
      WHERE p.active = 1 AND EXISTS (SELECT 1 FROM sport_seasons se WHERE se.sport_id = ps.sport_id AND se.season IN (${marks}))
      ORDER BY sp.name COLLATE NOCASE LIMIT 1`).get(studentId, ...seasons);
    if (team) return team;
  }
  return activeProgram(db);
}

function getProgramDay(db, programId, dayNumber) {
  const row = db.prepare(`SELECT day_number AS dayNumber, week, week_title AS weekTitle, week_note AS weekNote,
      weekday, title, kind, items FROM program_days WHERE program_id = ? AND day_number = ?`).get(programId, dayNumber);
  return row ? { ...row, items: JSON.parse(row.items) } : null;
}

// ---------- students ----------
function newToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function ensureToken(db, studentId) {
  const row = db.prepare('SELECT workout_token FROM students WHERE id = ?').get(studentId);
  if (row?.workout_token) return row.workout_token;
  const token = newToken();
  db.prepare('UPDATE students SET workout_token = ? WHERE id = ?').run(token, studentId);
  return token;
}

function resetToken(db, studentId) {
  const token = newToken();
  db.prepare('UPDATE students SET workout_token = ? WHERE id = ?').run(token, studentId);
  return token;
}

function summarize(db, row, program) {
  if (!row) return null;
  const day = getProgramDay(db, row.program_id, row.day_number);
  return {
    id: row.id,
    dayNumber: row.day_number,
    totalDays: program?.id === row.program_id ? program.totalDays
      : db.prepare('SELECT COUNT(*) AS n FROM program_days WHERE program_id = ?').get(row.program_id).n,
    label: day ? label(day) : `Day ${row.day_number}`,
    restarted: Boolean(row.restarted),
  };
}

/**
 * Called when a student signs in: today's workout from the shared calendar (once per day).
 * First visit = orientation & strength test; the session's last day = final test;
 * weekends and days before the session = no workout; after the session = "complete".
 * Returns { status: 'assigned' | 'complete' | 'none', workout }.
 */
function assignWorkout(db, { studentId, signInId, today }) {
  const program = programForStudent(db, studentId, today);
  if (!program || !program.totalDays) return { status: 'none', workout: null };

  const todays = db.prepare(`SELECT * FROM student_workouts WHERE student_id = ? AND assigned_date = ?
    ORDER BY id DESC LIMIT 1`).get(studentId, today);
  if (todays) return { status: 'assigned', workout: summarize(db, todays, program) };

  const where = sessionIndex(program, today);
  if (where.after) return { status: 'complete', workout: null };
  if (where.before || where.weekend) return { status: 'none', workout: null };

  const tested = db.prepare('SELECT 1 FROM student_workouts WHERE student_id = ? AND program_id = ? AND day_number = 1')
    .get(studentId, program.id);
  const { lastIndex } = schedule(program);
  const dayNumber = !tested ? 1 : where.index === lastIndex ? program.totalDays : where.index + 2;

  // Already logged that day (e.g. entered by a coach)? Use it rather than making a second one.
  const existing = db.prepare('SELECT * FROM student_workouts WHERE student_id = ? AND program_id = ? AND day_number = ?')
    .get(studentId, program.id, dayNumber);
  if (existing) return { status: 'assigned', workout: summarize(db, existing, program) };

  const id = Number(db.prepare(`INSERT INTO student_workouts
    (student_id, program_id, sign_in_id, day_number, assigned_date) VALUES (?, ?, ?, ?, ?)`)
    .run(studentId, program.id, signInId ?? null, dayNumber, today).lastInsertRowid);
  return { status: 'assigned', workout: summarize(db, db.prepare('SELECT * FROM student_workouts WHERE id = ?').get(id), program) };
}

/**
 * A coach entering a student's workouts (from their printout): every day of the active
 * session with its date and whether something is logged.
 */
function sessionDays(db, studentId, today) {
  const program = programForStudent(db, studentId, today);
  if (!program || !program.totalDays) return { program: null, days: [] };
  const { dates } = schedule(program);
  const rows = db.prepare(`SELECT id, day_number, assigned_date, completed_at, results FROM student_workouts
    WHERE student_id = ? AND program_id = ?`).all(studentId, program.id);
  const byDay = new Map(rows.map((r) => [r.day_number, r]));
  const days = [];
  for (let n = 1; n <= program.totalDays; n++) {
    if (n !== 1 && !dates.has(n)) continue; // the last workout day is replaced by the final test
    const day = getProgramDay(db, program.id, n);
    const row = byDay.get(n);
    days.push({
      dayNumber: n,
      label: label(day),
      date: row?.assigned_date || (n === 1 ? null : dates.get(n)),
      workoutId: row?.id ?? null,
      completed: Boolean(row?.completed_at),
      logged: Boolean(row?.results),
    });
  }
  const s = schedule(program);
  return { program: { id: program.id, name: program.name, totalDays: program.totalDays, start: s.start, end: s.end }, days };
}

/** Make sure a student has a workout row for a session day (for a coach to fill in). */
function ensureSessionWorkout(db, studentId, dayNumber, today) {
  const program = programForStudent(db, studentId, today);
  if (!program) return null;
  const existing = db.prepare('SELECT id FROM student_workouts WHERE student_id = ? AND program_id = ? AND day_number = ?')
    .get(studentId, program.id, dayNumber);
  if (existing) return existing.id;
  const { dates } = schedule(program);
  if (dayNumber !== 1 && !dates.has(dayNumber)) return null;
  // The orientation test has no fixed date: use today, or the session start if that's later.
  const date = dayNumber === 1 ? (today > program.startDate ? today : program.startDate) : dates.get(dayNumber);
  return Number(db.prepare(`INSERT INTO student_workouts (student_id, program_id, day_number, assigned_date)
    VALUES (?, ?, ?, ?)`).run(studentId, program.id, dayNumber, date).lastInsertRowid);
}

/** Where a student is in the active program, for the admin Students list. */
function progressFor(db, studentId, today) {
  const program = programForStudent(db, studentId, today);
  if (!program) return null;
  const last = db.prepare(`SELECT day_number FROM student_workouts WHERE student_id = ? AND program_id = ?
    ORDER BY assigned_date DESC, id DESC LIMIT 1`).get(studentId, program.id);
  if (!last) return 'Not started';
  return last.day_number >= program.totalDays ? 'Complete' : `Day ${last.day_number} of ${program.totalDays}`;
}

// ---------- logging results ----------
/** 1 rep max from the weight lifted for 6 reps to failure, rounded to the pound (null if none). */
function oneRepMaxFrom(weight) {
  const n = parseFloat(String(weight ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * ONE_REP_MAX_FACTOR) : null;
}

const str = (v, max) => (v == null ? '' : String(v).slice(0, max));

/** Keep only the expected shape, as short strings, for the given day. */
function cleanResults(day, input) {
  const items = Array.isArray(input?.items) ? input.items : [];
  const routine = routineFor(day.kind);
  const out = {
    notes: str(input?.notes, 1000),
    warmup: routine.warmup ? Boolean(input?.warmup) : false,
    cooldown: routine.cooldown ? Boolean(input?.cooldown) : false,
    items: [],
  };
  day.items.forEach((item, i) => {
    const r = items[i] || {};
    if (item.type === 'check') {
      out.items.push({ done: Boolean(r.done) });
    } else if (day.kind === 'weights' || day.kind === 'test') {
      const sets = Array.isArray(r.sets) ? r.sets : [];
      const entry = {
        sets: Array.from({ length: item.sets }, (_, s) => ({
          weight: str(sets[s]?.weight, 12).trim(),
          reps: str(sets[s]?.reps, 12).trim(),
        })),
      };
      // Testing days record the 1 rep max (calculated here, never taken from the browser).
      if (item.test) entry.oneRepMax = oneRepMaxFrom(entry.sets[0]?.weight);
      out.items.push(entry);
    } else {
      out.items.push({ done: Boolean(r.done), result: str(r.result, 40).trim(), notes: str(r.notes, 200).trim() });
    }
  });
  return out;
}

function lastTimeFor(db, studentId, workoutId, names) {
  const want = new Map(names.map((n) => [n.toLowerCase(), null]));
  const rows = db.prepare(`SELECT sw.results, d.items, d.kind FROM student_workouts sw
    JOIN program_days d ON d.program_id = sw.program_id AND d.day_number = sw.day_number
    WHERE sw.student_id = ? AND sw.id <> ? AND sw.results IS NOT NULL AND d.kind IN ('weights', 'test')
    ORDER BY sw.assigned_date DESC, sw.id DESC LIMIT 60`).all(studentId, workoutId);
  for (const row of rows) {
    const items = JSON.parse(row.items);
    const results = JSON.parse(row.results);
    items.forEach((item, i) => {
      if (item.type === 'check') return;
      const key = item.name.toLowerCase();
      if (!want.has(key) || want.get(key)) return;
      const r = results.items?.[i] || {};
      // A testing day's result is its 1 rep max.
      const max = item.test ? (r.oneRepMax ?? oneRepMaxFrom(r.sets?.[0]?.weight)) : null;
      if (max) { want.set(key, `1 rep max: ${max} lbs`); return; }
      const sets = (r.sets || []).filter((s) => s.weight || s.reps);
      if (sets.length) want.set(key, sets.map((s) => [s.weight, s.reps].filter(Boolean).join(' × ')).join(', '));
    });
  }
  return want;
}

function workoutDetail(db, studentId, workoutId, tz) {
  const row = db.prepare('SELECT * FROM student_workouts WHERE id = ? AND student_id = ?').get(workoutId, studentId);
  if (!row) return null;
  const day = getProgramDay(db, row.program_id, row.day_number);
  if (!day) return null;
  const results = row.results ? JSON.parse(row.results) : null;
  const lifts = day.items.filter((i) => i.type !== 'check').map((i) => i.name);
  const last = day.kind === 'weights' || day.kind === 'test' ? lastTimeFor(db, studentId, row.id, lifts) : new Map();
  const totalDays = db.prepare('SELECT COUNT(*) AS n FROM program_days WHERE program_id = ?').get(row.program_id).n;
  return {
    id: row.id,
    dayNumber: row.day_number,
    totalDays,
    date: row.assigned_date,
    restarted: Boolean(row.restarted),
    completed: Boolean(row.completed_at),
    label: label(day),
    weekTitle: day.weekTitle,
    weekNote: day.weekNote,
    kind: day.kind,
    ...routineFor(day.kind),
    oneRepMaxFactor: ONE_REP_MAX_FACTOR,
    items: day.items.map((item) => ({ ...item, lastTime: last.get(item.name.toLowerCase()) || null })),
    results: cleanResults(day, results || {}),
  };
}

function saveResults(db, studentId, workoutId, body, nowIso) {
  const row = db.prepare('SELECT * FROM student_workouts WHERE id = ? AND student_id = ?').get(workoutId, studentId);
  if (!row) return false;
  const day = getProgramDay(db, row.program_id, row.day_number);
  if (!day) return false;
  const results = cleanResults(day, body?.results || {});
  const completedAt = body?.completed === true ? (row.completed_at || nowIso)
    : body?.completed === false ? null : row.completed_at;
  db.prepare('UPDATE student_workouts SET results = ?, completed_at = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(results), completedAt, nowIso, row.id);
  return true;
}

function dashboard(db, token, today) {
  const student = db.prepare(`SELECT st.id, st.first_name AS firstName, st.last_name AS lastName,
      (SELECT GROUP_CONCAT(name, ', ') FROM (SELECT sp.name FROM student_sports ss JOIN sports sp ON sp.id = ss.sport_id
        WHERE ss.student_id = st.id ORDER BY sp.name COLLATE NOCASE)) AS sportName
    FROM students st WHERE st.workout_token = ?`).get(token);
  if (!student) return null;
  const program = programForStudent(db, student.id, today);
  const rows = db.prepare(`SELECT sw.*, (SELECT COUNT(*) FROM program_days d WHERE d.program_id = sw.program_id) AS total
    FROM student_workouts sw WHERE sw.student_id = ? ORDER BY sw.assigned_date DESC, sw.id DESC LIMIT 200`).all(student.id);
  const workouts = rows.map((r) => {
    const day = getProgramDay(db, r.program_id, r.day_number);
    return {
      id: r.id, date: r.assigned_date, dayNumber: r.day_number, totalDays: r.total,
      label: day ? label(day) : `Day ${r.day_number}`, completed: Boolean(r.completed_at),
      restarted: Boolean(r.restarted), current: Boolean(program && r.program_id === program.id),
    };
  });
  const lastInProgram = program && rows.find((r) => r.program_id === program.id);
  return {
    student,
    program: program ? { name: program.name, totalDays: program.totalDays } : null,
    // Finished once the last day has been logged, or its day has passed.
    complete: Boolean(lastInProgram && lastInProgram.day_number >= program.totalDays
      && (lastInProgram.completed_at || lastInProgram.assigned_date < today)),
    workouts,
  };
}

module.exports = {
  oneRepMaxFrom, ONE_REP_MAX_FACTOR, withTestDays, addMissingTestDays, saveProgram, activeProgram, activePrograms,
  programForStudent, programTeams, activateProgram, replaceProgramDays, getProgramDay,
  ensureToken, resetToken, mondayOf, schedule, sessionIndex, setStartDate, addMissingStartDates, sessionDays,
  ensureSessionWorkout, assignWorkout, progressFor, workoutDetail, saveResults, dashboard,
};
