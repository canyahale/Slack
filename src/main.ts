// Slack Triage — the one Slack thread that needs you, answered from your glasses.
//
// Flow: BRIEF (one thread, 3-line brief) -> LISTENING (voice reply via mic)
//   -> DRAFT (transcript shown) -> SENDING (5-second undo window, tap to undo)
//   -> SENT (real chat.postMessage receipt) or DEMO (honestly labelled, not sent).
// Confirm-before-send always. Double-tap anywhere exits (root-page rule).
//
// Voice: the mic path is fully implemented (audioControl -> PCM -> backend STT).
// The simulator has no microphone, so on the LISTENING screen a long-press (or
// scroll-down) plays a pre-recorded TEST CLIP through the same STT pipeline.
// The lens labels it TEST CLIP and it is never presented as a live capture.

import {
  waitForEvenAppBridge,
  TextContainerProperty,
  CreateStartUpPageContainer,
  TextContainerUpgrade,
  OsEventTypeList,
  AudioInputSource,
} from '@evenrealities/even_hub_sdk'
import { fetchTriage, sttPcm, sttTestClip, requestSend, pollSend, undoSend, type Thread } from './api'
import { wrap, rule } from './text'

const bridge = await waitForEvenAppBridge()

type State =
  | 'loading'
  | 'brief'
  | 'listening'
  | 'transcribing'
  | 'draft'
  | 'sending'
  | 'sent'
  | 'demo'
  | 'caughtup'
  | 'error'

let state: State = 'loading'
let mode: 'live' | 'demo' = 'demo'
let thread: Thread | null = null
let draftText = ''
let holdId: string | null = null
let undoLeft = 0
let auditId: number | null = null
let errorMsg = ''
let testClipUsed = false

// --- audio capture ---
let chunks: Uint8Array[] = []
let lastAudioAt = 0
let listenStartedAt = 0
let listenTimer: ReturnType<typeof setInterval> | null = null
let recording = false
let dots = 0

function show(lines: string[]) {
  bridge.textContainerUpgrade(
    new TextContainerUpgrade({ containerID: 1, containerName: 'main', content: lines.join('\n') }),
  )
}

function briefLines(): string[] {
  if (!thread) return ['SLACK TRIAGE', rule(), 'No thread loaded.', '', 'Tap: refresh', '2x tap: exit']
  const brief = wrap(thread.text).slice(0, 3)
  return [
    `SLACK TRIAGE${mode === 'demo' ? ' [DEMO]' : ''}`,
    `${thread.sender} - ${thread.channelName} - ${thread.time}`,
    rule(),
    ...brief,
    rule(),
    'Tap: reply by voice',
    '2x tap: exit',
  ]
}

function listeningLines(): string[] {
  const anim = '.'.repeat(dots + 1)
  return [
    'LISTENING' + anim,
    'Speak your reply now.',
    '',
    'Mic: glasses',
    rule(),
    'Long-press: test clip',
    '2x tap: exit',
  ]
}

async function loadTriage() {
  state = 'loading'
  show(['SLACK TRIAGE', rule(), 'Loading your threads...'])
  try {
    const res = await fetchTriage()
    mode = res.mode
    thread = res.thread
    if (thread) {
      state = 'brief'
      show(briefLines())
    } else {
      state = 'caughtup'
      show(['SLACK TRIAGE', rule(), 'All caught up.', 'No threads need you.', '', 'Tap: refresh', '2x tap: exit'])
    }
  } catch (e) {
    state = 'error'
    errorMsg = e instanceof Error ? e.message : 'backend error'
    show(['SLACK TRIAGE', rule(), 'Backend unreachable.', errorMsg.slice(0, 42), '', 'Tap: retry', '2x tap: exit'])
  }
}

function stopListenTimer() {
  if (listenTimer) clearInterval(listenTimer)
  listenTimer = null
}

