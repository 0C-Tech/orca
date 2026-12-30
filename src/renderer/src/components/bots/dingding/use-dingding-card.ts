import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botDingdingCalls } from '@/lib/bot-dingding-calls'
import { useBotDingding } from '@/lib/bot-dingding-state'
import { dingdingMembersOf, type Bot, type BotDingdingApp } from '#shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { dingdingCardFace } from './bot-dingding-card-face'

export function useDingdingCard(bot: Bot, app: BotDingdingApp) {
  const t = useTranslate()
  const view = useBotDingding(bot.hostId, !bot.shareViewer)
  const face = dingdingCardFace(app, view)
  const service = t('bots.dingding.serviceName', '钉钉')
  const place = face.live?.appName || app.appName || service

  const people = useMemo((): BotWhoCanAskService => {
    const ownerId = face.live?.ownerStaffId ?? app.ownerStaffId ?? null
    const liveOwnerName = face.live?.ownerName ?? app.ownerName ?? null
    return {
      listed: (members) => dingdingMembersOf(members, app.appKey),
      stamp: { source: 'dingding', workspaceId: app.appKey },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botDingdingCalls(bot.hostId).people({
          botId: bot.id,
          appKey: app.appKey,
          query
        })
        if (!res.ok) {
          return res
        }
        return {
          ok: true,
          value: {
            members: res.value.people.map((person) => ({
              id: person.staffId,
              name: person.name || person.staffId
            })),
            complete: true
          }
        }
      },
      errorMessage: () =>
        t(
          'bots.dingding.whoCanAsk.loadFailed',
          'Could not load people from {{service}}. Try again.',
          {
            service
          }
        ),
      searchPlaceholder: t('bots.dingding.whoCanAsk.searchIn', 'Search people in {{org}}', {
        org: place
      }),
      peopleHeading: t('bots.dingding.whoCanAsk.peopleIn', 'People in {{org}}', { org: place }),
      addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) => ({
        title: t('bots.dingding.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
        detail: t(
          'bots.dingding.whoCanAsk.noMatchDetail',
          'People {{name}} has seen in {{org}} appear here.',
          { name: bot.name, org: place }
        )
      }),
      ownerId,
      ownerName: liveOwnerName,
      kind: 'dingding',
      connector: service,
      workspace: place,
      outsiders: t(
        'bots.dingding.whoCanAsk.outsiders',
        'Everyone else is told that only the owner or invited people can ask.'
      ),
      notYet: t('bots.dingding.whoCanAsk.notYet', 'Reconnect {{service}} to add people.', {
        service
      }),
      accessRequests: null
    }
  }, [
    app.appKey,
    app.ownerName,
    app.ownerStaffId,
    bot.hostId,
    bot.id,
    bot.name,
    face.live,
    place,
    service,
    t
  ])

  return { view, face, service, place, people }
}
