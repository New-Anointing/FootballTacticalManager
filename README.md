# Football Tactical Manager

A web app for coaches and managers to **design, animate and analyse football tactics**, from 4v4 (3 outfield players + goalkeeper) up to 11v11.

## Phase 1 features

- **Formations and tactics for 4v4 → 11v11.** Each format gets the right pitch size (futsal court, 7-a-side, 9-a-side, full size) and a set of formations; offside is on by default from 8v8 up.
- **Movement editor.** Drag players into a starting shape, then build the move step by step:
  - **Run**: multi-waypoint runs (dashed arrows).
  - **Pass / Cross / Dribble / Shoot / Clear**: ball actions (solid arrows), with adjustable release timing.
  - A coaching note and an **expected outcome** per step (keep the ball, progress, switch play, create a chance, score, win it back, clear).
  - **Previous-step shadow**: while editing step 2 onwards, the previous step's players and arrows are shown as a blurred shadow, so you can see where everyone came from. Toggle it with the **Prev step** button, the `H` key or in Settings.
  - Undo/redo and keyboard shortcuts (`V R P C D S L` tools, `Space` play, `←/→` steps, `H` shadow, `Ctrl+Z`).
- **Animation.** Play the tactic back with timed passes and lofted crosses; scrub, change speed and loop. **Present** mode shows a full-screen view with captions for players.
  - **Realistic motion**: players accelerate from a standstill (about 10 m in 1.8 s), keep their speed when a run carries on into the next step, arrive at pace and pull up, or set off early to time a run. They only slow down to stop or turn, so the team flows instead of stopping together at every step. In open play the clip starts with players already moving; at set pieces they start from a standstill.
- **3D view.** Switch the pitch to **3D** (top-left of the toolbar) to watch a tactic as a match: players in kit run, turn and accelerate with the same realistic motion, the ball flies for crosses and lofted passes, and the step's runs and passes are drawn on the grass. Pick a camera (TV, Tactical, Behind goal, Follow the ball, Top) or drag to look around (Free); Names and Arrows can be switched off. It works in playback, step by step and in Present mode; editing stays in 2D. The 3D engine (three.js) is only downloaded the first time 3D is opened.
- **Realistic players.** Script only the key runs; the engines move everyone else like a real team:
  - **Team defending** (*Make opponents react*): one player presses the ball, approaching from the inside to show the carrier down the line and only once the pass is played. One more blocks the most dangerous passing lane. The rest hold a compact zonal shape that slides, steps up and drops with the ball, and runners are tracked a metre or two goal-side. Nobody but the presser crowds the ball, and the back line holds the edge of the box until the ball gets there. At set pieces near their own goal (corners, wide free kicks, kick-ins), the box defence holds its zones, markers stay with their men and the keeper covers the near post without leaving the goal mouth.
  - **Team support** (*Move my team with the play*): the team on the ball moves as a unit. The back line pushes up behind the ball as rest defence, full-backs and midfielders support, the far side tucks in, runners attack the near post, far post, penalty spot and cutback zone when the ball goes wide, and the keeper sweeps behind a high line.
  - Both work for either side, so the same engines defend your team when the opponent has the ball. Scripted runs are never changed.
  - Players run round each other, not through each other: a final pass bends any engine run that would cross an opponent or team-mate mid-step, without crowding the ball or doubling up on an attacker.
  - Nobody the engines move sprints faster than a footballer can from the speed they're carrying: a defender who was standing still reacts and gets as far as they really could.
