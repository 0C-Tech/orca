// DingTalk conversation identity helpers. A DingTalk group or DM is a single conversation: there
// is no thread id, so the external id is the conversationId and nothing is appended to it.
export function dingdingConversationExternalId(conversationId: string): string {
  return conversationId
}

/** The reply outbox account a DingTalk conversation's answers drain under. */
export const dingdingReplyAccount = (conversationId: string): string => `dingding:${conversationId}`
