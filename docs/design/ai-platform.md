# AI endpoints, todos, calendar, morning briefing — design draft

**Status:** 2026-09-02 — server layer built and verified (endpoints, todos, calendar, briefing job). Web UI drafted, awaiting product/UX review. iOS not started. QA review after implementation.
**Date:** 2026-09-02

One foundation and three things built on it. The endpoints are the only piece
the others cannot be built without, so they go first.

---

## 1. The AI endpoints (foundation)

A general "ask the model" API on the console, reusable by every feature below —
and by anything else on your private network.

### Non-streaming

```
POST /api/ai
{
  "prompt":  "…",                    // required
  "system":  "…",                    // optional
  "model":   "opus" | "sonnet" | "haiku",
  "effort":  "low" | "medium" | "high" | "xhigh" | "max",
  "web":     false,                  // allow WebSearch / WebFetch
  "json":    true                    // ask for JSON, parse defensively
}
→ 200 { "text": "…", "json": {…}?, "model": "…", "ms": 1234 }
```

### Streaming

```
POST /api/ai/stream        → text/event-stream
   event: delta   data: {"text":"…"}      // token deltas
   event: tool    data: {"name":"WebSearch"}
   event: done    data: {"ms":1234}
   event: error   data: {"message":"…"}
```

SSE rather than the WebSocket: an HTTP endpoint is curl-able, usable from
scripts and other apps on your private network, and does not need a chat session to
exist. The existing `/api/ws` stays for chats and terminals.

### Implementation

Reuse the Agent SDK the way `chat/engine.ts` already does, with
`pathToClaudeCodeExecutable: config.claudeBin` so it tracks the installed CLI.
One-shot `query()` per request rather than a persistent session.

**Default to no tools.** This matters more than it looks: a general AI endpoint
that can run Bash is remote code execution on the server for anyone holding the
session cookie. Tools are opt-in per request — `web: true` enables WebSearch and
WebFetch and nothing else.

How that is enforced, because the obvious way does not work: under
`permissionMode: 'bypassPermissions'` the CLI auto-approves everything and
`allowedTools` is never consulted. Verified by asking the endpoint to list its
tools with an empty allowlist — it returned Read, Grep, Glob, CronCreate,
SendMessage and WebSearch. Read alone would have exposed the secrets in
`~/.config/claude-console/env`. The working mechanism is `disallowedTools` set
to every tool the CLI exposes minus the requested ones, with a `canUseTool`
callback that denies by name as the backstop for tools added to the CLI later.
After the fix the reachable set is AskUserQuestion, EnterPlanMode, ExitPlanMode
and WaitForMcpServers — none of which touch files, shell, network or persistence.

Also needed: a concurrency cap (each call spawns a CLI process), a request
timeout, and the same cookie auth as everything else.

---

## 2. Todos

SQLite table + `GET/POST/PATCH/DELETE /api/todos`. Fields: text, done, due,
created, priority, and an optional `source` so a briefing can file something
without it being confused with something typed by hand.

UI in web and iOS. Nothing clever — the value is that the briefing can read it.

---

## 3. Calendar

SQLite table + `/api/events`. Local-first: events created in the console.

**Open decision** (below): whether it also subscribes to an external calendar.
Local-only is a day's work; Google sync is OAuth, token refresh, and a
noticeably larger surface.

---

## 4. The morning briefing (dynamic popup)

A scheduled job — systemd timer, ~06:00, time configurable — that calls the AI
endpoint with web search on, and writes a briefing row for the day:

- a greeting,
- what is happening in the technical world worth knowing,
- today's events and the todos that actually matter,
- one concrete nudge.

Stored per date in a `briefings` table, served at `GET /api/briefing/today`.
Web and iOS show it once on the first open of the day, dismissible, and
re-openable from a menu — it should never become a modal you fight.

Generating it on a timer rather than on first open matters: it takes tens of
seconds with web search, and nobody wants to watch a spinner before their
dashboard.

If the job has not run — the machine was off overnight, say — the popup generates on demand the first time it is asked for, and says
plainly that it is doing so.

---

## Decisions

| Decision | Settled |
| --- | --- |
| AI backend | **Installed `claude` CLI** — no API key, existing subscription. Kept behind a small interface so a key is a config change later, not a rewrite. |
| Calendar | **Local + ICS subscriptions.** Local events in SQLite; subscribed calendars mirrored read-only from secret ICS URLs (Google, or any Apple/CalDAV calendar published as ICS). No OAuth, no tokens to refresh. |
| Briefing scope | **Configurable topics in two halves**, technical and world: `[briefing] topics` in `config.ini` seeds them, and they are edited in the UI. |

### Briefing scope, as settled

Two halves, and the prompt should keep them visibly separate rather than
blending them into one stream:

- **Technical** — for example AI/LLM releases, developer tooling, and general
  tech.
- **World** — for example national politics and significant world news.

The second half needs a harder editorial line than the first. "Important
politics" is not a search query, and a naive prompt returns outrage-shaped
filler. The prompt should ask for *what changed and why it matters*, cap the
count, and prefer nothing over padding on a slow day.

---

## Order

1. `/api/ai` and `/api/ai/stream`, with the tool lockdown and a concurrency cap.
2. Todos — small, and gives the briefing something real to read.
3. Briefing job + popup, web first, then iOS.
4. Calendar, scoped by the decision above.