async function startListening() {
  state = 'listening'
  testClipUsed = false
  chunks = []
  dots = 0
  show(listeningLines())
  // Real mic path: glasses first, phone as fallback. In the simulator this
  // resolves without ever delivering audio frames (no mic there).
  let micOk = false
  try {
    micOk = await bridge.audioControl(true, AudioInputSource.Glasses)
  } catch {
    micOk = false
  }
  if (!micOk) {
    try {
      micOk = await bridge.audioControl(true, AudioInputSource.Phone)
    } catch {
      micOk = false
    }
  }
  console.log('Mic started:', micOk)
  recording = true
  listenStartedAt = Date.now()
  lastAudioAt = Date.now()
  listenTimer = setInterval(() => {
    if (state !== 'listening') return
    const now = Date.now()
    const audioMs = chunks.length * 100 // one 100 ms frame per audio event
    dots = (dots + 1) % 3
    if (recording && audioMs >= 1000 && now - lastAudioAt > 1500) {
      void finishCapture()
    } else if (recording && now - listenStartedAt > 12000) {
      void finishCapture()
    } else {
      show(listeningLines())
    }
  }, 500)
}

async function stopMic() {
  recording = false
  stopListenTimer()
  try {
    await bridge.audioControl(false)
  } catch {
    // ignore
  }
}

function concatPcm(list: Uint8Array[]): Uint8Array {
  const total = list.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const c of list) {
    out.set(c, off)
    off += c.length
  }
  return out
}

async function finishCapture() {
  if (state !== 'listening') return
  await stopMic()
  const pcm = concatPcm(chunks)
  if (pcm.length < 16000) {
    // Less than 1 second of audio: nothing useful was said.
    show(['LISTENING', rule(), 'Nothing heard.', 'Tap: try again', 'Long-press: test clip', '2x tap: exit'])
    return
  }
  state = 'transcribing'
  show(['Heard you.', 'Transcribing...'])
  try {
    const res = await sttPcm(pcm)
    draftText = res.transcript
    showDraft()
  } catch (e) {
    state = 'listening'
    show(['Transcription failed.', (e instanceof Error ? e.message : 'stt error').slice(0, 42), '', 'Tap: try again', '2x tap: exit'])
  }
}

async function useTestClip() {
  if (state !== 'listening') return
  await stopMic()
  testClipUsed = true
  state = 'transcribing'
  show(['TEST CLIP - not live mic', 'Transcribing...'])
  try {
    const res = await sttTestClip()
    draftText = res.transcript
    showDraft()
  } catch (e) {
    state = 'listening'
    show(['Test clip failed.', (e instanceof Error ? e.message : 'stt error').slice(0, 42), '', 'Tap: try again', '2x tap: exit'])
  }
}

function showDraft() {
  state = 'draft'
  const lines = wrap(draftText).slice(0, 4)
  show([
    `YOUR REPLY${testClipUsed ? ' (TEST CLIP)' : ''}`,
    rule(),
    ...lines,
    rule(),
    'Tap: send',
    'Up: re-record',
    'Long-press: cancel',
  ])
}

let sendTimer: ReturnType<typeof setInterval> | null = null

async function startSend() {
  if (!thread) return
  state = 'sending'
  try {
    const res = await requestSend(thread.channel, draftText, thread.ts)
    holdId = res.holdId
    undoLeft = res.seconds
  } catch (e) {
    state = 'draft'
    show(['Send failed.', (e instanceof Error ? e.message : 'send error').slice(0, 42), '', 'Tap: try again', '2x tap: exit'])
    return
  }
  showSending()
  sendTimer = setInterval(async () => {
    if (state !== 'sending' || !holdId) return
    undoLeft -= 0.5
    if (undoLeft > 0) {
      showSending()
      return
    }
    // Undo window passed: poll once; the backend executes the send on poll.
    try {
      const res = await pollSend(holdId)
      if (res.status === 'held') return // still held; poll again
      if (sendTimer) clearInterval(sendTimer)
      sendTimer = null
      auditId = res.auditId
      if (res.status === 'sent') {
        state = 'sent'
        show(['SENT', `${thread?.channelName ?? ''} - ${new Date().toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit' })}`, `Audit #${auditId ?? '?'}`, rule(), 'Reply delivered to Slack.', '', 'Tap: next thread', '2x tap: exit'])
      } else if (res.status === 'demo') {
        state = 'demo'
        show(['DEMO MODE', 'Not sent to Slack.', 'No workspace connected.', `Audit #${auditId ?? '?'}`, rule(), 'Connect Slack to send live.', '', 'Tap: next thread', '2x tap: exit'])
      } else {
        state = 'draft'
        show(['Send failed.', (res.error ?? 'unknown error').slice(0, 42), '', 'Tap: try again', '2x tap: exit'])
      }
    } catch {
      // transient poll failure: keep showing the countdown screen
    }
  }, 500)
}

