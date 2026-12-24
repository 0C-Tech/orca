import { describe, expect, it } from 'vitest'
import { DingdingPairingCodeBook } from './dingding-pairing-codes'

const APP = 'ding-key-1'
const TTL_MS = 10 * 60 * 1_000

describe('DingdingPairingCodeBook', () => {
  it('mints one 6-character uppercase alphanumeric code per app and accepts pair <code> or the bare code', () => {
    let clock = 1_700_000_000_000
    const book = new DingdingPairingCodeBook(() => clock)
    const code = book.ensure(APP)
    expect(code).toMatch(/^[A-Z0-9]{6}$/)
    expect(book.ensure(APP)).toBe(code)
    expect(book.getActive(APP)).toBe(code)
    expect(book.consumeMatch(APP, 'staff-1', `pair ${code.toLowerCase()}`, false)).toBe(true)
    expect(book.getActive(APP)).toBeUndefined()

    const next = book.ensure(APP)
    expect(book.consumeMatch(APP, 'staff-1', next.toLowerCase(), false)).toBe(true)
  })

  it('expires a code after its TTL and never pairs when the app already has an owner', () => {
    let clock = 1_700_000_000_000
    const book = new DingdingPairingCodeBook(() => clock)
    const code = book.ensure(APP)
    expect(book.consumeMatch(APP, 'staff-1', `pair ${code}`, true)).toBe(false)
    clock += TTL_MS + 1
    expect(book.getActive(APP)).toBeUndefined()
    expect(book.consumeMatch(APP, 'staff-1', `pair ${code}`, false)).toBe(false)
  })

  it('does not count ordinary messages as guesses, and locks a sender out after five wrong guesses', () => {
    const book = new DingdingPairingCodeBook(() => 1_700_000_000_000)
    const code = book.ensure(APP)
    for (const text of ['hi', 'are you there?', 'help', '123']) {
      for (let i = 0; i < 5; i += 1) {
        expect(book.consumeMatch(APP, 'staff-guesser', text, false)).toBe(false)
      }
    }
    expect(book.getActive(APP)).toBe(code)
    const wrong = code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA'
    for (let i = 0; i < 5; i += 1) {
      expect(book.consumeMatch(APP, 'staff-guesser', `pair ${wrong}`, false)).toBe(false)
    }
    expect(book.consumeMatch(APP, 'staff-guesser', `pair ${code}`, false)).toBe(false)
    expect(book.consumeMatch(APP, 'staff-other', `pair ${code}`, false)).toBe(true)
  })
})
