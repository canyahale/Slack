// Slack API stub — TEST ONLY. Records every request so the live send path can be
// proven without a real Slack workspace. Run: node stub.mjs (port 9999).
// Start the backend with SLACK_BOT_TOKEN=xoxb-test SLACK_API_BASE=http://127.0.0.1:9999
import http from 'node:http'
import fs from 'node:fs'

const LOG = new URL('./stub-requests.log', import.meta.url).pathname

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), method: req.method, url: req.url, auth: req.headers.authorization || null, body }) + '\n')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url.startsWith('/conversations.history')) {
      res.end(JSON.stringify({ ok: true, messages: [{ type: 'message', user: 'U999', text: 'Stub here: can you send the launch update before 3pm?', ts: '1795801000.000200' }] }))
    } else if (req.url.startsWith('/chat.postMessage')) {
      res.end(JSON.stringify({ ok: true, channel: 'C123', ts: '1795801100.000300', message: { text: JSON.parse(body || '{}').text || '' } }))
    } else if (req.url.startsWith('/conversations.open')) {
      res.end(JSON.stringify({ ok: true, channel: { id: 'D123' } }))
    } else {
      res.end(JSON.stringify({ ok: true }))
    }
  })
})

server.listen(9999, '127.0.0.1', () => console.log('Slack stub on http://127.0.0.1:9999'))
