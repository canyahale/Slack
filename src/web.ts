// Slack Triage — web frontend.
//
// This runs ONLY when there is no Even G2 bridge (a normal browser, e.g. the
// Vercel site). The glasses app in main.ts is untouched: it waits for the
// bridge and renders on the 576x288 lens. Here, in a browser, we render the
// same flow as a real, usable page instead of the old one-line placeholder.
//
// Honest demo: no Slack workspace is connected from a public site, so this
// is DEMO MODE throughout. Nothing here is ever presented as sent to Slack.
// The canned thread and the test-clip transcript are the same demo data the
// backend serves locally (server/demo-data.json, server/test-clip.wav).

const THREAD = {
  sender: 'Alex Morgan',
  channelName: 'Alex Morgan (DM)',
  time: '6:00 PM',
  text: "Can you send the launch update before 3pm? The client is waiting on it and I need to know we're on track.",
}

const TEST_CLIP_TRANSCRIPT = 'Got it. I will send it by two.'

type Step = 'brief' | 'listening' | 'draft' | 'sending' | 'done'

const STEPS: { id: Step; label: string }[] = [
  { id: 'brief', label: 'Brief' },
  { id: 'listening', label: 'Listening' },
  { id: 'draft', label: 'Draft' },
  { id: 'sending', label: 'Sending' },
  { id: 'done', label: 'Receipt' },
]

