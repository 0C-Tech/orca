// DingTalk interactive-card API bodies: prompt cards (create / retire) and the per-turn streaming
// status card. The console-built card templates bind these cardParamMap keys and callback params.
import { createHash, randomUUID } from 'node:crypto'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { DingdingRestClient } from './dingding-rest-client'

export type DingdingPromptCard = {
  outTrackId: string
  appKey: string
  externalId: string
  conversationType: '1' | '2'
  promptId: string
  options: { id: string; label: string }[]
}

export type DingdingPromptCardTarget = {
  appKey: string
  externalId: string
  robotCode: string
  conversationType: '1' | '2'
  conversationId: string
  staffId: string
}

/** The deterministic outTrackId of one prompt's card (same prompt = same card, never a second). */
export function dingdingPromptCardKey(
  appKey: string,
  externalId: string,
  promptId: string
): string {
  const digest = createHash('sha256')
    .update(`${appKey}\0${externalId}\0${promptId}`)
    .digest('hex')
    .slice(0, 24)
  return `ddpc_${digest}`
}

export function dingdingStatusCardKey(appKey: string, externalId: string, turnId: number): string {
  const digest = createHash('sha256')
    .update(`${appKey}\0${externalId}\0status\0${turnId}`)
    .digest('hex')
    .slice(0, 24)
  return `ddsc_${digest}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** What one interactive-card button tap carries (DingTalk /v1.0/card/instances/callback data). */
export type DingdingCardAction = {
  outTrackId: string
  actorStaffId: string
  action: 'answer' | 'stop'
  optionId?: string
}

/** Parses a card callback's data frame; null for anything that is not one of our actions. */
export function parseDingdingCardAction(raw: unknown): DingdingCardAction | null {
  const outer = parseJson(raw)
  if (!isRecord(outer)) {
    return null
  }
  const outTrackId = textOf(outer.outTrackId)
  const actorStaffId = textOf(outer.userId)
  if (!outTrackId || !actorStaffId) {
    return null
  }
  const content = parseJson(outer.content)
  const privateData = isRecord(content) ? content.cardPrivateData : undefined
  const params = isRecord(privateData) && isRecord(privateData.params) ? privateData.params : {}
  const actionIds =
    isRecord(privateData) && Array.isArray(privateData.actionIds)
      ? privateData.actionIds.filter((entry): entry is string => typeof entry === 'string')
      : []
  const actionText = textOf(params.action)
  if (actionText === 'stop') {
    return { outTrackId, actorStaffId, action: 'stop' }
  }
  let optionId = textOf(params.optionId) || textOf(params.option)
  if (!optionId) {
    for (const id of actionIds) {
      if (id.startsWith('option:') || id.startsWith('answer:')) {
        optionId = id.slice(id.indexOf(':') + 1)
        break
      }
    }
  }
  if (actionText === 'answer' || (actionText === '' && optionId)) {
    return optionId ? { outTrackId, actorStaffId, action: 'answer', optionId } : null
  }
  if (actionText === '' && actionIds.includes('stop')) {
    return { outTrackId, actorStaffId, action: 'stop' }
  }
  return null
}

/** The card's own title/text for a prompt, or null when this prompt shows no actionable card. */
export function dingdingPromptCardText(
  prompt: ConnectorPrompt
): { title: string; text: string } | null {
  if (prompt.kind === 'unsupported') {
    return null
  }
  if (prompt.kind === 'approval') {
    return {
      title: `Approve ${prompt.tool}`,
      text: prompt.summary ?? ''
    }
  }
  return {
    title: prompt.header ?? 'Question',
    text: prompt.question
  }
}

function deliverModel(target: DingdingPromptCardTarget): Record<string, unknown> {
  if (target.conversationType === '2') {
    return {
      openSpaceId: `dtv1.card//IM_GROUP.${target.conversationId}`,
      imGroupOpenDeliverModel: { robotCode: target.robotCode }
    }
  }
  return {
    openSpaceId: `dtv1.card//IM_ROBOT.${target.staffId}`,
    imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode: target.robotCode }
  }
}