- **Analysis mode.** A rule engine replays every step and judges the tactic:
  - realistic running, dribbling and pass speeds, judged on each run as it is actually played (a run from a standing start needs more time than one already at full speed); the fix offers the step length that makes it possible
  - passing lanes checked against *moving* defenders (interceptions and risky lanes)
  - offside at the moment the ball is played
  - pressure on receivers and dribbles into defenders
  - shot quality (a simple xG model)
  - width, depth, crowding, rest defence and safe passing options
  - defensive shape: players goal-side of the ball, unmarked attackers, a stretched block
  - realism: opponents who stand still, nobody pressing the ball, two defenders crowding one player or the carrier, players running on top of each other mid-step, and team-mates left behind while the ball goes forward
  - the Laws at set pieces: restart distances (9.15 m in 11v11, 5 m in futsal) and kick-off positions, plus players starting on top of each other
  - whether each step achieves its expected outcome

  Findings give a 0–100 score and grade. Click a finding to jump to its step and highlight the players; some come with a one-click **Fix**, such as a safer receiver, a longer step, an earlier release, making the opponents react or moving the team with the play.
- **Assistant coach.**
  - *Generate attacking move*: continues the tactic with support runs that look for space, safe passes, carries, lofted balls over a block and a finish. Every proposed step is checked by the analysis engine first.
  - *Generate press*: the nearest player presses the ball, the next players screen the passing lanes and the rest shift across.
  - Formation advice against the opponent's shape, coaching points drawn from the analysis, and related library tactics.
  - **Optional AI coach (Claude):** add an Anthropic API key in Settings to ask questions about the tactic in plain language. The key stays in your browser.
- **Tactics board.** Switch the top bar to **Board** for a free, static board like a magnetic one in the dressing room: no steps and no animation.
  - Drag players, the ball, cones, poles, mini goals and mannequins anywhere. Drag a box to select a group (for example the back four) and move it together; *Make a line* and *Spread evenly* tidy a selected line.
  - **Squad and bench**: give players numbers and names, drag them (or tap *Place*, then the board) from the bench onto the pitch, and drag them off the board to send them back. *Line up* puts either team into any formation.
  - **Draw**: run (dashed), pass (solid) and dribble (wavy) arrows, straight or curved, starting from a player; freehand pen, lines, shaded zones and text notes, in six colours. The eraser taps or scrubs things away.
  - Full pitch or either half, any format from 4v4 to 11v11; the layout turns vertical automatically on a phone held upright.
  - Several saved boards, undo/redo, **Export PNG** to share with players, and **Present** for a full-screen board you can still draw on.
  - **Open on board** (in the Tactics toolbar) copies the moment on screen, with its runs and pass, onto a new board.
  - **3D board**: the **2D / 3D** switch at the start of the board toolbar shows the board on a 3D pitch: players in kit stand idle (breathing, looking at the ball, or facing their set angle), with the ball, cones, poles, mini goals and dummies, and every arrow, line, zone and note painted on the grass. It follows the board's pitch size, full pitch or half, and upright layout. Cameras: TV, Tactical, Top, Behind goal, a slow Orbit, Free (drag / pinch), and Player: tap any player to see the board through their eyes (or over their shoulder). Drawing and editing stay in 2D; turn on **Move** in 3D to drag players across the grass (one undo step each). Works in Present mode, and loads on demand like the tactics 3D view.
- **Tutorials.** First-time visitors get a welcome screen offering a short guided tour; the **?** button at the top replays any tour and lists the keyboard shortcuts. A spotlight walks through each part of the screen with Back / Next (or the arrow keys), and works on phones too.
  - *Quick tour* (2 min): the whole app, from the library to the analysis, the assistant coach and the board.
  - *Build your first tactic* (4 min, hands-on): it waits while you drag a player, add a step, draw a run and a pass, write a coaching note and press Play, then shows the analysis.
  - *The tactics board* (2 min): pieces, arrows and drawing, squad and bench, line-ups, boards, export, present and the 3D board.
