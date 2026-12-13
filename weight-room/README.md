# Weight Room Sign-In

A simple kiosk app for the weight room. Everything requires a login. Students sign up once, then sign in each visit by typing
their name and picking it from a list. An admin page shows who came in, and one **Notify Coaches**
button emails each sport's coaches a list of their athletes who signed in.

- **Kiosk** (`/`): set it up on an iPad at the door.
  - **Sign Up:** first name, last name and their sports (as many as they play; in-season sports are
    listed first). Signing up also signs the student in
    for their first day ("Sign-up Successful! You are now signed in for your first day!").
  - **Sign In:** type part of your name, tap it, tap **Sign In**. The sign-in time is saved.
    Their sports are shown; **Change** lets them update them. Signing in twice on the same day
    doesn't create a duplicate.
- **Admin** (`/admin`, staff and admins only; kiosk accounts never see the Admin link):
  - **Sign-ins & Notify:** today's sign-ins (or any day), a preview of each coach's email,
    and the **Notify Coaches** button. Each send covers the sign-ins since the last send; afterwards
    everything is cleared (including sports with no coach email), so nothing is sent twice.
  - **Sports, Seasons & Coaches:** set when Fall, Winter and Spring run (once, for the whole school),
    add sports, mark each one Fall / Winter / Spring (any combination) and Boys / Girls, and add coaches.
    Tap a sport to expand it. **Import Sports & Coaches** at the bottom takes a pasted list
    (season headings, sports, "Head Coach:" lines) and adds everything at once without duplicates.
    A coach's email is optional at first; coaches without one show **No email** and aren't emailed
    until you add it.
    Coach emails go to the coaches of every sport a student plays.
  - **Workouts:** upload a workout program (PDF or Word), preview every day, choose the session's
    start date (a Monday) and, optionally, the teams it's for, then make it active. A program with no
    teams is the **default** for everyone; a team program (e.g. Baseball) is used instead by players of
    that sport while it's in season. Each active program can have its start date changed or be
    **replaced with an edited file**: same program, start date and logged workouts, so everyone stays
    on the same day.
  - **Students:** fix names or sports, see where each student is in the program, **Enter Workouts**
    for a student from their printout (every day of the session, logged or not), open their workout
    page, or give them a new workout link.
  - **Personal Bests:** every tested student's starting and current estimated 1 rep max for bench,
    squat and deadlift, combined weight, weight increase and percent increase, filterable by sport,
    with a totals row. Starting = first-ever test, Current = most recent; after one test only
    Current is filled in. The totals percent is total increase ÷ total starting weight.
    **Export CSV** downloads what's shown (the current sport filter, with the totals row).
  - **Hall of Fame** (button at the top): top 5 boys and top 5 girls by combined best lifts, with
    the % increase for each lift. Boys/girls comes from the student's sports: set it with the
    Boys/Girls toggle on each sport (sports with "Boys" or "Girls" in the name are set automatically).
    Sports left unset (e.g. coed) don't count; a student whose sports say both isn't listed.
    **Export CSV** downloads both lists.
  - **Email History:** what was sent and to whom.
  - **Users** (admins only): add people and choose their role. See below.
  - **My Account:** change your password.

## Daily workouts

1. On the admin page, open **Workouts**, choose the program file and tap **Preview**. Check the days,
   then tap **Make Active**.
2. When a student signs in, the kiosk shows today's workout and a **QR code**. Scanning it opens the
   student's own workout page on their phone (no login; the link is private to them). It shows only
   their name, sport, today's workout form (weight and reps for each set, or done/time for running
   drills) and their workout history, plus what they lifted last time for each exercise.
3. Everyone follows the same 8-week calendar from the session's start date: Week 1 Monday is the
   start date and workouts run Monday to Friday, so on any date every student gets that date's
   workout. Weekends and days before the start have no workout.
   - Each student's **first visit** is orientation and strength testing: an "Orientation completed" checkbox plus Bench
     Press, Squat and Deadlift for 6 reps to failure. The page shows the estimated 1 rep max
     (weight × 1.18, since 6 reps is about 85% of a 1 rep max).
   - The **final strength test** replaces the session's last workout day (Week 8 Friday) for everyone,
     showing each student's first test as "last time".
   - These two days are added to every program automatically, so the 40-day football program is 42 days.
   - **Warm-up** (every day): Easy Jog, High Knees, Butt Kicks, Walking Knee Hugs,
     Walking Lunge with Twist, Frankenstein's, Lateral Shuffle, Inchworm to Spiderman, Arm Circles,
     Body Weight Squats. **Cool-down** (every day): Hamstring Stretch, Half-kneeling hip flexor
     stretch, Figure-4 Glute Stretch, Butterflies, Calf/Achilles Stretch, Cross-body shoulder
     stretch, Child's Pose. Each shows as a numbered list with one checkbox to mark it done.
     (They are set in `src/workouts.js`.)
