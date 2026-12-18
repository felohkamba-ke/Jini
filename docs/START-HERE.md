# Start here: try Jini on your phone

Takes about 20 minutes. Do the parts in order. Part 5 is optional.

## Part 1. Switch on the app link (once, on GitHub)
1. Open Chrome on your phone and go to https://github.com/felohkamba-ke/Jini and sign in.
2. Tap the three dots (top right) and tick **Desktop site**. GitHub hides Settings on the phone view.
3. Tap **Settings** (top row of tabs).
4. In the left menu tap **Pages**.
5. Under **Build and deployment**, set **Source** to **GitHub Actions**.
6. Tap the **Actions** tab (top row).
7. Tap **Publish app** (left list), then the newest run at the top.
8. If it is red or says it failed, tap **Re-run all jobs**. If there is no run, tap **Run workflow**, then the green **Run workflow** button.
9. Wait about 1 to 2 minutes until the run has a green tick.
10. Your app is at https://felohkamba-ke.github.io/Jini/

## Part 2. Open it and put it on your home screen
1. In Chrome, open https://felohkamba-ke.github.io/Jini/
2. Wait for the Jini screen. You should see **Today** at the top and 7 tabs at the bottom: Today, Talk, Log, Things, Missions, Care, Settings.
3. Tap the three dots, then **Add to Home screen** (or **Install app**). Tap **Install**.
4. Open Jini from your home screen from now on.

## Part 3. Test it with no AI (everything here works offline)
Go to **Talk** and type each line exactly. When a box asks "Allow once / Deny", tap **Allow once**.
1. `remember I study automotive engineering` -> "Saved to memory".
2. `what do you remember about engineering` -> shows that memory.
3. `task: finish brake report` -> "Task added". Then `list tasks`.
4. `spent 500 on lunch` -> "Recorded expense: 500". Then `my money` -> shows in 0, out 500.
5. `promise to Amina: send CV by friday` -> "Noted for Amina". Then `promises`.
6. `my day` -> your plan for today.
7. `convert 60 mph to km/h` -> 96.56 km/h.
8. `tyre 205/55R16` -> diameter 631.9 mm.
9. Tap **Today**. You should see your day, and three small forms: Spent or received, Promise, Event. Fill in Event: Title `Engines lecture`, Day `tomorrow`, Start `9am`, End `11am`, tap Save. It appears under "Coming up".
10. Tap **Log**. Every action is listed. Tap **Undo** on one. It disappears from your lists.
11. Tap **Care**, then **Run self-test**. It should say 18 of 18 checks passed.
12. Tap **Lock all** (top). A red banner appears. Tap it again to unlock.

## Part 4. Connect a real AI (the part never tested with a real model)
1. Get an API key from a provider (for example Anthropic, OpenAI, Groq or OpenRouter). Copy it. Never share it in chat.
2. In Jini open **Settings**.
3. Find **Spending limits**. Set **Daily cost limit** to a small number (for example 0.50), tap **Save limits**.
4. Find **The AI**. Choose your **Provider**.
5. **Model name**: copy a model name from your provider's model list page.
6. Paste the key in **API key**. Tap **Save**.
7. Go to **Talk** and try: `Explain how a differential works in simple words`.
8. Try: `Plan tomorrow: lecture 9am to 11am and a 2 hour brake report`. Jini should use its tools.
9. If something fails, tap Log or copy the red error text and send it to Claude.

## Part 5 (optional). Run Jini Core on your phone with Termux
Core lets Jini work in the background and unlocks Telegram, WhatsApp, the daily messages and file tools.
1. Install **Termux** from **F-Droid** (not the Play Store; that one is old).
2. **Easy way (one line):** open Termux, type this and press Enter. It installs everything, adds a `jini` command and starts Core:
   - `curl -fsSL https://raw.githubusercontent.com/felohkamba-ke/Jini/main/scripts/termux-install.sh | sh`

   Later, start Core any time with `jini start`, see the token with `jini token`, and update with `jini update`. If you used the easy way, skip the manual lines below and go to step 3.

   **Manual way** (if the easy way fails), one line at a time, pressing Enter after each:
   - `pkg update -y && pkg upgrade -y`
   - `pkg install -y nodejs git`
   - `node -v` (must show v22 or higher)
   - `git clone https://github.com/felohkamba-ke/Jini.git`
   - `cd Jini`
   - `termux-wake-lock`
   - `node core/main.js`
3. It prints "Jini Core is running". Leave Termux open.
4. Open Chrome and go to http://localhost:8787 . This is Jini served by Core.
5. In Termux swipe in from the left edge, tap **New session**, and type `cat ~/.jini/token`. Long-press the token and Copy.
6. In Jini open **Settings**, find **Jini Core**, address `http://localhost:8787`, paste the token, tap **Connect**. It says Connected.
7. Tap **Sync my notebooks**.
8. To stop Core: in Termux press **Volume down + C**. To start again: `cd Jini && node core/main.js`. To update: `git pull`.
Note: the app at localhost:8787 and the app at the github.io address keep separate data. Use one for now, or use Sync.

## If something does not work
Send Claude the part and step number, what you expected, and what you saw (a screenshot is best).
