# Requirements and evidence

Every promise Jini makes has a state: **proposed**, **accepted**, **implemented**, **verified** or **retired**.
"Verified" means an automated test or a recorded real-browser check proves it. "Implemented" means the code exists and passes tests against a simulation, but nothing real has been tried. Anything else is said plainly.

Run all tests: `npm test` (169 tests). Browser checks were run with Playwright and Chromium against a local server.

| Area | Promise | State | Evidence |
|---|---|---|---|
| Core | Every action goes through one door: validate, rules, gate, run, Log, undo | verified | tests/agent, core |
| Core | External actions always ask and can never be "always allowed" | verified | tests/core, safety, channels, care self-test |
| Core | The Log is hash-chained and tampering is detected | verified | tests/core, care, browser |
| Safety | Risk analyser can only add questions | verified | tests/safety |
| Safety | Kill switch locks every tool, survives restart, denies waiting approvals | verified | tests/safety, core-extras |
| Safety | Earned trust never covers external actions; one error resets it | verified | tests/safety, core-extras |
| Safety | Data ledger stores host, size and purpose, never content | verified | tests/safety |
| Safety | Untrusted text goes through a tool-less reader and is flagged | verified | tests/safety, core-extras (webhook) |
| Safety | Guardian detects bursts and Log tampering and can lock | verified | tests/safety |
| Care | Health checks name problems and safe fixes | verified | tests/care, browser |
| Care | Heals are small, snapshotted and undoable; never touch secrets or the Log chain | verified | tests/care |
| Care | Self-test (18 checks) and 12-attack injection suite pass | verified | tests/care, browser (18/18) |
| Care | Updates: fingerprints and optional Ed25519 signature checked | verified | tests/care |
| Care | An update never switches without the owner | verified | tests/care, core-extras, browser |
| Care | A new version that fails its checks rolls back | verified | tests/care |
| Care | A new version that cannot even start is replaced by the previous one | verified | browser (broken update, about 30 seconds) |
| Care | If index.html itself is broken, the service worker rolls back after three loads | implemented | logic only, not exercised in a browser |
| Memory | Temporal facts, aliases, core memory, review, context, universal search | verified | tests/memory2 |
| Channels | Approval hub: first answer wins, silence denies | verified | tests/channels |
| Channels | Telegram: owner only, buttons approve once, cannot unlock from chat | implemented | fake Bot API only. Not tested against real Telegram |
| Channels | Webhooks: signature, freshness, replay, size | verified | tests/channels, core-extras |
| Channels | Cron and triggers with daily caps; nothing fires while locked | verified | tests/channels |
| Hands | Folders confined; no traversal, symlink escape, or secret names; delete is undoable | verified | tests/hands2 |
| Hands | Word, Excel, CSV read and write (including files made by other tools) | verified | tests/hands2 |
| Hands | Browser allow-list, no private addresses, no passwords typed | verified | tests/hands2 (fake driver) and a real Chromium page |
| Voice | Local speech tools through command adapters; temp files deleted | implemented | fake commands only. No real whisper.cpp or piper was run |
| Voice | Spoken approval: unclear means no; external needs "confirm" | verified | tests/voice-call-device |
| Calls | Essential contacts always get through; announces as assistant; signature check | implemented | simulated. No live Twilio |
| Phone | Deny-list, password fields, rate and step limits, WebSocket auth | implemented | simulated phone and a test client. No Android app exists yet |
| App | Care screen, lock button, self-test, update flow in a real browser | verified | browser smoke (11 checks) |
| App | Phone app and Core work together | verified | browser smoke (approval from phone reaches Core) |

## Known limits

* The code runner is a best-effort sandbox, not a hard security boundary.
* Core speaks plain HTTP. Put it behind HTTPS or a private network such as Tailscale.
* `web_fetch` follows redirects without re-checking private addresses (minor).
* GitHub Pages must be enabled by the repo owner (Settings, Pages, "GitHub Actions").
* There is no Android companion app. The protocol is documented so one can be built.
* Local models on phones are untested.


## v0.4 additions
| Requirement | State | Evidence |
|---|---|---|
| WhatsApp: signed messages, owner only, 24h window, buttons, no "always" | verified against a simulated API | tests/whatsapp.test.js, tests/life-engine.test.js |
| WhatsApp against a real Meta account | implemented, not verified | needs your account |
| Day planner, promises, money, habits, study cards | verified | tests/life.test.js, tests/life-engine.test.js, real-browser Today screen |
| Engineering, planning, architecture, code, work, research helpers | verified (formulas checked against hand calculations) | tests/packs.test.js |
| Folder code tools stay inside connected folders, skip secrets | verified | tests/life-engine.test.js |
| Owner button presses skip the question but keep lock, Log, Undo | verified | tests/life-engine.test.js |
| Offline cache install (a duplicate file entry once broke it) | verified, with a test that prevents it | tests/care.test.js, real browser |
| Not built: Android companion app, daily-life data sync between devices | not built | |
| Sync of notebooks between phone and Core (newest wins, deletes spread, allow-listed only, locked = refused) | verified, including a real two-device browser run | tests/sync.test.js, real browser phone + Core |
| Daily digest (morning and evening, counts only to the push address) | verified with a fake clock; real channels not tested | tests/digest.test.js |
| Known limit: sync decides by timestamps, so a badly wrong device clock can lose an edit | known | docs |

## v0.4.1 additions
| Requirement | State | Evidence |
|---|---|---|
| AI connections retry busy or temporary failures (up to 2 times, waits capped at 8 s), never retry a bad key, show plain error words | verified with fake services | tests/model-resilience.test.js |
| "Test the connection" button in Settings | verified with fake services; real providers tested only by the owner's own use | tests/model-resilience.test.js |
| Reading text PDFs in Core (`doc_read`): compressed pages, special-character fonts, page order, scans and passwords reported plainly, decompression-bomb guard | verified with PDFs made by LibreOffice and qpdf and with hand-built ones | tests/pdf.test.js |
| Known limit: scanned PDFs (pictures of text) cannot be read yet; unusual fonts can come out garbled | known | docs |
