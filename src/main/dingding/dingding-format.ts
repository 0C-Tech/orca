// Markdown shape and lossless chunking for DingTalk replies: never split a URL or an order number
// and never send an empty message.
export const DINGDING_MARKDOWN_MAX_CHARS = 3_500

export type DingdingMarkdown = { title: string; text: string }

const URL_PATTERN = /https?:\/\/\S+/g
const WORD_TOKEN_PATTERN = /[A-Za-z0-9][A-Za-z0-9._/-]{7,}/g

/** The last paragraph/line/space break of the window, or its end when it has none. */
function chooseBreak(input: string, start: number, limitEnd: number): number {
  const window = input.slice(start, limitEnd)
  const paragraph = window.lastIndexOf('\n\n')
  if (paragraph !== -1) {
    return start + paragraph + 2
  }
  const line = window.lastIndexOf('\n')
  if (line !== -1) {
    return start + line + 1
  }
  const space = window.lastIndexOf(' ')
  if (space !== -1) {
    return start + space + 1
  }
  return limitEnd
}

/** A word token or URL that would be cut: move the cut to its start, or take the whole lone token. */
function tokenBoundary(input: string, start: number, cut: number): number {
  for (const pattern of [URL_PATTERN, WORD_TOKEN_PATTERN]) {
    pattern.lastIndex = start
    for (let match = pattern.exec(input); match !== null; match = pattern.exec(input)) {
      const tokenStart = match.index
      const tokenEnd = tokenStart + match[0].length
      if (tokenStart >= cut) {
        break
      }
      if (cut < tokenEnd) {
        return tokenStart > start ? tokenStart : tokenEnd
      }
    }
  }
  return cut
}

export function splitDingdingMarkdown(
  text: string,
  maxChars: number = DINGDING_MARKDOWN_MAX_CHARS
): string[] {
  const input = text.trimEnd()
  if (input.trim() === '') {
    return []
  }
  const limit = Math.max(1, Math.floor(maxChars))
  const chunks: string[] = []
  let start = 0
  while (start < input.length) {
    if (input.length - start <= limit) {
      chunks.push(input.slice(start))
      break
    }
    const limitEnd = start + limit
    let cut = chooseBreak(input, start, limitEnd)
    if (cut > start) {
      cut = tokenBoundary(input, start, cut)
    }
    if (cut <= start) {
      cut = limitEnd
    }
    chunks.push(input.slice(start, cut))
    start = cut
  }
  return chunks
}

export function dingdingMarkdown(text: string): DingdingMarkdown {
  return { title: '回复', text }
}
