// Slack Triage backend — small Node server (no dependencies).
// Holds the Slack token (env only, NEVER committed) and runs speech-to-text.
// The Even app talks to this server only; Slack's API is never called from the glasses.
//
// Modes:
//   LIVE — SLACK_BOT_TOKEN is set: reads real Slack threads, sends real chat.postMessage.
//   DEMO — no token: serves canned demo data and labels every send as demo (never faked as sent).
//
// STT: local whisper.cpp (offline). If OPENAI_API_KEY is set it is used instead;
// otherwise the bundled whisper.cpp binary + ggml-tiny.bin model are used.

import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 8787)
const SLACK_TOKEN = process.env.SLACK_BOT_TOKEN || ''
const OPENAI_KEY = process.env.OPENAI_API_KEY || ''
const CHANNELS = (process.env.SLACK_CHANNELS || '').split(',').map((s) => s.trim()).filter(Boolean)
const DM_USERS = (process.env.SLACK_DM_USERS || '').split(',').map((s) => s.trim()).filter(Boolean)
// SLACK_API_BASE is overridable for testing only (a local stub can stand in for
// slack.com so the live send path is provable without a real workspace).
const SLACK_API_BASE = process.env.SLACK_API_BASE || 'https://slack.com/api'
const HOLD_MS = 5000 // 5-second undo window; the message is only sent after it passes
const WHISPER_BIN = path.join(__dirname, 'stt', 'whisper.cpp-1.9.6', 'build', 'bin', 'whisper-cli')
// Model selection: tiny is the default because it transcribed the verified test
// clip exactly, while base misheard the same clip ("by two" -> "I too").
// Override with WHISPER_MODEL=/path/to/model.bin if a better model is wanted;
// the OpenAI Whisper API path (OPENAI_API_KEY) is the high-accuracy option.
const WHISPER_MODEL = process.env.WHISPER_MODEL || path.join(__dirname, 'stt', 'ggml-tiny.bin')
const TEST_CLIP = path.join(__dirname, 'test-clip.wav')
const AUDIT_LOG = path.join(__dirname, 'audit.log')

const MODE = SLACK_TOKEN ? 'live' : 'demo'
let demoData = null
try {
  demoData = JSON.parse(fs.readFileSync(path.join(__dirname, 'demo-data.json'), 'utf8'))
} catch {
  demoData = { thread: null }
}

const holds = new Map() // holdId -> { channel, text, threadTs, createdAt, status, ts, error, auditId }
let holdSeq = 0

function audit(entry) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'
  fs.appendFileSync(AUDIT_LOG, line)
  const count = fs.readFileSync(AUDIT_LOG, 'utf8').split('\n').filter(Boolean).length
  return count
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

// Wrap raw 16 kHz mono s16le PCM in a WAV header for whisper.cpp.
function pcmToWav(pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28) // byte rate
  header.writeUInt16LE(2, 32) // block align
  header.writeUInt16LE(16, 34) // bits per sample
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

function runWhisper(wavPath) {
  return new Promise((resolve) => {
    if (!fs.existsSync(WHISPER_BIN) || !fs.existsSync(WHISPER_MODEL)) {
      resolve({ error: 'stt-unavailable', detail: 'local whisper binary or model missing' })
      return
    }
    const proc = spawn(WHISPER_BIN, ['-m', WHISPER_MODEL, '-f', wavPath, '-nt', '-np'], { timeout: 60000 })
    let out = ''
    let err = ''
    proc.stdout.on('data', (d) => { out += d.toString() })
    proc.stderr.on('data', (d) => { err += d.toString() })
    proc.on('error', () => resolve({ error: 'stt-unavailable', detail: 'could not start whisper' }))
    proc.on('close', (code) => {
      const text = out
        .split('\n')
        .map((l) => l.replace(/^\[.*?\]+\s*/, '').trim())
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (code !== 0 || !text) {
        resolve({ error: 'stt-failed', detail: err.slice(-300) || `whisper exited ${code}` })
        return
      }
      resolve({ transcript: text })
    })
  })
}

