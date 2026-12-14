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

## Not done yet
- Background routines (needs a server or a native wrapper).
- Streaming replies.
- Voice.
- Sandboxed code running.
