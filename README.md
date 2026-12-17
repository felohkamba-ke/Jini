# Jini

A personal assistant that lives on your phone, shows its work, asks before it acts, and can undo.

Most assistants are a black box: you ask, things happen, you hope. Jini works like a workshop with a job card for every task.

- **It asks first.** Every action Jini wants to take shows up as a work order. You allow it once, allow it always, or deny it. Anything that sends data off your device asks every time, in every mode, and "always allow" can never be saved for it.
- **It keeps a Log you can trust.** Each entry is chained to the one before (SHA-256). Change or delete one and the **Log** seal turns red.
- **It can undo.** Changes to your memories, notes and tasks can be reversed from the Log.
- **It is yours.** Data stays in your browser. No account, no server, no tracking. Export everything as one encrypted vault file (AES-256-GCM, key from your passphrase with PBKDF2, 310,000 rounds). API keys are never put in a vault.
- **The AI is replaceable.** Offline built-in commands, Ollama, LM Studio, OpenRouter, Groq, OpenAI, Anthropic, or any OpenAI-compatible address. Switch any time. Your data and Log stay.
- **No build step, no dependencies.** Plain JavaScript modules. Installable as an app from the browser menu.

## What is in it (v0.3)

Jini stands on its own. It depends on no other private project and works with no outside company.

- **Safety engine:** a risk checker that can only add questions, earned trust (Jini may *suggest* "always allow" after 10 clean approvals, never for anything that leaves your device), a data ledger (who Jini talked to, how much, why, never what), a Guardian that watches the Log, a tool-less reader for untrusted text, and a **kill switch** that locks everything until you unlock it. See `JINI-CONSTITUTION.md`.
- **Care (Jini looks after itself):** health checks, small safe self-repairs with undo, a self-test with 12 prompt-injection attacks (English and Swahili), a log-based "ways I could work better" list, lessons from your corrections, and **safe self-update**: new versions are downloaded and fingerprint-checked, switched on only by you, tested by Jini on first start, and rolled back automatically if they fail or cannot even start.
- **Memory v2:** facts with history ("what was true in March?"), people with all their names, a small always-on core memory, a daily tidy-up that only proposes, one search box over everything.
- **Reach:** Telegram (approve from chat, never unlock from chat), signed webhooks, cron and folder triggers, quiet hours.
- **Hands on real things:** real folders you choose (confined, deletes go to a trash you can undo), Word/Excel/CSV read and write, a browser with a mandatory site allow-list.
- **Voice and calls:** local speech-to-text and text-to-speech (nothing goes to Google), calls and texts through Twilio with an "essential contacts always get through" rule, and spoken approval where anything unclear means no.
- **Phone control (optional, off by default):** a bridge to a companion app, with a deny-list for banking, money, password and authenticator apps. See `docs/DEVICE-BRIDGE.md`.
- **Brain, hands, missions, Core:** as in v0.2 (streaming, spending limits, rules, sandboxed code, web search, MCP, missions with specialists, and a server for always-on work).

**What is proven and what is not:** see `docs/REQUIREMENTS.md`. In short: everything above is covered by automated tests (169) and a real-browser check, except the pieces that need real hardware or accounts (a real Android phone, live Twilio, a real microphone, live Telegram), which are built to their protocols and tested against simulations only.

## Try it

Open the hosted page (GitHub Pages, once enabled in the repo settings) and choose **Add to Home screen**. Or run it locally:

```sh
python3 -m http.server 8000   # any static server works
# open http://localhost:8000
```

Out of the box Jini runs in **offline mode** with no AI: `remember ...`, `task: ...`, `note: ...`, `calc ...`, `/morning-brief`. Add a model in **Settings** for open-ended help.

## What Jini can do today

| Tool | Risk | What it does |
|---|---|---|
| remember, recall, forget | write / read | Lasting facts. Answers cite the memory they used. |
| note_add, note_search | write / read | Notes with offline search |
| task_add, task_list, task_done | write / read | A simple task list |
| calc | read | A safe calculator (no `eval`) |
| time_now | read | Date and time |
| web_fetch | **external** | Reads one public https page. Blocks local and private addresses. Always asks. |

