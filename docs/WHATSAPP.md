# WhatsApp with Jini

Jini talks to you on WhatsApp through Meta's official WhatsApp Business Cloud API. Only your own number is answered.

## Set up (once)
1. Create a Meta developer app with the WhatsApp product. Note the **phone number id**, an **access token** and the **app secret**.
2. Core needs a public HTTPS address (for example Tailscale Funnel or a tunnel). Set the webhook URL in Meta to `https://<your-address>/whatsapp` and choose any **verify word**.
3. In Jini Core send one config call (token needed): `PUT /api/config` with
   `{ "whatsapp": { "ownerNumbers": ["2547..."], "phoneNumberId": "..." }, "whatsappToken": "...", "whatsappAppSecret": "...", "whatsappVerify": "..." }`.
   The secrets are stored in Core's vault and never shown again.
4. Message the number from your phone. Jini answers.

## Safety rules (tested)
- Every incoming message must carry a valid `X-Hub-Signature-256`; anything else is dropped before it is read.
- Only numbers in `ownerNumbers` are answered. Others are counted and ignored.
- A message id is handled once (WhatsApp retries).
- WhatsApp only allows free replies for 24 hours after you last wrote. Jini never tries outside that window.
- Approvals arrive as buttons: **Allow once** or **Deny**. "Always allow" is impossible from WhatsApp.
- `/lock` works from WhatsApp. `/unlock` does not: unlocking only works in the Jini app.

## Not verified
Tested against a simulated WhatsApp API only, not a live Meta account.
