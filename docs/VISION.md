# The whole Jini

Jini is a personal agent you own. It can do real work for you, for hours, while you are away, and you stay in charge of everything it does.

The v0.1 you have now is the **trust layer** (approval, Log, undo, vault). Everything below is built on top of it, never around it.

## 1. Brain
- Model router: small offline model, a local model, or a cloud model, chosen per task.
- Spending limits: it asks before it uses paid AI, and stops at your cap.
- Planner: breaks a goal into steps, shows the plan, then runs it.
- Streaming replies, voice in and out.

## 2. Memory
- Long-term memory with sources, dates and "are you sure?" checks.
- People, projects and places linked together.
- Smart search that finds meaning, not only matching words.
- Memories can expire or be corrected by you.

## 3. Hands (tools)
- Files in a folder you pick.
- Web search and page reading.
- Safe code runner (Python and JavaScript in a sandbox) for maths, data and charts.
- Connect your apps (calendar, email, notes) through the open MCP standard.
- Phone actions through an Android companion.

## 4. Missions (autonomy)
- A mission is a goal with a budget, a deadline and checkpoints: "find three suppliers for brake pads and compare prices".
- Jini works step by step, pauses at checkpoints, and reports back.
- Triggers: a time, a file change, a message, a web hook.

## 5. Jini Core (the always-on part)
- The same engine on a laptop, Raspberry Pi or cheap server.
- Runs missions and routines in the background.
- Sends notifications to your phone.
- Your phone stays the control panel and the place you approve things.

## 6. Skills that grow
- After you do something twice, Jini offers to save it as a skill.
- Skill packs you can share, with a list of what each one is allowed to touch.

## 7. Specialists
- A researcher, a builder, a planner, a checker, each with its own limits.
- A checker reviews important work before you see it.

## 8. Trust, always on
- Approval gate, tamper-evident Log, undo, encrypted vault (done).
- Rules you write: "never message anyone without asking", "never spend more than 500 KES a day".
- Secrets vault: the AI never sees your keys.
- Plugins declare their permissions up front.
- Safety tests that try to trick Jini on every release.

## 9. Everywhere
- Encrypted sync between your devices.
- Phone app (Android first), desktop app.

## Status
Done and tested: approval gate, Log, undo, vault, rules, spending limits, streaming, secret hiding, files, code runner, web search, MCP, missions, specialists, checker, skill suggestions, memory expiry and correction, Jini Core with notifications and vault sync.
Next: Android app, voice, plugin store, more specialist teamwork, better search.

## Build order
1. **v0.2 Brain:** streaming, planner, spending limits, better offline commands.
2. **v0.3 Hands:** files, web search, code sandbox, MCP connections.
3. **v0.4 Core:** background server, missions, notifications, sync.
4. **v0.5 Growth:** learned skills, specialists, rules.
5. **v1.0:** Android app, voice, plugin store.
