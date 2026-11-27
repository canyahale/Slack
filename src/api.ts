// Backend client. The app talks ONLY to the Slack Triage backend on localhost;
// the backend holds the Slack token and runs transcription. No keys in the app.

const BACKEND = 'http://127.0.0.1:8787'

export interface Thread {
  id: string
  channel: string
  channelName: string
  sender: string
  text: string
  ts: string
  time: string
}

async function fetchJson(path: string, init?: RequestInit, timeoutMs = 8000): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(`${BACKEND}${path}`, { ...init, signal: ctrl.signal })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error((json as { error?: string }).error || `http-${res.status}`)
    return json
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchTriage(): Promise<{ mode: 'live' | 'demo'; thread: Thread | null }> {
  return (await fetchJson('/api/triage')) as { mode: 'live' | 'demo'; thread: Thread | null }
}

export async function sttPcm(pcm: Uint8Array): Promise<{ transcript: string }> {
  const body = pcm as unknown as BodyInit
  return (await fetchJson('/api/stt', { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' } }, 60000)) as { transcript: string }
}

// TEST INPUT: pre-recorded clip through the same STT pipeline. The simulator has
// no microphone, so this is the honest stand-in for a live voice capture — the
// lens always labels it TEST CLIP, and the video narration says so too.
export async function sttTestClip(): Promise<{ transcript: string; test: boolean }> {
  return (await fetchJson('/api/test-clip', { method: 'POST' }, 60000)) as { transcript: string; test: boolean }
}

export async function requestSend(channel: string, text: string, threadTs: string | null): Promise<{ holdId: string; demo: boolean; seconds: number }> {
  return (await fetchJson('/api/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, text, thread_ts: threadTs }),
  })) as { holdId: string; demo: boolean; seconds: number }
}

export async function pollSend(holdId: string): Promise<{ status: string; ts: string | null; error: string | null; auditId: number | null }> {
  return (await fetchJson(`/api/send/${holdId}`, {}, 5000)) as { status: string; ts: string | null; error: string | null; auditId: number | null }
}

export async function undoSend(holdId: string): Promise<{ ok: boolean; status: string }> {
  return (await fetchJson(`/api/undo/${holdId}`, { method: 'POST' })) as { ok: boolean; status: string }
}
