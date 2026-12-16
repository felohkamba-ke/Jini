# Jini device bridge (phone control)

Phone control is **optional and off by default**. Jini works fully without it.
This page describes the wire protocol so anyone can build the phone companion app (for Android, an Accessibility Service).

**Status, said plainly:** the Jini side (`src/device.js`, `core/device-server.js`) is built and tested against a simulated phone.
**No Android companion app is included, and nothing here has been tried on a real phone.**

## Connection

1. The companion opens a WebSocket to `ws(s)://<core-host>:<port>/device`. Use `wss://` (for example through Tailscale or a reverse proxy). Plain `ws://` is only for a trusted private network.
2. Server sends `{"type":"hello","nonce":"<hex>"}`.
3. Companion replies within 5 seconds: `{"type":"auth","proof":"<hex HMAC-SHA256(deviceToken, nonce)>"}`. The token itself is **never sent**.
4. Server answers `{"type":"ready"}`. A bad proof closes the socket. A newer connection replaces the older one.

All client frames must be masked (standard WebSocket). Maximum message size is 1 MB.

## Requests

The server sends `{"id":"7","cmd":"...", ...}`. The companion must answer with the same `id`: `{"id":"7","ok":true, ...}` or `{"id":"7","ok":false,"error":"plain text"}` within 15 seconds.

| cmd | extra fields | reply fields |
|---|---|---|
| `foreground` | | `app` (name or package of the app on screen) |
| `read_screen` | | `nodes: [{id, text?, hint?, isPassword?}]` |
| `node_info` | `node` | `isPassword`, `hint?`, `id`, `inputType?` |
| `tap` | `node` | |
| `type` | `node`, `text` | |
| `swipe` | `direction` (up/down/left/right) | |
| `open_app` | `app` | |
| `back`, `home` | | |
| `screenshot` | | `base64` (PNG) |
| `notifications` | | `items: [{app, title}]` |

## What Jini enforces before it ever sends a command

* The owner turned phone control on.
* The foreground app (asked first with `foreground`) is **not** on the deny-list: banks, M-Pesa and other money apps, wallets, password managers, authenticators, security settings.
* Password, code and card fields are never tapped for typing. The companion must set `isPassword` correctly. Password text is dropped from `read_screen` results.
* At most 30 commands per minute and 40 steps per task.
* Every command is a Jini tool of risk **external**, so the owner is asked each time.
* Screen text is untrusted data. It can never give Jini instructions.

## Companion app duties

* Mark password nodes honestly. Never include their text.
* Refuse to run if the screen is locked or a system security dialog is showing.
* Show a visible "Jini is controlling this phone" indicator and offer a one-tap "stop" that closes the socket.
