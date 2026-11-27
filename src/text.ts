// Plain-text helpers for the 576x288 monochrome lens.
// The lens renders about 42 characters per line; keep every line ASCII-safe
// (the template proved middle-dot renders; checkmark and box-drawing do not).

export const COLS = 42

export function wrap(text: string, width = COLS): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ')
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w
    if (next.length > width) {
      if (cur) lines.push(cur)
      // A single over-long word gets hard-split.
      let rest = w
      while (rest.length > width) {
        lines.push(rest.slice(0, width))
        rest = rest.slice(width)
      }
      cur = rest
    } else {
      cur = next
    }
  }
  if (cur) lines.push(cur)
  return lines
}

export function rule(): string {
  return '-'.repeat(COLS)
}