async function sttOpenAI(wavBuffer) {
  // Optional path: OpenAI Whisper API when a key is provided via env.
  const form = new FormData()
  form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', 'whisper-1')
  const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_KEY}` },
    body: form,
  })
  if (!r.ok) return { error: 'stt-failed', detail: `OpenAI ${r.status}` }
  const j = await r.json()
  return { transcript: (j.text || '').trim() }
}

async function transcribe(pcmBuffer) {
  const wav = pcmToWav(pcmBuffer)
  if (OPENAI_KEY) return sttOpenAI(wav)
  const tmp = path.join('/tmp', `stt-${Date.now()}-${Math.floor(Math.random() * 1e6)}.wav`)
  fs.writeFileSync(tmp, wav)
  try {
    return await runWhisper(tmp)
  } finally {
    try { fs.unlinkSync(tmp) } catch {}
  }
}

// ---- Slack API (live mode only) ----
async function slackApi(method, params = {}) {
  const base = `${SLACK_API_BASE}/${method}`
  if (method === 'chat.postMessage') {
    const r = await fetch(base, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SLACK_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(params),
    })
    return r.json()
  }
  const qs = new URLSearchParams(params).toString()
  const r = await fetch(qs ? `${base}?${qs}` : base, { headers: { Authorization: `Bearer ${SLACK_TOKEN}` } })
  return r.json()
}

async function liveTriage() {
  // Scoped hard: configured channels + DMs only. Latest human message wins.
  const candidates = []
  for (const channel of CHANNELS) {
    try {
      const j = await slackApi('conversations.history', { channel, limit: 5 })
      if (j.ok && j.messages) {
        for (const m of j.messages) {
          if (m.user && !m.bot_id && m.type === 'message' && m.text) {
            candidates.push({ channel, channelName: channel, sender: m.user, text: m.text, ts: m.ts })
            break
          }
        }
      }
    } catch {}
  }
  for (const user of DM_USERS) {
    try {
      const open = await slackApi('conversations.open', { users: user })
      if (!open.ok) continue
      const channel = open.channel.id
      const j = await slackApi('conversations.history', { channel, limit: 5 })
      if (j.ok && j.messages) {
        for (const m of j.messages) {
          if (m.user && m.user !== user && !m.bot_id && m.type === 'message' && m.text) {
            candidates.push({ channel, channelName: 'DM', sender: m.user, text: m.text, ts: m.ts })
            break
          }
        }
      }
    } catch {}
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => Number(b.ts) - Number(a.ts))
  const t = candidates[0]
  return { id: `live-${t.ts}`, channel: t.channel, channelName: t.channelName, sender: t.sender, text: t.text, ts: t.ts, time: new Date(Number(t.ts) * 1000).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit' }) }
}

async function executeSend(hold) {
  if (MODE === 'demo') {
    hold.status = 'demo'
    hold.auditId = audit({ kind: 'send', mode: 'demo', channel: hold.channel, text: hold.text, result: 'demo-not-sent' })
    return
  }
  try {
    const j = await slackApi('chat.postMessage', { channel: hold.channel, text: hold.text, thread_ts: hold.threadTs || undefined })
    if (j.ok) {
      hold.status = 'sent'
      hold.ts = j.ts
      hold.auditId = audit({ kind: 'send', mode: 'live', channel: hold.channel, text: hold.text, result: 'sent', ts: j.ts })
    } else {
      hold.status = 'error'
      hold.error = j.error || 'slack-error'
      hold.auditId = audit({ kind: 'send', mode: 'live', channel: hold.channel, text: hold.text, result: 'error', error: hold.error })
    }
  } catch (e) {
    hold.status = 'error'
    hold.error = String(e.message || e)
    hold.auditId = audit({ kind: 'send', mode: 'live', channel: hold.channel, text: hold.text, result: 'error', error: hold.error })
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  if (req.method === 'OPTIONS') { sendJson(res, 204, {}); return }
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, mode: MODE, slack: MODE === 'live', stt: fs.existsSync(WHISPER_BIN) || !!OPENAI_KEY })
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/triage') {
      const thread = MODE === 'live' ? await liveTriage() : (demoData.thread || null)
      sendJson(res, 200, { mode: MODE, thread })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/stt') {
      const pcm = await readBody(req)
      if (!pcm.length || pcm.length < 1600) { sendJson(res, 400, { error: 'empty-audio' }); return }
      const result = await transcribe(pcm)
      if (result.error) sendJson(res, 502, result)
      else sendJson(res, 200, result)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/test-clip') {
      // TEST INPUT, clearly labelled: a pre-recorded clip through the same STT pipeline.
      // Used only because the simulator has no microphone. Never presented as live mic.
      if (!fs.existsSync(TEST_CLIP)) { sendJson(res, 503, { error: 'no-test-clip' }); return }
      const result = await runWhisper(TEST_CLIP)
      if (result.error) sendJson(res, 502, result)
      else sendJson(res, 200, { ...result, test: true })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/send') {
      const body = JSON.parse((await readBody(req)).toString() || '{}')
      if (!body.text || !body.channel) { sendJson(res, 400, { error: 'missing-text-or-channel' }); return }
      const holdId = `h${++holdSeq}-${Date.now()}`
      holds.set(holdId, { channel: body.channel, text: body.text, threadTs: body.thread_ts || null, createdAt: Date.now(), status: 'held', ts: null, error: null, auditId: null })
      sendJson(res, 200, { holdId, demo: MODE === 'demo', seconds: HOLD_MS / 1000 })
      return
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/send/')) {
      const holdId = url.pathname.slice('/api/send/'.length)
      const hold = holds.get(holdId)
      if (!hold) { sendJson(res, 404, { error: 'unknown-hold' }); return }
      if (hold.status === 'held' && Date.now() - hold.createdAt >= HOLD_MS) {
        await executeSend(hold)
      }
      sendJson(res, 200, { status: hold.status, ts: hold.ts || null, error: hold.error || null, auditId: hold.auditId })
      return
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/undo/')) {
      const holdId = url.pathname.slice('/api/undo/'.length)
      const hold = holds.get(holdId)
      if (!hold) { sendJson(res, 404, { error: 'unknown-hold' }); return }
      if (hold.status === 'held') {
        hold.status = 'undone'
        hold.auditId = audit({ kind: 'undo', mode: MODE, channel: hold.channel, text: hold.text, result: 'undone' })
        sendJson(res, 200, { ok: true, status: 'undone' })
      } else {
        sendJson(res, 409, { ok: false, status: hold.status })
      }
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/audit') {
      let lines = []
      try { lines = fs.readFileSync(AUDIT_LOG, 'utf8').split('\n').filter(Boolean).slice(-20).map((l) => JSON.parse(l)) } catch {}
      sendJson(res, 200, { entries: lines })
      return
    }
    sendJson(res, 404, { error: 'not-found' })
  } catch (e) {
    sendJson(res, 500, { error: 'server-error', detail: String(e.message || e) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Slack Triage backend on http://127.0.0.1:${PORT} mode=${MODE} stt=${fs.existsSync(WHISPER_BIN) || !!OPENAI_KEY}`)
})
