import { describe, expect, it } from 'vitest'
import { DINGDING_MARKDOWN_MAX_CHARS, splitDingdingMarkdown } from './dingding-format'

describe('splitDingdingMarkdown', () => {
  it('never sends an empty message', () => {
    expect(splitDingdingMarkdown('')).toEqual([])
    expect(splitDingdingMarkdown('   \n\t ')).toEqual([])
  })

  it('keeps a short answer and an exactly-max answer in one chunk', () => {
    expect(splitDingdingMarkdown('hello')).toEqual(['hello'])
    const exact = 'a'.repeat(DINGDING_MARKDOWN_MAX_CHARS)
    expect(splitDingdingMarkdown(exact)).toEqual([exact])
  })

  it('splits a max+1 answer without losing a character and prefers a paragraph break', () => {
    const text = `${'a'.repeat(10)}\n\n${'b'.repeat(DINGDING_MARKDOWN_MAX_CHARS - 10)}`
    const chunks = splitDingdingMarkdown(text)
    expect(chunks.length).toBe(2)
    expect(chunks.join('')).toBe(text.trimEnd())
    expect(chunks[0]!.endsWith('\n\n')).toBe(true)
  })

  it('never cuts a long URL in the middle', () => {
    const url = `https://example.com/orders/${'9'.repeat(200)}`
    const text = `${'x'.repeat(DINGDING_MARKDOWN_MAX_CHARS - 20)} ${'y'.repeat(200)}\n${url}\n尾`
    const chunks = splitDingdingMarkdown(text, 200)
    expect(chunks.join('')).toBe(text.trimEnd())
    expect(chunks.some((chunk) => chunk.includes(url))).toBe(true)
    expect(
      chunks.filter(
        (chunk) => chunk.includes('https://example.com') && chunk.includes('9'.repeat(200))
      )
    ).toHaveLength(1)
  })

  it('never cuts an order-number token and keeps a lone over-limit token whole', () => {
    const order = 'ORDER-2026-000123456789-ABCD'
    const text = `${'第一行内容'.repeat(30)}\n${order}\n${'尾'.repeat(10)}`
    const chunks = splitDingdingMarkdown(text, 80)
    expect(chunks.join('')).toBe(text.trimEnd())
    expect(chunks.some((chunk) => chunk.includes(order))).toBe(true)

    const longToken = 'A'.repeat(50)
    const parts = splitDingdingMarkdown(`${longToken}`, 10)
    expect(parts).toEqual([longToken])
  })
})