export type PostDingdingPromptCardOptions = {
  templateId: string
}

/** Creates and delivers one prompt card. Null when the prompt has no buttoned card to show. */
export async function postDingdingPromptCard(
  rest: DingdingRestClient,
  target: DingdingPromptCardTarget,
  prompt: ConnectorPrompt,
  options: PostDingdingPromptCardOptions
): Promise<DingdingPromptCard | null> {
  if (!options.templateId || prompt.kind === 'unsupported' || prompt.options.length === 0) {
    return null
  }
  // A shared place never shows a 0tan-raised prompt's text or options.
  if (target.conversationType === '2' && prompt.raisedBy === 'orca') {
    return null
  }
  const text = dingdingPromptCardText(prompt)
  if (!text) {
    return null
  }
  const outTrackId = dingdingPromptCardKey(target.appKey, target.externalId, prompt.promptId)
  const optionList = prompt.options.map((option) => ({ id: option.id, label: option.label }))
  await rest.createAndDeliverCard({
    cardTemplateId: options.templateId,
    outTrackId,
    cardData: {
      cardParamMap: {
        promptId: prompt.promptId,
        title: text.title,
        text: text.text,
        optionsJson: JSON.stringify(optionList),
        answered: '0',
        retired: '0',
        statusText: ''
      }
    },
    callbackType: 'STREAM',
    userIdType: 1,
    ...deliverModel(target)
  })
  return {
    outTrackId,
    appKey: target.appKey,
    externalId: target.externalId,
    conversationType: target.conversationType,
    promptId: prompt.promptId,
    options: optionList
  }
}

export type DingdingPromptCardRetirement =
  | { kind: 'answered'; answeredWith?: string }
  | { kind: 'closed' }

/** The cardParamMap that turns a prompt card inert once it is answered, superseded or ended. */
export function dingdingRetiredCardParams(
  why: DingdingPromptCardRetirement
): Record<string, string> {
  const statusText =
    why.kind === 'closed'
      ? 'This prompt is no longer pending.'
      : why.answeredWith
        ? `Answered: ${why.answeredWith}`
        : 'Answered in 0tan'
  return {
    answered: why.kind === 'answered' ? '1' : '0',
    retired: '1',
    statusText
  }
}

/** Best-effort retirement: a card that fails to update is left as it was without blocking others. */
export async function retireDingdingPromptCards(
  rest: DingdingRestClient | null | undefined,
  cards: readonly DingdingPromptCard[],
  why: DingdingPromptCardRetirement
): Promise<void> {
  if (!rest) {
    return
  }
  const cardParamMap = dingdingRetiredCardParams(why)
  for (const card of cards) {
    await rest
      .updateCardInstance({
        outTrackId: card.outTrackId,
        cardData: { cardParamMap },
        cardUpdateOptions: { updateCardDataByKey: true, updatePrivateDataByKey: true }
      })
      .catch(() => undefined)
  }
}

export type DingdingStatusCardTarget = DingdingPromptCardTarget

/** Creates the per-turn streaming status card; null when no template is configured. */
export async function createDingdingStatusCard(
  rest: DingdingRestClient,
  target: DingdingStatusCardTarget,
  outTrackId: string,
  options: { templateId: string; title: string; text: string }
): Promise<boolean> {
  if (!options.templateId) {
    return false
  }
  await rest.createAndDeliverCard({
    cardTemplateId: options.templateId,
    outTrackId,
    cardData: {
      cardParamMap: {
        title: options.title,
        text: options.text,
        status: 'thinking',
        stop: '1'
      }
    },
    callbackType: 'STREAM',
    userIdType: 1,
    ...deliverModel(target)
  })
  return true
}

/** Streams new content into a status card; the finalize call marks the card finished. */
export async function updateDingdingStatusCard(
  rest: DingdingRestClient,
  outTrackId: string,
  text: string,
  options: { key: string; finalize?: boolean }
): Promise<void> {
  await rest.streamCard({
    outTrackId,
    guid: randomUUID(),
    key: options.key,
    content: text,
    isFull: true,
    isFinalize: options.finalize === true,
    isError: false
  })
}
