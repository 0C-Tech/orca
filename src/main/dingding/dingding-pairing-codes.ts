// In-memory manual-setup owner pairing codes: 6 uppercase letters/digits, one live code per app,
// short TTL, and attempt caps so a stranger cannot brute-force the shown command.
import { randomInt } from 'node:crypto'

export const DEFAULT_DINGDING_PAIRING_CODE_TTL_MS = 10 * 60 * 1_000
export const MAX_DINGDING_PAIRING_ATTEMPTS_PER_SENDER = 5
export const MAX_DINGDING_PAIRING_ATTEMPTS_PER_CODE = 10
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 6
const PAIRING_COMMAND = /^pair\s+([A-Za-z0-9]+)$/i
const BARE_CODE = /^[A-Za-z0-9]{6}$/

type AppPairing = {
  value: string
  expiresAt: number
  attempts: number
  senderAttempts: Map<string, number>
}

function newCode(): string {
  let code = ''
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  }
  return code
}

export class DingdingPairingCodeBook {
  private readonly apps = new Map<string, AppPairing>()
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  set(appKey: string, code: string): void {
    this.apps.set(appKey, {
      value: code.trim(),
      expiresAt: this.now() + DEFAULT_DINGDING_PAIRING_CODE_TTL_MS,
      attempts: 0,
      senderAttempts: new Map()
    })
  }

  getActive(appKey: string): string | undefined {
    const app = this.apps.get(appKey)
    if (app && this.now() > app.expiresAt) {
      this.apps.delete(appKey)
      return undefined
    }
    return app?.value
  }

  /** The live code, or a new one; repeated reads keep returning the same code. */
  ensure(appKey: string): string {
    const active = this.getActive(appKey)
    if (active) {
      return active
    }
    const code = newCode()
    this.set(appKey, code)
    return code
  }

  clear(appKey: string): void {
    this.apps.delete(appKey)
  }

  consumeMatch(appKey: string, senderStaffId: string, text: string, hasOwner: boolean): boolean {
    const app = this.apps.get(appKey)
    if (!app || hasOwner) {
      return false
    }
    if (this.now() > app.expiresAt) {
      this.apps.delete(appKey)
      return false
    }
    const trimmed = text.trim()
    const command = PAIRING_COMMAND.exec(trimmed)?.[1]
    const bare = command === undefined && BARE_CODE.test(trimmed) ? trimmed : undefined
    const guess = command ?? bare
    if (guess === undefined) {
      return false
    }
    const senderTries = app.senderAttempts.get(senderStaffId) ?? 0
    if (senderTries >= MAX_DINGDING_PAIRING_ATTEMPTS_PER_SENDER) {
      return false
    }
    if (guess.toUpperCase() === app.value.toUpperCase()) {
      this.apps.delete(appKey)
      return true
    }
    app.attempts += 1
    app.senderAttempts.set(senderStaffId, senderTries + 1)
    if (app.attempts >= MAX_DINGDING_PAIRING_ATTEMPTS_PER_CODE) {
      this.apps.delete(appKey)
    }
    return false
  }
}
