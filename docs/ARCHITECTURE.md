# Architecture

```
index.html / app.js / style.css      interface (no framework)
        |
      Agent  ----  Model adapter (Offline | OpenAI-compatible | Anthropic)
        |
   callTool  ->  validate -> Gate (ask owner) -> run -> Journal
        |
     Toolbox (remember, recall, notes, tasks, calc, time, web_fetch)
        |
     Store (IndexedDB in the browser, in-memory in tests)
```

## The one door
`Agent.callTool(name, args, {source})` is the only way anything runs. The model, a skill and a routine all use it, so approval and logging cannot be skipped by a new feature.

## Journal
Entries are `{seq, ts, kind, actor, data, prev, hash}`. `hash = SHA-256(canonical JSON of the entry without hash)`, and `prev` is the previous hash (`GENESIS` for the first). `verify()` recomputes the chain. Appends are serialised so parallel calls keep one straight chain.

## Gate
Risk levels: `read`, `write`, `external`. Modes: `strict` (ask for everything), `ask` (ask for changes and external), `trusted` (ask only for external). External always asks and cannot be made permanent.

## Undo
Write tools return an undo descriptor (`remove`, `restore`, `update`). It is stored in the Log entry, applied by the toolbox, and recorded as `tool.undo`.

## Vault
`exportVault` → JSON `{format, version, kdf:{name, iterations, salt}, cipher, iv, data}`; AES-256-GCM, key from PBKDF2-SHA256. `secret:` keys are excluded by default and kept on import. A wrong passphrase and a changed file give the same error by design.

## Models
All adapters take internal messages and return `{content, toolCalls}`. Add a provider by implementing `chat({messages, tools, signal})`.

## v0.2 additions
- `engine.js` assembles everything; the app and Core both use it.
- `rules.js` runs before the gate and returns allow, ask or deny. Rules cannot loosen the gate. Settings changes are all-or-nothing.
- `redact.js` strips key-shaped text before anything is written to the Log or sent back to the model.
- `meter.js` wraps any model, counts tokens and cost per day, and refuses calls past your limit.
- `sse.js` plus each adapter's `stream()` give live replies.
- `files.js`, `sandbox.js`, `websearch.js`, `mcp.js` are the hands. Browser code runs in a Worker with network removed; Core runs code in a child process with Node's permission model (no files, no spawning, no environment).
- `missions.js`, `profiles.js`: plan, approve, run with budgets and checkpoints, checker review. Every tool step still goes through `Agent.callTool`, so the gate and Log apply.
- `learn.js` finds repeated action sequences in the Log and suggests skills.
- `core/` is the server: token auth with rate limiting, approvals queue, background routines and missions, ntfy notifier, encrypted vault sync with revision checks, static app hosting limited to app files.

## Not done yet
- Android app and desktop app wrappers.
- Specialists calling each other during a mission.
- Embedding-based search (today: TF-IDF with typo tolerance).
- Voice.
- Sandboxed code running.

## v0.3 additions

```
src/risk.js trust.js ledger.js guardian.js quarantine.js     safety engine (browser-safe)
src/care/   health heal selftest update lessons improve      Jini looks after itself
src/facts entities coremem consolidate context memory-tools  memory v2
src/docs-read.js voice-client.js device.js                   documents, voice, phone control (browser-safe)
core/approvals telegram webhooks cron triggers router        reach: every channel answers the same approval
core/fs-tools doc-tools browser                              real folders, documents, web (all confined)
core/voice telephony device-server updater                   local voice, calls, phone socket, disk updates
core/extras.js api-extra.js                                  wire optional power tools from saved settings
```

One door still rules: `Agent.callTool` -> kill-switch lock -> rules -> risk analyser -> gate -> run -> Log -> trust record -> undo.