function showSending() {
  const n = Math.max(0, Math.ceil(undoLeft))
  show(['Sending in ' + n + '...', 'Tap to undo.', '', 'Your reply is held', 'until the timer ends.'])
}

async function cancelSend() {
  if (!holdId) return
  if (sendTimer) clearInterval(sendTimer)
  sendTimer = null
  try {
    await undoSend(holdId)
  } catch {
    // hold may already have executed; fall through to draft either way
  }
  holdId = null
  showDraft()
}

// --- boot ---
const boot = await bridge.createStartUpPageContainer(
  new CreateStartUpPageContainer({
    containerTotalNum: 1,
    textObject: [
      new TextContainerProperty({
        xPosition: 0,
        yPosition: 0,
        width: 576,
        height: 288,
        borderWidth: 0,
        borderColor: 5,
        paddingLength: 4,
        containerID: 1,
        containerName: 'main',
        content: 'Slack Triage\nLoading...',
        isEventCapture: 1,
      }),
    ],
  }),
)
console.log('Page created:', boot === 0 ? 'success' : `failed (${boot})`)
if (boot !== 0) {
  // No Even bridge (normal browser, e.g. the Vercel site): the lens
  // container could not be created, so render the web frontend instead
  // of leaving a blank page. On real glasses / in the simulator boot is 0
  // and this branch never runs.
  const { startWeb } = await import('./web')
  startWeb()
} else {
  void loadTriage()
}

// --- events ---
// Reads the event type out of one envelope. CLICK_EVENT is 0, and protobuf
// omits zero-value fields on the wire, so a single tap arrives as an envelope
// whose `eventType` is `undefined`. Resolve the default INSIDE the envelope
// check — never read CLICK from an envelope that carries no event at all.
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

const unsubscribe = bridge.onEvenHubEvent((event) => {
  const sysType = eventTypeOf(event.sysEvent)
  const textType = eventTypeOf(event.textEvent)

  // Audio frames: accumulate PCM while listening.
  if (event.audioEvent?.audioPcm && state === 'listening' && recording) {
    chunks.push(event.audioEvent.audioPcm)
    lastAudioAt = Date.now()
    return
  }

  // Double-tap exits from anywhere (root-page rule).
  if (sysType === OsEventTypeList.DOUBLE_CLICK_EVENT || textType === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    void stopMic()
    bridge.shutDownPageContainer(1)
    return
  }

  // Long-press: test clip on the listening screen, cancel on the draft screen.
  if (sysType === OsEventTypeList.LONG_PRESS_EVENT || textType === OsEventTypeList.LONG_PRESS_EVENT) {
    if (state === 'listening') void useTestClip()
    else if (state === 'draft') {
      state = 'brief'
      show(briefLines())
    }
    return
  }

  // Scroll gestures arrive via textEvent.
  if (textType === OsEventTypeList.SCROLL_TOP_EVENT) {
    if (state === 'draft') void startListening()
    return
  }
  if (textType === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
    if (state === 'listening') void useTestClip()
    return
  }

  // Single tap.
  if (sysType === OsEventTypeList.CLICK_EVENT || textType === OsEventTypeList.CLICK_EVENT) {
    if (state === 'brief') void startListening()
    else if (state === 'listening') {
      // Tap while listening with almost no audio yet: treat as "done speaking".
      if (chunks.length > 0) void finishCapture()
    } else if (state === 'draft') void startSend()
    else if (state === 'sending') void cancelSend()
    else if (state === 'sent' || state === 'demo' || state === 'caughtup') void loadTriage()
    else if (state === 'error') void loadTriage()
    return
  }

  if (sysType === OsEventTypeList.SYSTEM_EXIT_EVENT || sysType === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
    unsubscribe()
  }
})