- **Accounts and sync (optional).** The app works fully without an account, saving in the browser as before. **Sign in** (top right) to create a free account with an email and password; your tactics and boards then sync to the account and appear on every device you sign in on.
  - Changes go up a couple of seconds after you make them; the app checks for changes from other devices every minute, when you come back to the tab and when the connection returns. Working offline is fine: changes wait and sync on reconnect. The dot on the account button shows the status (green: up to date, amber: changes waiting or offline, red: a problem).
  - If two devices edit the same tactic, the later edit wins; deleting on one device deletes everywhere. Built-in library tactics are never uploaded, and neither are settings or the Claude API key.
  - The first time you sign in on a browser that already has work, the app asks whether to add it to your account. Signing out puts the browser's own work back.
  - **Password & account** in the account menu changes the password (signing out your other devices) or deletes the account and everything in it. There is no password reset by email yet.
- **Sharing with other coaches.** No more sending JSON files: press **Share** (top bar) in Tactics or Board mode to share what you have open.
  - First choose a **username** (3–20 letters, numbers or underscores), and optionally a display name and short bio, from the account menu (**Choose a username / Edit profile**). Your email is never shown to anyone.
  - Pick who can see it: **Public** (on your profile and in your followers' feeds), **Followers only** (signed-in followers) or **Unlisted** (anyone with the link). A share is a copy of the tactic or board as it was when you shared it; **Update share** republishes your latest version, and you can change who can see it or **Stop sharing** at any time (the link then says it is no longer shared).
  - Each share has a link (`#/s/<id>`) with **Copy link**. Public and unlisted links open for anyone, even without an account. A shared tactic opens read-only and can be played in 2D or 3D with its steps and analysis; a board opens read-only. **Save a copy** adds it to your own tactics or boards (into this browser when signed out, synced when signed in) without replacing what you have open. Shares can be liked, and show how many times they were saved.
  - **Feed** (top bar, `#/feed`) lists recent shares from people you follow, newest first; **Discover** lists everyone's public shares. Find coaches by username or name there, open their profile (`#/u/<username>`) to see their shares and follower counts, and **Follow** them.
- **Admin portal.** The account whose email matches the server's `ADMIN_EMAIL` setting gets **Admin portal** in its account menu (`#/admin`): totals (users, active in the last 7 and 30 days, tactics, boards), sign-ups per day for 90 days, a searchable, sortable user table with each user's tactics and boards and the option to disable, re-enable or delete an account, and recent activity (sign-ups, sign-ins, tactics and boards created, shares and follows). It also counts shares, follows and profiles, and lists recent shares with their owner, with a **Remove** button that takes a share down. Passwords are never visible to anyone.
- **Library.** Built-in tactics for every size of game, based on common coaching patterns and played against a defence that presses and tracks:
  - 4v4 wall pass and third-man run
  - futsal kick-off (ala isolation), futsal kick-in, and beating the press through the pivo
  - 6v6 passing pattern (unopposed)
  - 7v7 2v1: dribble inside while the full-back overlaps
  - 9v9 overload and switch
  - 11v11 build-up against a 4-4-2 press (the 6 drops in), 4-4-2 counter behind the full-back, 4-3-3 touchline pressing trap, and a short corner with a cutback

  Every preset is tested to analyse at grade A with no realism problems. Editing a built-in tactic saves your own copy. Tactics are saved in the browser and can be exported or imported as JSON files to share.

## Running it

```bash
npm install
npm run dev        # http://localhost:5173 (no accounts: the app runs locally only)
npm run dev:api    # the same, plus /api on an in-memory database to try accounts and sync
npm test           # engine and analysis tests
npm run build      # production build in dist/
```

`scripts/tune-presets.ts` is a development tool that re-tunes the built-in tactics (release timing, step length and receiver positions) after engine changes: `npx vite-node scripts/tune-presets.ts [preset-key]`.

## Server, database and accounts

The site is hosted on Vercel. `api/index.ts` is a single serverless function that serves every `/api/*` route (see `vercel.json`); the code lives in `server/` and talks to Neon Postgres over Neon's HTTP driver. The tables are created automatically on the first request (`server/db.ts`).

| Setting (Vercel environment variable) | Purpose |
|---|---|
| `FTM_DATABASE_URL` | Neon connection string (added by the Neon integration) |
| `ADMIN_EMAIL` | The one email address whose account can open the admin portal |

Security: passwords are hashed with scrypt (N=2^15, r=8); sessions are random tokens stored only as SHA-256 hashes and sent as `__Host-` cookies that are httpOnly, Secure and SameSite=Lax, lasting 30 days from last use; sign-in is limited to 8 failed tries per email and 30 per address every 15 minutes and sign-up to 10 per address per hour (counted in the database by hashed key); sign-in errors are the same for unknown emails and wrong passwords; state-changing requests must be JSON from the site's own origin; admin rights are checked on the server on every admin request; disabling an account signs it out everywhere. Tests (`server/__tests__`) run the real handlers against an in-memory Postgres (PGlite).

Sharing (`server/social.ts`): every permission is decided on the server from the session. Followers-only shares need a signed-in follower; only the owner can update or stop a share; disabled accounts' profiles and shares disappear. Shared data is rebuilt from the known fields of a tactic or board only (`server/shareData.ts`), so settings, API keys and anything else are never stored, and is capped at 512 KB and 300 live shares per user. Sharing and share updates are limited to 60 an hour per user, follows and unfollows to 60, likes to 200 and profile changes to 20. Public answers never include email addresses. Deleting an account deletes its shares, follows and likes.

Endpoints: `GET /api/health`, `GET /api/auth/me`, `POST /api/auth/signup|signin|signout|password|delete`, `POST /api/sync`; sharing: `GET|POST /api/profile`, `GET /api/users?q=`, `GET /api/users/:username` (+ `/shares`, `/followers`, `/following`), `POST|DELETE /api/users/:username/follow`, `POST /api/shares`, `GET /api/shares/mine`, `GET|POST|DELETE /api/shares/:id`, `POST|DELETE /api/shares/:id/like`, `POST /api/shares/:id/saved`, `GET /api/feed`, `GET /api/discover` (lists take `?before=<next>` to page); and for the admin `GET /api/admin/stats|users|events|shares`, `POST /api/admin/users/:id` (disable/enable), `DELETE /api/admin/users/:id` and `DELETE /api/admin/shares/:id`.

## Project layout

```
src/
  model/        data types, pitch dimensions, formations, board-state simulation
  engine/       animation, geometry, passing options and xG, analysis, assistant coach,
                team defending (defence.ts), team support (support.ts), both together
                step by step (teams.ts), run de-confliction (deconflict.ts) and
                player motion: acceleration, carried speed and braking (motion.ts)
  presets/      built-in tactics (written in pitch fractions so they scale to any pitch)
  ai/           optional Claude coach (loaded only when used)
  components/   React UI: pitch (SVG), toolbar, timeline, panels, dialogs
    board/      the free tactics board: canvas, toolbar, squad/bench, properties, PNG export
  store.ts      Zustand store for animated tactics, with undo/redo, saved to localStorage
  boardStore.ts Zustand store for tactics boards (saved separately)
  account/      account menu and dialogs, API client, sync engine (sync.ts) and its merge logic (syncLogic.ts)
  admin/        admin portal (loaded only when opened)
  social/       sharing: share and profile dialogs, routes (#/feed, #/u/…, #/s/…), and the feed,
                profile and shared-item pages (loaded only when opened)
  tutorial/     guided tours (tours.ts), spotlight overlay, welcome and help dialogs
  three/        3D view: scene (stadium, players with a running animation, ball, cameras),
                pitch texture, and the camera / animation maths (views.ts)
                boardScene.ts maps a board to the scene; marksTexture.ts paints its drawings
                (geometry shared with the 2D board in model/boardDraw.ts)
server/        API: auth, sessions and rate limits, sync, profiles / follows / shares, admin, schema (Postgres)
api/           the Vercel function that hands /api requests to server/
```

Coordinates are in metres. The home team (your team) always attacks to the right.

## Phase 2 (planned)

Upload match video and analyse it against these tactics. `Tactic.source` is already reserved for a video reference and time offset, so scenarios can be linked to video clips.
