// Models often wrap the drawing in prose ("save this as …") plus a fenced code
// block. Preview only the markup, never the surrounding explanation.
export function extractDrawingMarkup(reply: string) {
  const fenced = reply.match(
    /```(?:html|svg)?[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```/i
  )
  const candidate = (fenced?.[1] ?? reply).trim()
  const start = candidate.search(/<!doctype\s+html|<html[\s>]|<svg[\s>]/i)
  return start > 0 ? candidate.slice(start).trim() : candidate
}
