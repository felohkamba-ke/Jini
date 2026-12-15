# Requirements and evidence

Every promise Jini makes has a state: **proposed**, **accepted**, **implemented**, **verified** or **retired**.
"Verified" means an automated test or a recorded manual check proves it. Anything not verified is said plainly.

| Area | Promise | State | Evidence |
|---|---|---|---|
| Safety | External actions always ask | verified | tests/core.test.js, agent.test.js |
| Safety | Risk analyser can only add questions | verified | tests/safety.test.js |
| Safety | Kill switch locks and survives restart | verified | tests/safety.test.js |
| Safety | Earned trust never covers external actions | verified | tests/safety.test.js |
| Safety | Data ledger stores host/size/purpose, never content | verified | tests/safety.test.js |
| Safety | Untrusted text goes through a tool-less reader | verified | tests/safety.test.js |
| Safety | Guardian detects bursts and Log tampering | verified | tests/safety.test.js |