4. After the last day they see **Program complete** until a new program is made active. Making a new
   program active starts everyone at Day 1 on their next sign-in.

**File format.** Each workout needs a heading like `Monday: Weights` or `Day 3: Lower Body` at the
start of its table. A weights table's header includes "Sets x Reps", and each row has the exercise
and its sets × reps (an `A1`-style code in front and a `*` for priority lifts are optional). A
running table's header includes "Plan", and each row has the drill and its plan. A line like
`Week 2: Foundation` labels the weeks. Workouts are used in the order they appear.

If a student's link is shared, use **New Link** on the Students tab; the old link stops working and
they get the new QR code next time they sign in.

## Light and dark mode

Every page has a **Dark mode** switch at the top. It starts with the device's setting; once someone
flips it, that choice is remembered on that device for every page until they flip it again.

## Accounts and roles

On the kiosk, the **Admin** link only shows when a staff or admin account is logged in, and it asks
for that account's password before opening the admin page.


| Role  | Can do |
|-------|--------|
| Admin | Everything, including adding, editing and removing users |
| Staff | Everything except managing users |
| Kiosk | Only the student sign-in screen. Use this for the iPad at the door. It stays logged in for 6 months. |

The first admin account is created from `ADMIN_EMAIL` / `ADMIN_PASSWORD` the first time the app
starts. After that, those settings are ignored: add and manage everyone from the **Users** tab.
Staff and admin logins last 14 days.

## Run it

Requires Node.js 22.13 or newer.

```bash
cd weight-room
npm install
cp .env.example .env      # then set ADMIN_EMAIL, ADMIN_PASSWORD (and email settings)
npm start                 # http://localhost:3000  and  http://localhost:3000/admin
npm test
```

Data is stored in a SQLite file at `data/weight-room.db`. Back it up by copying that file.

## Setting up email

Until SMTP settings are filled in, **Notify Coaches** shows a preview and sends nothing.
Any SMTP account works:

- **Gmail / Google Workspace:** turn on 2-step verification, create an
  [App Password](https://myaccount.google.com/apppasswords), then set `SMTP_HOST=smtp.gmail.com`,
  `SMTP_PORT=587`, `SMTP_USER` and `SMTP_PASS`.
- **School email or a sending service** (SendGrid, Mailgun, Postmark…): use the SMTP host,
  port, username and password they give you.

## Hosting on Render

The repo includes a `render.yaml` Blueprint, so you can set it up from a browser (an iPad works).

1. Sign up at [render.com](https://render.com) and connect your GitHub account.
2. Go to **New → Blueprint** and pick this repository (it deploys the `main` branch).
3. Fill in the settings it asks for: `ADMIN_NAME`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` (your
   admin login), plus the email settings (leave them blank for now if you like).
4. Click **Apply**. After a few minutes your app is live at `https://weight-room-xxxx.onrender.com`.
5. Log in there with your admin email and password.

**Automatic deploys:** every time something is merged into `main` that changes the app, GitHub runs
the tests, and once they pass Render deploys the new version on its own. If the tests fail, the
live site stays on the last good version.

Cost: the database lives on a persistent disk, which needs Render's paid **Starter** instance
(about $7/month plus $0.25/month for the 1 GB disk). Render's free tier would erase the data on
every restart. Render backs up the disk daily.

Any other host with a persistent disk works too (Railway, Fly.io, a VPS). Set the variables from
`.env.example`, including `SECURE_COOKIES=true` and `TRUST_PROXY=true` behind https.

On the iPad, open the site in Safari and use **Share → Add to Home Screen** for a full-screen kiosk.
Use **Settings → Accessibility → Guided Access** to lock the iPad to the app.

## Privacy note

Nothing is visible without logging in. On the kiosk iPad, anyone at the door can search student
names, because type-ahead sign-in needs that. Kiosk accounts can't see the Admin link or open the admin page.
