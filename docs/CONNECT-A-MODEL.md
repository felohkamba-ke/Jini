# Connect an AI model

Jini works without an AI (offline commands). An AI lets you talk normally.

1. Open **Settings** → **The AI**.
2. Pick a provider. Easiest: **Groq** or **OpenRouter** (free keys on their websites).
3. Paste the key, type a model name, press **Save**.
4. Press **Test the connection**. It tells you in plain words if something is wrong.

| Message | What to do |
| --- | --- |
| "refused the key" | Copy the key again. No spaces. Must be from the provider you picked. |
| "does not know that model" | Check the model name spelling on the provider's website. |
| "asking too fast" | Wait a minute. Jini already retried twice by itself. Or pick another model. |
| "needs credit" | The provider wants a payment method or credit. Try a `:free` model on OpenRouter. |
| "Could not reach" | Check internet. For Ollama or LM Studio check the address. |

Your key stays on your device. Never paste it into a chat, an issue or a file in the repo.
