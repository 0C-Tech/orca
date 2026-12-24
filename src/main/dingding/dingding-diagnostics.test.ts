import { describe, expect, it } from 'vitest'
import { buildDingdingDiagnosticsBundle, maskDingdingAppKey } from './dingding-diagnostics'

describe('dingding-diagnostics strict allowlist redaction', () => {
  it('masks the AppKey and keeps only allowlisted fields, with no secret or message body', () => {
    expect(maskDingdingAppKey('ding1234567890abcdef')).toBe('ding****cdef')
    expect(maskDingdingAppKey('short')).toBe('ding_****')

    const tainted = {
      appKey: 'ding1234567890abcdef',
      appSecret: 'sec_super_secret_value_12345',
      accessToken: 't-g104_secret_bearer_token',
      sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=leaked_query_secret',
      ownerName: 'Maya Lin',
      conversationTitle: 'exec-private',
      messageText: 'Confidential quarterly numbers',
      wsState: 'connected' as const,
      wsHistory: Array.from({ length: 25 }, (_, i) => ({
        at: 1_700_000_000_000 + i,
        state: 'connected' as const,
        detail: 'token=leaked_ws_detail_secret'
      })),
      apiErrors: Array.from({ length: 25 }, (_, i) => ({
        at: 1_700_000_100_000 + i,
        path:
          i === 24
            ? '/v1.0/robot/messageFiles/download?access_token=leaked'
            : i === 23
              ? '/v1.0/robot/sendBySession?session=secret-session'
              : '/v1.0/robot/oToMessages/batchSend',
        httpStatus: 429,
        code: '99991400',
        message: 'secret_body_dump'
      })),
      orcaVersion: '2.0.0-beta.1',
      platform: 'darwin' as const
    }

    const bundle = buildDingdingDiagnosticsBundle(tainted)
    const json = JSON.stringify(bundle)

    expect(Object.keys(bundle).sort()).toEqual([
      'apiErrors',
      'appKey',
      'connector',
      'orcaVersion',
      'platform',
      'wsHistory',
      'wsState'
    ])
    expect(bundle.connector).toBe('dingding')
    expect(bundle.appKey).toBe('ding****cdef')
    expect(bundle.wsHistory).toHaveLength(20)
    expect(Object.keys(bundle.wsHistory[0]!).sort()).toEqual(['at', 'state'])
    expect(bundle.apiErrors).toHaveLength(20)
    expect(Object.keys(bundle.apiErrors[0]!).sort()).toEqual(['at', 'code', 'httpStatus', 'path'])
    expect(bundle.apiErrors[19]!.path).toBe('/v1.0/robot/messageFiles/download')
    expect(bundle.apiErrors[18]!.path).toBe('/v1.0/robot/sendBySession')

    for (const forbidden of [
      'ding1234567890abcdef',
      'sec_super_secret_value_12345',
      't-g104_secret_bearer_token',
      'leaked_query_secret',
      'Maya Lin',
      'exec-private',
      'Confidential quarterly numbers',
      'token=leaked_ws_detail_secret',
      'secret_body_dump',
      'secret-session'
    ]) {
      expect(json).not.toContain(forbidden)
    }
  })
})
