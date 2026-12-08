/** The PMIS MCP transport: one SSE session per round, and `tools/call` over JSON-RPC on it. */
import { validItems } from '../../../infra/commands.ts'
import { StorySchema, type Story } from './read.ts'

/** What the transport needs to reach PMIS: the SSE address, the token this machine was given, and whose stories to read. */
export interface PmisMcpOptions { url: string; token: string; people?: readonly string[]; pageSize?: number; timeoutMs?: number }

/** The read a round needs, so a test can answer it without a network. */
export interface PmisTransport { query(signal?: AbortSignal): Promise<Story[]> }

/** The fields the list asks PMIS for: enough to name the story and say which status it is in. */
const FIELDS = 'story_name,status,story_type,dev_owner,plan_release_date'
/** How many pages one round reads; a person who takes part in more stories than this is read up to here. */
const PAGES = 5
/** The list filter for the people one round watches: `__ME__` for the account itself, and whoever the settings name. */
export const partnerFilter = (watchers: readonly string[]): string => JSON.stringify({
  displayFieldName: FIELDS,
  viewConditionGroupDTOList: [{ groupId: 1, viewFieldConditionDTOList: [
    { groupId: 1, fieldNameEn: 'partner', conditionType: 5, fieldType: 6, fieldPropertyType: 1,
      viewCondition: `user=${watchers.join(',')}` },
  ] }],
})

/** One event of the stream: its name, and the data lines joined by newlines. */
interface Event { event: string; data: string }

/** Reads a `text/event-stream` body into events, one `next()` at a time. */
class SseReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly decoder = new TextDecoder()
  private buffer = ''
  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) { this.reader = reader }

  async next(): Promise<Event> {
    for (;;) {
      const end = this.buffer.indexOf('\n\n')
      if (end >= 0) {
        const parsed = this.parse(this.buffer.slice(0, end))
        this.buffer = this.buffer.slice(end + 2)
        if (parsed) return parsed
        continue
      }
      const { value, done } = await this.reader.read()
      if (done) throw new Error('PMIS MCP closed the stream')
      this.buffer += this.decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    }
  }

  /** The name and data of one event block; a block that carries only comments is no event. */
  private parse(block: string): Event | undefined {
    const lines = block.split('\n')
    const event = lines.find(line => line.startsWith('event:'))?.slice('event:'.length).trim() || 'message'
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice('data:'.length).trim()).join('\n')
    return data ? { event, data } : undefined
  }
}

/** A record names the technical owner twice: an id in `devOwner`, and the person in `devOwnerInfo`. */
const person = (record: Record<string, unknown>): unknown => record.devOwnerInfo ?? record.devOwner

/** The stories a `query_story` answer carries: the tool prints its JSON in one text block, under `page.records`. */
function recordsOf(result: unknown): Story[] {
  const content = (result as { content?: { type?: string; text?: string }[] } | null)?.content ?? []
  const text = content.find(item => item?.type === 'text')?.text
  if (!text) throw new Error('PMIS MCP answered no text')
  const page = (JSON.parse(text) as { page?: { records?: unknown[] } }).page
  const records = (page?.records ?? []).map(item => {
    const record = (item ?? {}) as Record<string, unknown>
    return { ...record, id: record.id ?? record.storyId, devOwner: person(record) }
  })
  return validItems(StorySchema, records)
}

/** PMIS over MCP: opens a session, asks for the stories of everyone watched, and reads every page it asks for. */
export class PmisMcp implements PmisTransport {
  private readonly options: PmisMcpOptions
  private calls = 0
  constructor(options: PmisMcpOptions) { this.options = options }

  async query(signal?: AbortSignal): Promise<Story[]> {
    const { signal: stop, done } = deadline(this.options.timeoutMs ?? 30000, signal)
    try {
      const { stream, endpoint } = await this.open(stop)
      const stories: Story[] = []
      for (let page = 1; page <= PAGES; page += 1) {
        const answer = await this.call(stream, endpoint, 'query_story',
          { pageNum: page, pageSize: this.options.pageSize ?? 50, requestBody: partnerFilter(this.options.people ?? []) }, stop)
        const records = recordsOf(answer)
        stories.push(...records)
        if (records.length < (this.options.pageSize ?? 50)) break
      }
      return stories
    } finally {
      done()
    }
  }

  /** Starts the SSE session, whose first event names where its messages are posted. */
  private async open(signal: AbortSignal): Promise<{ stream: SseReader; endpoint: string }> {
    const response = await fetch(this.options.url, {
      headers: { Authorization: this.options.token, Accept: 'text/event-stream' }, signal })
    if (!response.ok || !response.body) throw new Error(`PMIS MCP answered ${response.status} for the stream`)
    const stream = new SseReader(response.body.getReader())
    const first = await stream.next()
    if (first.event !== 'endpoint') throw new Error(`PMIS MCP started with ${first.event}, not endpoint`)
    return { stream, endpoint: new URL(first.data, this.options.url).toString() }
  }

  /** Posts one `tools/call` and waits for the answer that carries its id, which arrives on the stream. */
  private async call(stream: SseReader, endpoint: string, name: string, args: unknown, signal: AbortSignal): Promise<unknown> {
    const id = ++this.calls
    const response = await fetch(endpoint, { method: 'POST', signal,
      headers: { Authorization: this.options.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) })
    if (!response.ok) throw new Error(`PMIS MCP answered ${response.status} to ${name}`)
    for (;;) {
      const event = await stream.next()
      if (event.event !== 'message') continue
      const message = JSON.parse(event.data) as { id?: number; error?: { message?: string }; result?: unknown }
      if (message.id !== id) continue
      if (message.error) throw new Error(`PMIS MCP answered ${name} with ${message.error.message ?? 'an error'}`)
      return message.result
    }
  }
}

/** One abort signal for a whole round: the caller's, and a timeout, released when the round ends. */
function deadline(timeoutMs: number, signal?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`PMIS MCP took longer than ${timeoutMs} ms`)), timeoutMs)
  const forward = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', forward, { once: true })
  return { signal: controller.signal, done: () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forward)
    controller.abort()
  } }
}
