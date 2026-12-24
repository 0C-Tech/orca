import { describe, expect, it } from 'vitest'
import {
  DINGDING_OLD_MESSAGE_MS,
  parseDingdingBotMessage,
  stripDingdingAt
} from './dingding-message-parse'

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId: 'cid-group-1',
    conversationType: '2',
    conversationTitle: '跟单群',
    msgId: 'msg-1',
    createAt: 1_700_000_000,
    senderStaffId: 'staff-1',
    senderNick: '张三',
    chatbotUserId: 'bot-uid',
    chatbotCorpId: 'corp-1',
    robotCode: 'robot-1',
    sessionWebhook: 'https://oapi.dingtalk.com/robot/send?session=abc',
    sessionWebhookExpiredTime: 1_700_000_100,
    msgtype: 'text',
    text: { content: '@跟单员 查一下今天待排程' },
    atUsers: [{ dingtalkId: 'ding-bot', staffId: 'staff-bot' }],
    isInAtList: true,
    ...overrides
  }
}

describe('parseDingdingBotMessage', () => {
  it('reads the raw callback fields and normalizes second timestamps to milliseconds', () => {
    const parsed = parseDingdingBotMessage(payload())
    expect(parsed).not.toBeNull()
    expect(parsed).toMatchObject({
      conversationId: 'cid-group-1',
      conversationType: '2',
      conversationTitle: '跟单群',
      msgId: 'msg-1',
      senderStaffId: 'staff-1',
      senderNick: '张三',
      chatbotUserId: 'bot-uid',
      robotCode: 'robot-1',
      sessionWebhook: 'https://oapi.dingtalk.com/robot/send?session=abc',
      msgtype: 'text',
      text: '@跟单员 查一下今天待排程',
      isInAtList: true
    })
    expect(parsed?.createAt).toBe(1_700_000_000_000)
    expect(parsed?.sessionWebhookExpiredTime).toBe(1_700_000_100_000)
    expect(parsed?.atUsers).toEqual([{ dingtalkId: 'ding-bot', staffId: 'staff-bot' }])
  })

  it('keeps text.isReplyMsg and text.repliedMsg from the raw JSON (not an SDK typed model)', () => {
    const parsed = parseDingdingBotMessage(
      payload({
        text: {
          content: '为什么还没排完',
          isReplyMsg: true,
          repliedMsg: { msgType: 'text', content: { text: '今天待排程共 3 单' } }
        }
      })
    )
    expect(parsed?.isReplyMsg).toBe(true)
    expect(parsed?.repliedMsg).toEqual({
      msgType: 'text',
      content: '今天待排程共 3 单'
    })

    const stringReply = parseDingdingBotMessage(
      payload({
        text: {
          content: '追问',
          isReplyMsg: true,
          repliedMsg: { msgType: 'text', content: '原消息' }
        }
      })
    )
    expect(stringReply?.repliedMsg?.content).toBe('原消息')
  })

  it('falls back to richText plain text and rejects non-text messages', () => {
    const rich = parseDingdingBotMessage(
      payload({
        msgtype: 'richText',
        text: undefined,
        content: {
          richText: [{ text: '第一行 ' }, { text: '第二行', attrs: { bold: true } }]
        }
      })
    )
    expect(rich?.text).toBe('第一行 第二行')

    expect(parseDingdingBotMessage(payload({ msgtype: 'image' }))).toBeNull()
    expect(parseDingdingBotMessage('not json')).toBeNull()
    expect(parseDingdingBotMessage(payload({ msgtype: 'text', text: {} }))).toBeNull()
  })

  it('strips leading @mentions from group text', () => {
    expect(stripDingdingAt('@跟单员 你好', [])).toBe('你好')
    expect(stripDingdingAt('  @跟单员　你好', [])).toBe('你好')
    expect(stripDingdingAt('@跟单员 @张三 请看一下', [])).toBe('请看一下')
    expect(stripDingdingAt('没有 mention', [])).toBe('没有 mention')
    expect(stripDingdingAt('@跟单员   ', [])).toBe('')
    expect(DINGDING_OLD_MESSAGE_MS).toBe(5 * 60 * 1_000)
  })
})
