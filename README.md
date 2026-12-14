# Jini

A personal assistant that lives on your phone, shows its work, asks before it acts, and can undo.

Most assistants are a black box: you ask, things happen, you hope. Jini works like a workshop with a job card for every task.

- **It asks first.** Every action Jini wants to take shows up as a work order. You allow it once, allow it always, or deny it. Anything that sends data off your device asks every time, in every mode, and "always allow" can never be saved for it.
- **It keeps a Log you can trust.** Each entry is chained to the one before (SHA-256). Change or delete one and the **Log** seal turns red.
- **It can undo.** Changes to your memories, notes and tasks can be reversed from the Log.
- **It is yours.** Data stays in your browser. No account, no server, no tracking. Export everything as one encrypted vault file (AES-256-GCM, key from your passphrase with PBKDF2, 310,000 rounds). API keys are never put in a vault.
- **The AI is replaceable.** Offline built-in commands, Ollama, LM Studio, OpenRouter, Groq, OpenAI, Anthropic, or any OpenAI-compatible address. Switch any time. Your data and Log stay.
- **No build step, no dependencies.** Plain JavaScript modules. Installable as an app from the browser menu.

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

## Safety design

1. Every tool call goes through one door (`Agent.callTool`): validate arguments, ask the gate, run, journal. Skills and routines use the same door.
2. Text from tools and web pages is wrapped as data, and the model is told never to follow instructions inside it. Even if a model is fooled, the gate still asks you before any change.
3. Jini never stores your API key in the Log, the vault or the repository.

Honest limits: it is a web page, so it cannot run in the background; a model provider sees what you send it; the Log detects changes but cannot stop someone who holds your device and passphrase from rewriting history and re-chaining it. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Develop

```sh
npm test    # Node 20+, no installs needed
```

Layout: `src/` is the engine (testable in Node), `app.js` + `index.html` + `style.css` is the interface, `sw.js` makes it work offline.

## Credits

Jini borrows *ideas* (not code) from open projects: approval before acting and skills from finished tasks (Mika), tiered routing (PokeClaw), plugin-style skills and sandboxing warnings (OpenClaw), memory with citations (OpenHuman), and the owner-controlled, portable, explainable principles of the ORIGIN project.

MIT licence.
