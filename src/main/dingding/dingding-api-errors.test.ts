import { describe, expect, it } from 'vitest'
import { DingdingApiErrorLog, MAX_API_ERRORS, sanitizeDingdingPath } from './dingding-api-errors'

describe('DingdingApiErrorLog', () => {
  it('keeps only the latest 20 records after 25 pushes, never losing the newest', () => {
    const log = new DingdingApiErrorLog('app-1')
    for (let i = 1; i <= 25; i += 1) {
      log.push({ at: i, path: '/v1.0/robot/oToMessages/batchSend', httpStatus: 500, code: `E${i}` })
    }
    const list = log.list()
    expect(MAX_API_ERRORS).toBe(20)
    expect(list).toHaveLength(20)
    expect(list[0]!.at).toBe(6)
    expect(list[19]!.at).toBe(25)
    expect(list[19]!.code).toBe('E25')
    // list() returns copies: mutating the result must not change the log.
    list.pop()
    expect(log.list()).toHaveLength(20)
  })

  it('sanitizes paths: drops query strings and replaces id-looking segments', () => {
    expect(
      sanitizeDingdingPath(
        'https://api.dingtalk.com/v1.0/robot/messageFiles/download?access_token=x'
      )
    ).toBe('/v1.0/robot/messageFiles/download')
    expect(sanitizeDingdingPath('/v1.0/robot/sendBySession?session=abc')).toBe(
      '/v1.0/robot/sendBySession'
    )
    expect(sanitizeDingdingPath('/v1.0/robot/emotion/reply')).toBe('/v1.0/robot/emotion/reply')
    expect(sanitizeDingdingPath('/v1.0/im/chats/cid_secret_chat_77/members')).toBe(
      '/v1.0/im/chats/:id/members'
    )

    const log = new DingdingApiErrorLog('app-1')
    log.push({
      at: 1,
      path: '/v1.0/im/chats/cid_secret_chat_77/members',
      httpStatus: 403,
      code: '403'
    })
    expect(JSON.stringify(log.list())).not.toContain('cid_secret_chat_77')
    expect(log.list()[0]!.path).toBe('/v1.0/im/chats/:id/members')
  })

  it('clearApp only drops the named app when the log is standalone', () => {
    const log = new DingdingApiErrorLog('app-1')
    log.push({ at: 1, path: '/v1.0/robot/oToMessages/batchSend', httpStatus: 500, code: '500' })
    log.clearApp('other-app')
    expect(log.list()).toHaveLength(1)
    log.clearApp('app-1')
    expect(log.list()).toEqual([])
  })
})
