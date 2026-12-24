// The "🤔Thinking" reaction on the message a turn answers, and its recall when the turn ends.
// The emotion API calls are best-effort: a failure never blocks the turn or its reply.
import { DINGDING_THINKING_EMOTION } from '../../shared/connector-bot-dingding-contract'
import type { DingdingRestClient } from './dingding-rest-client'

export type DingdingReactionTarget = {
  robotCode: string
  openMessageId: string
  openConversationId: string
}

const THINKING_EMOTION_ID = '2659900'
const THINKING_EMOTION_BACKGROUND = 'im_bg_1'

/** DingTalk's emotion body: a custom text reaction bound to the inbound message. */
export function dingdingEmotionBody(
  target: DingdingReactionTarget,
  emotionName: string = DINGDING_THINKING_EMOTION
): Record<string, unknown> {
  return {
    robotCode: target.robotCode,
    openMsgId: target.openMessageId,
    openConversationId: target.openConversationId,
    emotionType: 2,
    emotionName,
    textEmotion: {
      emotionId: THINKING_EMOTION_ID,
      emotionName,
      text: emotionName,
      backgroundId: THINKING_EMOTION_BACKGROUND
    }
  }
}

export class DingdingReactions {
  private readonly active = new Map<string, { appKey: string; target: DingdingReactionTarget }>()
  private readonly restClientFor: (appKey: string) => DingdingRestClient | null

  constructor(deps: { restClientFor: (appKey: string) => DingdingRestClient | null }) {
    this.restClientFor = deps.restClientFor
  }

  /** Adds the Thinking reaction to the message this turn answers; false when not shown. */
  async reply(
    appKey: string,
    externalId: string,
    target: DingdingReactionTarget
  ): Promise<boolean> {
    const rest = this.restClientFor(appKey)
    if (!rest || !target.openMessageId) {
      return false
    }
    this.active.set(`${appKey}\0${externalId}`, { appKey, target })
    try {
      await rest.emotionReply(dingdingEmotionBody(target))
      return true
    } catch {
      return false
    }
  }

  /** Recalls the reaction added for this conversation's turn, if one was added. */
  async recall(appKey: string, externalId: string): Promise<void> {
    const key = `${appKey}\0${externalId}`
    const active = this.active.get(key)
    if (!active) {
      return
    }
    this.active.delete(key)
    const rest = this.restClientFor(appKey)
    if (!rest) {
      return
    }
    try {
      await rest.emotionRecall(dingdingEmotionBody(active.target))
    } catch {
      // Best-effort: the turn's answer still goes out.
    }
  }

  clearApp(appKey: string): void {
    for (const key of [...this.active.keys()]) {
      if (key.startsWith(`${appKey}\0`)) {
        this.active.delete(key)
      }
    }
  }

  clear(): void {
    this.active.clear()
  }
}
