# Slack Triage

**The one Slack thread that needs you, answered from your glasses.**

Heads Up: Even Realities hackathon — **Messaging & News track**. A web app for Even G2
smart glasses: it shows the single Slack DM or thread that needs a reply as a 3-line
brief on the 576×288 monochrome lens, you dictate the reply by voice, and one ring tap
sends it for real via Slack `chat.postMessage` — with confirm-before-send, a 5-second
undo window, and an audit log.

## Why this wins

- **Empty lane:** Slack is a listed track app with zero Slack-first builds in the field
  (144 of 162 submitted builds reviewed — the rest are ~30 Telegram digests, price
  tickers and odds viewers). Slack Triage competes where nobody else is.
- **A real write:** the 25%-weighted "read and write" score is decided by a message
  actually sent on a real Slack workspace, not a paper ledger or a local receipt.
  The send path is proven live: on 28 Nov 2026 a reply sent from the glasses
  landed in a real thread in #slack-triage-demo (audit #17, verified in Slack),
  after a 5-second undo hold. A one-send-one-reply guard was added the same day
  after recording exposed a duplicate-post bug (fixed and verified: exactly one
  reply per send).
- **One decision, one screen:** usefulness on G2 is a glance that saves a phone-pull
  in the middle of work — not a dashboard.

## How it works

```
BRIEF -> LISTENING -> DRAFT -> SENDING (5s undo) -> SENT (+ audit #)
```

1. **Brief** — the one thread that needs you: sender, channel/DM, time, 3-line brief.
2. **Listening** — tap to reply; speak into the glasses mic (PCM 16 kHz mono is streamed
   to the backend and transcribed). Tap again when done, or wait for the silence timeout.
3. **Draft** — the transcript is shown on the lens. Tap to send, scroll up to re-record,
   long-press to cancel.
4. **Sending** — the reply is held for 5 seconds. Tap to undo; after the window the
   backend sends it and the lens shows the receipt (channel, time, audit number).

Double-tap anywhere exits (root-page rule).

## Demo mode vs live mode

- **No Slack workspace connected → DEMO mode.** The app serves one canned thread and
  every send is labelled on the lens as `DEMO MODE — Not sent to Slack`. Nothing is
  ever faked as sent.
- **Slack connected → LIVE mode.** The backend reads the configured channels/DMs and
  sends real `chat.postMessage` calls. The demo video was recorded live
  (`demo/slack-triage-demo-live.mp4`): a real thread, a real send, receipt
  Audit #17. The original demo-mode recording (`demo/slack-triage-demo.mp4`)
  is kept for reference.

## Voice honesty note

The Even Hub simulator has **no microphone** — the mic API only works in the Even
Realities App WebView on real hardware. The voice path is fully implemented
(`audioControl` → PCM frames → backend STT → draft), and its UI state machine was
exercised in the simulator. For the demo, the listening screen offers a clearly
labelled **TEST CLIP** (long-press or scroll-down): a pre-recorded voice clip
(`server/test-clip.wav`, "Got it. I will send it by two.") is fed through the *same*
STT pipeline the glasses mic uses. The lens shows `TEST CLIP — not live mic` and the
draft is marked `(TEST CLIP)`. It is never presented as a live capture.

## Layout

```
app.json            Even Hub manifest (package com.everest.slacktriage)
index.html          Companion page (runs in the phone WebView shell)
src/                The glasses app (Vite + TypeScript, SDK 0.0.16)
  main.ts           State machine + screens + mic capture
  boot.ts           Picks the glasses app or the web frontend (no bridge -> web)
  web.ts            Web frontend for a normal browser (demo mode, never fakes a send)
  api.ts            Backend client (no keys in the app, ever)
  text.ts           42-column text wrapping for the lens
server/             Node backend (no dependencies)
  index.mjs         Slack API + STT + 5s undo hold + audit log
  demo-data.json    Canned thread for demo mode
  slack-app-manifest.json   Slack app manifest (import it, no hand config)
  setup-stt.sh      Downloads + builds whisper.cpp and the tiny model
  test-clip.wav     Pre-recorded demo reply (labelled test input)
  stub.mjs          Slack API stub — proves the live send path (test only)
slack-triage.ehpk   Packaged app (evenhub pack, SDK 0.0.16)
```

## Run it (demo mode)

```bash
# 1. Backend (demo mode: no token needed)
cd server
bash setup-stt.sh        # one-time: whisper.cpp + ggml-tiny.bin (~230 MB)
node index.mjs           # http://127.0.0.1:8787, mode=demo

# 2. Glasses app
cd ..
npm install
npm run dev              # Vite on http://127.0.0.1:5173

# 3. Simulator (needs a display; Xvfb works)
xvfb-run -a -s "-screen 0 1280x800x24" \
  npx @evenrealities/evenhub-simulator http://127.0.0.1:5173 --automation-port 9898
```

Drive it with the simulator's automation API (`POST /api/input {"action":"click"}`)
or the on-screen buttons; screenshots via `GET /api/screenshot/glasses`.

## Go live (what the user does — account-bound steps)

1. **Create a Slack workspace** (or use an existing one) at slack.com.
2. **Create the app from the manifest:** Slack API → Your Apps → Create New App →
   From an app manifest → paste `server/slack-app-manifest.json` → pick the workspace.
3. **Install the app** to the workspace and copy the **Bot User OAuth Token** (`xoxb-…`).
4. **Invite the bot** to the channels/DMs it should watch (DMs: add the bot to the DM).
5. **Start the backend with the channel list** (the token is never in env, a file
   or a command argument — it lives in the registered Slack connection and
   reaches Slack only through the connector helper the backend spawns,
   overridable with `SLACK_HELPER=/path/to/slack-api.py`):
   ```bash
   SLACK_CHANNELS=C0123456789,C0987654321 SLACK_DM_USERS=U0123456789 node server/index.mjs
   ```
   Scope is hard: at most 2 channels + DMs, one demo workspace. Without the
   helper present the backend runs in demo mode (see above).
6. **Optional STT upgrade:** set `OPENAI_API_KEY` to use OpenAI Whisper instead of
   local whisper.cpp, or `WHISPER_MODEL=/path/to/model.bin` for a bigger local model.

## Build & pack

```bash
npm run build
npx evenhub pack app.json dist -o slack-triage.ehpk
```

## Demo video

`demo/slack-triage-demo-live.mp4` (80 s, 1280×720, narrated) — recorded live in
the Even Hub simulator against a real Slack workspace: real thread, real send,
receipt Audit #17. YouTube link: _TBD — upload and paste here._

## Judging weights (as published)

Usefulness on G2 30% · Read and write 25% · Technical execution 20% ·
UX for display and voice 15% · Business potential and safety 10%.
