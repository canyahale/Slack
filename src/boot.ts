// Entry point: pick the right frontend for where this page is running.
//
// - On Even G2 glasses / in the Even Hub simulator, the Even bridge exists:
//   load the glasses app (src/main.ts), which renders on the 576x288 lens.
// - In a normal browser (e.g. the Vercel site), there is no bridge: load the
//   web frontend (src/web.ts) instead of showing the old one-line placeholder.
//
// waitForEvenAppBridge never resolves in a normal browser, so race it
// against a 1.5s timeout. The glasses path is unchanged — main.ts is not
// edited, and the packaged .ehpk still ships the same glasses app.

import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'

const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500))

const bridge = await Promise.race([waitForEvenAppBridge().catch(() => null), timeout])

if (bridge) {
  await import('./main')
} else {
  const { startWeb } = await import('./web')
  startWeb()
}