**Skills** are short lists of tool calls (`/morning-brief`). **Routines** run a skill on a timer, only while the page is open.

## Run Jini Core (optional)

Core also unlocks the power features: Telegram, webhooks, triggers, real folders, the browser, voice, calls, phone control and updates. Set them up from the app or `PUT /api/config`; none is on until you configure it.


```sh
node core/main.js          # needs Node 22+, nothing to install
```

It creates an access token in `~/.jini/token` (never printed again, never in the repo), listens on `127.0.0.1:8787` only, and also serves the app. Open it from the same computer, or put it behind HTTPS or a private network such as Tailscale before reaching it from your phone. Settings: `JINI_HOME`, `JINI_PORT`, `JINI_HOST`, `JINI_ORIGIN`. In the app: Settings, Jini Core, paste the address and token.

## Safety design

0. Rules you write run first and can only make things stricter.
1. Every tool call goes through one door (`Agent.callTool`): validate arguments, ask the gate, run, journal. Skills and routines use the same door.
2. Text from tools and web pages is wrapped as data, and the model is told never to follow instructions inside it. Even if a model is fooled, the gate still asks you before any change.
3. Jini never stores your API key in the Log, the vault or the repository.

Honest limits: the code runner is a best-effort sandbox (it asks first and shows the code, but it is not a security boundary against hostile code); it is a web page, so it cannot run in the background; a model provider sees what you send it; the Log detects changes but cannot stop someone who holds your device and passphrase from rewriting history and re-chaining it. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Develop

```sh
npm test    # Node 20+, no installs needed
```

Layout: `src/` is the engine (testable in Node), `app.js` + `index.html` + `style.css` is the interface, `sw.js` makes it work offline.

## Credits

Jini borrows *ideas* (not code) from open projects: approval before acting and skills from finished tasks (Mika), tiered routing (PokeClaw), plugin-style skills and sandboxing warnings (OpenClaw), memory with citations (OpenHuman), and the owner-controlled, portable, explainable principles of the ORIGIN project.

MIT licence.


## v0.4: Jini helps with everyday life, work and study

Opens on **Today**: your plan for the day, promises you owe and are owed, habits, study cards and money, in one view.

- **Daily life:** day and week planner (fits tasks and promises around fixed events and says what does not fit), promises, habits with streaks, study cards with spaced repetition, money notes with budgets and who-owes-whom. Notebook only: Jini never moves money and refuses to store account numbers or PINs.
- **Engineering (automotive first):** unit conversion, tyre size, road speed per gear, power and torque, engine size and compression ratio, stopping distance, wheel force, Ohm's law, fuel cost. Working is always shown.
- **Planning and work:** critical path, weighted decisions, three-point estimates, date maths, time zones, action items from meeting notes, summaries, letter templates in English and Swahili, readability.
- **Architecture:** capacity sizing, downtime maths, security question lists (STRIDE), decision records.
- **Coding:** regex tester, JSON checker with line and column, diff, outline, TODO finder, hashes; on connected folders: project scan, code search, file outline.
- **Research:** notebook that keeps every claim with its source, then writes a cited brief that lists its own weak spots.
- **WhatsApp** (see docs/WHATSAPP.md), alongside Telegram and the app.
- Works with no AI model for the commands above ("my day", "spent 500 on lunch", "convert 60 mph to km/h", "tyre 205/55R16"). With a model, Jini adds short working habits for each kind of job.

### Jini speaks first (Core, opt-in)
Set `digest: { "enabled": true, "morningAt": "07:30", "eveningAt": "18:00" }` in Core's config. Jini then sends your day each morning and a short evening check (open promises, habits, study cards) only if something is open. Telegram and WhatsApp get the real text. The push-notification address only gets counts, never your words. Nothing is sent while locked or in quiet hours. WhatsApp only works inside its 24-hour window.

### Same notebooks on your phone and in Core
Settings, then **Sync my notebooks** (also quietly when you open Today). Per record, the newest edit wins and deletes spread. Only your notebooks travel (memories, notes, tasks, promises, money notes, habits, cards, events, sources, decisions, facts, people). Secrets, settings, rules, files and the Log never do. Devices need roughly correct clocks. Refused while Jini is locked.
