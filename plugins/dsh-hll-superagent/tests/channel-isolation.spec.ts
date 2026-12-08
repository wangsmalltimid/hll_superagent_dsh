/**
 * Channel isolation: every message of a ticket that started in a chat Source goes back to that Source only. A Feishu
 * ticket on an installation that also runs GitHub sends its acknowledgement, result and pull-request end notice through
 * the Feishu bot, and never through a comment on the code host.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { Commands } from '../src/infra/commands.ts'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'

let h: Host | undefined
afterEach(async () => { await h?.stop(); h = undefined })

/** The Feishu replies among the bot CLI's calls; reads such as the member sync are not sends. */
const feishuSends = () => vi.mocked(Commands.prototype.lark).mock.calls.filter(([args]) => args.includes('+messages-reply'))
/** The GitHub CLI calls that post a comment; a chat ticket's replies never reach the code host. */
const githubComments = () => vi.mocked(Commands.prototype.gh).mock.calls.filter(([args]) => args.includes('POST'))

it('sends every message of a Feishu ticket to its Feishu conversation and posts no comment on GitHub', async () => {
  h = await startRuntime()
  vi.mocked(Commands.prototype.gh).mockClear()
  vi.mocked(Commands.prototype.lark).mockClear()

  const { ticket, sessionId } = await h.acceptedTicket(feishu('1', '官网页脚改成 © 2026 xsky，改完提个 PR'))
  expect(ticket.channels.map(channel => channel.source)).toEqual(['feishu'])
  await h.runTool(sessionId, 'hll_orchestrator_ack', { trigger_id: ticket.origin.triggerId, text: '收到：改官网页脚。' })
  h.runtime.engine.bindThread(ticket.id, { source: 'github', id: '1' }, true)
  await h.runTool(sessionId, 'hll_orchestrator_report', { state: 'ready', summary: 'Done' })
  await h.runTool(h.runtime.masterId, 'hll_orchestrator_reply', { purpose: 'result', ticket_id: ticket.id, text: '页脚已改好：PR #1。' })
  // A ticket that ends with its pull request tells every conversation of the ticket, which here is the Feishu one alone.
  h.runtime.engine.threadClosed({ source: 'github', id: '1' }, 'merged', '2026-11-03T19:47:00Z')
  await h.runtime.idle(); await h.runtime.sendReplies()

  const receipts = h.runtime.store.db.prepare("SELECT value FROM outbox WHERE value ->> '$.ticketId' = ?").all(ticket.id)
    .map(row => JSON.parse(String(row.value)) as { kind: string; status: string; channel: { source: string } })
  expect(receipts.map(receipt => receipt.kind).sort()).toEqual(['acknowledgement', 'notice', 'reply'])
  expect(receipts.map(receipt => [receipt.channel.source, receipt.status])).toEqual(receipts.map(() => ['feishu', 'sent']))
  expect(feishuSends().map(([args]) => args.slice(0, 2))).toEqual(receipts.map(() => ['im', '+messages-reply']))
  expect(githubComments()).toEqual([])
})