export function startWeb() {
  const app = document.getElementById('app')
  if (!app) return

  let step: Step = 'brief'
  let draft = ''
  let undoLeft = 5
  let timer: ReturnType<typeof setInterval> | null = null
  let auditNo = 7

  const style = document.createElement('style')
  style.textContent = `
    html, body { background: #121212; color: #e5e5e5; height: auto; }
    #app { display: block; height: auto; padding: 0; text-align: left; font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif; }
    .st-wrap { max-width: 680px; margin: 0 auto; padding: 24px 16px 48px; }
    .st-badge { display: inline-block; background: #f59e0b; color: #111; font-weight: 700; font-size: 12px; letter-spacing: .08em; padding: 4px 10px; border-radius: 999px; }
    .st-title { font-size: 34px; line-height: 1.1; margin: 14px 0 6px; font-weight: 800; }
    .st-sub { color: #a3a3a3; font-size: 16px; line-height: 1.5; margin: 0 0 20px; }
    .st-card { background: #1e1e1e; border: 1px solid #2e2e2e; border-radius: 16px; padding: 18px; margin-bottom: 16px; }
    .st-lens-label { font-size: 12px; letter-spacing: .1em; color: #a3a3a3; text-transform: uppercase; margin-bottom: 8px; }
    .st-lens { background: #0a0f0a; border: 2px solid #2e7d32; border-radius: 12px; color: #7dff8a; font-family: ui-monospace, monospace; font-size: 12.5px; line-height: 1.55; padding: 16px; white-space: pre; overflow-x: auto; min-height: 120px; }
    .st-steps { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px; }
    .st-step { font-size: 12px; padding: 5px 10px; border-radius: 999px; border: 1px solid #333; color: #a3a3a3; background: transparent; font-family: inherit; cursor: pointer; }
    .st-step.on { background: #4ade80; color: #111; border-color: #4ade80; font-weight: 700; }
    .st-thread-meta { font-size: 13px; color: #a3a3a3; margin-bottom: 6px; }
    .st-thread-text { font-size: 18px; line-height: 1.5; margin: 0; }
    .st-btn { display: inline-block; background: #4ade80; color: #111; border: 0; border-radius: 999px; padding: 13px 22px; font-size: 16px; font-weight: 700; cursor: pointer; margin: 4px 8px 4px 0; }
    .st-btn.ghost { background: transparent; color: #e5e5e5; border: 1px solid #555; }
    .st-btn:disabled { opacity: .45; cursor: default; }
    .st-input { width: 100%; box-sizing: border-box; background: #111; color: #e5e5e5; border: 1px solid #444; border-radius: 12px; padding: 12px; font-size: 16px; margin: 10px 0; }
    .st-note { color: #a3a3a3; font-size: 13px; line-height: 1.55; }
    .st-draft { font-size: 19px; line-height: 1.5; background: #111; border: 1px solid #333; border-radius: 12px; padding: 14px; margin: 10px 0; }
    .st-count { font-size: 42px; font-weight: 800; line-height: 1; margin: 8px 0; }
    .st-how { font-size: 15px; line-height: 1.65; color: #d4d4d4; margin: 0; }
    .st-how li { margin-bottom: 6px; }
    .st-link { color: #4ade80; }
  `
  document.head.appendChild(style)

  function lensText(): string {
    switch (step) {
      case 'brief':
        return `SLACK TRIAGE [DEMO]\n${THREAD.sender} - ${THREAD.channelName} - ${THREAD.time}\n------------------------------------------\nCan you send the launch update\nbefore 3pm? The client is waiting\non it and I need to know we're on\ntrack.\n------------------------------------------\nTap: reply by voice\n2x tap: exit`
      case 'listening':
        return `LISTENING...\nSpeak your reply now.\n\nMic: glasses\n------------------------------------------\nLong-press: test clip\n2x tap: exit`
      case 'draft':
        return `YOUR REPLY (TEST CLIP)\n------------------------------------------\n${draft}\n------------------------------------------\nTap: send\nUp: re-record\nLong-press: cancel`
      case 'sending':
        return `Sending in ${Math.ceil(undoLeft)}...\nTap to undo.\n\nYour reply is held\nuntil the timer ends.`
      case 'done':
        return `DEMO MODE\nNot sent to Slack.\nNo workspace connected.\nAudit #${auditNo}\n------------------------------------------\nConnect Slack to send live.\n\nTap: next thread\n2x tap: exit`
    }
  }

  function goTo(target: Step) {
    // The step pills at the top are buttons: tapping one jumps to that step.
    // Later steps need a draft first, so fill in the test-clip reply if
    // the user jumps straight there without recording one.
    if (timer) { clearInterval(timer); timer = null }
    if ((target === 'draft' || target === 'sending' || target === 'done') && !draft) {
      draft = TEST_CLIP_TRANSCRIPT
    }
    if (target === 'sending') undoLeft = 5
    step = target
    render()
  }

  function render() {
    const root = app as HTMLElement
    const stop = () => { if (timer) { clearInterval(timer); timer = null } }
    let body = ''
    if (step === 'brief') {
      body = `
        <div class="st-card">
          <div class="st-thread-meta">${THREAD.sender} &middot; ${THREAD.channelName} &middot; ${THREAD.time}</div>
          <p class="st-thread-text">${THREAD.text}</p>
        </div>
        <button class="st-btn" id="st-voice">Reply by voice (test clip)</button>
        <button class="st-btn ghost" id="st-type">Type a reply instead</button>
        <p class="st-note">On the glasses you speak into the mic. Here there is no mic, so the test clip plays the same pre-recorded reply through the same transcription step, and it is labelled as a test clip.</p>
        <div id="st-typebox"></div>`
    } else if (step === 'listening') {
      body = `
        <div class="st-card"><p class="st-thread-text">Listening&hellip; playing the test clip.</p>
        <p class="st-note">Test clip: &ldquo;Got it. I will send it by two.&rdquo;</p></div>
        <button class="st-btn ghost" id="st-cancel">Cancel</button>`
      setTimeout(() => { if (step === 'listening') { draft = TEST_CLIP_TRANSCRIPT; step = 'draft'; render() } }, 1400)
    } else if (step === 'draft') {
      body = `
        <div class="st-card">
          <div class="st-thread-meta">Your reply &middot; test clip, not a live mic capture</div>
          <div class="st-draft">${draft}</div>
          <p class="st-note">Check it before it goes. On the glasses, one ring tap sends it.</p>
        </div>
        <button class="st-btn" id="st-send">Send</button>
        <button class="st-btn ghost" id="st-rerecord">Re-record</button>
        <button class="st-btn ghost" id="st-edit">Edit text</button>
        <div id="st-editbox"></div>`
    } else if (step === 'sending') {
      body = `
        <div class="st-card">
          <div class="st-count">${Math.ceil(undoLeft)}s</div>
          <p class="st-thread-text">Your reply is held. Tap undo to stop it.</p>
        </div>
        <button class="st-btn ghost" id="st-undo">Undo send</button>`
      stop()
      timer = setInterval(() => {
        undoLeft -= 0.5
        if (undoLeft > 0) { render(); return }
        stop()
        auditNo += 1
        step = 'done'
        render()
      }, 500)
    } else {
      body = `
        <div class="st-card">
          <div class="st-thread-meta">Demo receipt &middot; Audit #${auditNo}</div>
          <p class="st-thread-text">Not sent to Slack. No workspace is connected to this public page.</p>
          <p class="st-note">Connect a Slack workspace to the backend and the same flow sends for real via chat.postMessage, with the same 5-second undo.</p>
        </div>
        <button class="st-btn" id="st-next">Next thread</button>`
    }

    root.innerHTML = `
      <div class="st-wrap">
        <span class="st-badge">DEMO MODE &middot; NOT SENT TO SLACK</span>
        <h1 class="st-title">Slack Triage</h1>
        <p class="st-sub">The one Slack thread that needs you, answered from your Even G2 glasses &mdash; by voice, with one tap to send.</p>
        <div class="st-steps">${STEPS.map((s) => `<button type="button" class="st-step${s.id === step ? ' on' : ''}" data-step="${s.id}">${s.label}</button>`).join('')}</div>
        <div class="st-lens-label">What the glasses show &middot; 576 &times; 288 lens</div>
        <div class="st-lens">${lensText()}</div>
        <div style="height:16px"></div>
        ${body}
        <div class="st-card">
          <div class="st-lens-label">How it works on the glasses</div>
          <ol class="st-how">
            <li><b>Brief</b> &mdash; the one thread that needs you, sender, channel and time, in 3 lines.</li>
            <li><b>Listening</b> &mdash; speak into the glasses mic. The reply is transcribed, never typed.</li>
            <li><b>Draft</b> &mdash; check the transcript on the lens before anything is sent.</li>
            <li><b>Sending</b> &mdash; held for 5 seconds. One tap undoes it.</li>
            <li><b>Receipt</b> &mdash; channel, time and audit number when it lands in Slack.</li>
          </ol>
          <p class="st-note">Built for the Even Realities &ldquo;Heads Up&rdquo; hackathon, Messaging &amp; News track. Repo: <a class="st-link" href="https://github.com/canyahale/Slack">github.com/canyahale/Slack</a></p>
        </div>
      </div>`

    const on = (id: string, fn: () => void) => {
      const el = document.getElementById(id)
      if (el) el.addEventListener('click', fn)
    }
    document.querySelectorAll<HTMLButtonElement>('.st-step').forEach((btn) => {
      btn.addEventListener('click', () => goTo(btn.dataset.step as Step))
    })
    on('st-voice', () => { step = 'listening'; render() })
    on('st-cancel', () => { step = 'brief'; render() })
    on('st-rerecord', () => { step = 'listening'; render() })
    on('st-send', () => { undoLeft = 5; step = 'sending'; render() })
    on('st-undo', () => { stop(); step = 'draft'; render() })
    on('st-next', () => { draft = ''; step = 'brief'; render() })
    on('st-type', () => {
      const box = document.getElementById('st-typebox')
      if (box) box.innerHTML = `<textarea class="st-input" id="st-typed" rows="3" placeholder="Type your reply...">Got it. I will send it by two.</textarea><button class="st-btn" id="st-use-typed">Use this reply</button>`
      on('st-use-typed', () => {
        const v = (document.getElementById('st-typed') as HTMLTextAreaElement | null)?.value.trim()
        if (v) { draft = v; step = 'draft'; render() }
      })
    })
    on('st-edit', () => {
      const box = document.getElementById('st-editbox')
      if (box) box.innerHTML = `<textarea class="st-input" id="st-edited" rows="3">${draft}</textarea><button class="st-btn" id="st-save-edit">Save</button>`
      on('st-save-edit', () => {
        const v = (document.getElementById('st-edited') as HTMLTextAreaElement | null)?.value.trim()
        if (v) { draft = v; render() }
      })
    })
  }

  render()
}