Each step is useful before the next one exists.

---

## Implementation notes (things learned building it)

- **Do not name a table `events`.** The chat event store already owns that name;
  `CREATE TABLE IF NOT EXISTS events` silently did nothing and the index on
  `start` crash-looped the service at boot. The calendar table is
  `calendar_events`.
- **Tool lockdown needs `disallowedTools` + `canUseTool`**, not `allowedTools`
  — see section 1. Verified reachable set after: AskUserQuestion,
  EnterPlanMode, ExitPlanMode, WaitForMcpServers.
- **SSE abort must watch the response socket**, not `req.raw` — on a POST the
  request stream closes as soon as the body is read.
- The server binds to the `[server] host` address only; `127.0.0.1:8877` answers
  only when that is the bind address or `[server] localhost = true`.

## Calendar subscriptions

`CALENDAR_ICS_URLS` (env file, comma-separated) points at one or more secret ICS
addresses. A timer re-fetches every `[calendar] refresh_minutes` (default 30) and
replaces that feed's mirror inside a window of `past_days`/`future_days`
(7 / 120). Events added on the phone appear here on their own — there is no
re-import step.

  · The URL is a credential, so it lives in the env file (mode 600), never in
    config.ini, and `/api/calendar/feeds` never returns it.
  · Subscribed rows carry `source = ics:<hash>` and are refused by PATCH and
    DELETE with 409 — an edit here would be undone by the next refresh.
  · A failed fetch keeps the last good mirror rather than emptying the calendar.
  · Recurrence is expanded with node-ical, honouring EXDATE and per-occurrence
    overrides. Verified against a real feed mixing ended and still-live yearly
    rules: the ended ones produce nothing, the live ones resolve correctly.
  · Google regenerates the feed on its own schedule, often hours behind. Right
    for a briefing; wrong if this were the primary calendar.

## Risks

1. **The endpoint is an execution surface.** Defaulting to no tools is the whole
   mitigation. Worth being deliberate about, not incidental.
2. **A machine that sleeps** will miss the 06:00 timer often. On-demand
   generation covers it.
3. **Briefing quality decays** if the prompt is vague. It should read the todos
   and calendar and say something specific, or it becomes a horoscope nobody
   reads by week two.
4. **Spawn concurrency.** Several features calling `/api/ai` at once each start
   a CLI. The cap is not optional.

## The day-by-day loop

The briefing was built as a digest with a nudge on the end. That is not what
was wanted: something that helps you grow a little each day, that is different
every morning, made fresh with AI, gamified and interactive. A digest with
twelve fixed colour themes and a streak counter meets none of those. This
section is what does.

### The look is made, not picked

Each morning the model returns a `palette` (two hues and a saturation) and an
`art` block — a small abstract drawing of the day as a list of shapes in a
100×60 box. The client derives the three theme tokens from the palette at fixed
lightness, so any hue reads on the dark page, and renders the shapes as real SVG
elements with numeric props (`web/src/components/BriefArt.tsx`). Nothing the
model wrote is parsed as markup: colours are tokens (`a`, `b`, `ink`, `wash`),
coordinates are clamped, a path's `d` may contain only path grammar. The prompt
carries the last week's hues and motifs so tomorrow's differs. A pinned theme
in settings still wins.

### Learn, reflect, yesterday — with memory

- **Learn**: one concept from the tech topics, not a news item, taught in a
  paragraph. "Got it" is a read under a `learn:` key. The prompt lists the last
  three weeks of lessons so none repeats.
- **Reflect**: one specific question. The answer is stored in `reflections`,
  fed to the next morning's prompt, and the model replies to it in one line
  (`reflect.reply`). This is the only place the briefing reads what you wrote.
- **Yesterday**: the model gets the real records — todos finished, quest state,
  items read, whether the lesson was opened, whether a reflection was written —
  and writes one honest sentence. It cannot invent a detail; the numbers sit
  under it in the panel.

### Reactions teach it your taste

Thumbs on any item write to `item_reactions`. The prompt receives the last two
weeks as "more like these" / "less like these". This is the interactive form of
"configure what news I like": the topic list says what to cover, the thumbs say
what worked. "Save" turns an item into a todo due today, with its link.

### Points and badges are computed, never stored

`store.progress()` derives XP from the tables that already exist: a finished
quest 50, a kept habit 10, a quest step 10, a reflection 15, a lesson 8, a read
3. Levels are quadratic (`100·n²`). Twelve badges are rules over the same data —
counts, quest streak milestones, the best habit streak. Nothing can drift from
the todos and quests it describes, and a rewrite cannot take credit away.

### A quest you accepted is the quest

Found while verifying: a regenerate replaced the day's quest, and the Done
button then sat on a different title — the finished quest lost its credit.
`present()` now overlays the accepted quest from `quest_log` on whatever the
payload proposes, the prompt tells the model the quest is already set, and the
quest route refuses to rename an accepted row. Steps come from the live todos,
so the panel is unaffected.

### New sections migrate into saved layouts

`sections` is a saved list, so a section added later was invisible to anyone who
had ever saved settings — which, when this shipped, was every existing layout.
`sectionsKnown` records what existed at the last save; anything newer is
inserted after its nearest older neighbour that is still shown. Saves before
the field existed are taken to have known the original four.
