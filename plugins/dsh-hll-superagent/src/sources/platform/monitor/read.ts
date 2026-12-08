/** Monitor alarm reads through `monitor-cli`: the alarms of one time window, optionally of one service and one severity. */
import { z } from 'zod'
import { validItems, type Commands, type Tally } from '../../../infra/commands.ts'
import { runJson } from '../cli.ts'

/** One alarm of `monitor-cli alert list_alarms`; its timestamps are epoch milliseconds and some fields are absent. */
export const AlarmSchema = z.looseObject({
  id: z.number(), appid: z.string().nullish(), rule_id: z.string().nullish(), rule_name: z.string().nullish(),
  rule_type: z.string().nullish(), severity: z.string().nullish(), status: z.string().nullish(), content: z.string().nullish(),
  instance: z.string().nullish(), instance_name: z.string().nullish(), value: z.union([z.string(), z.number()]).nullish(),
  team: z.string().nullish(), path: z.string().nullish(), outlier_label: z.string().nullish(),
  owner: z.array(z.unknown()).nullish(), contact_users: z.array(z.unknown()).nullish(),
  started_at: z.number().nullish(), created_at: z.number().nullish(), updated_at: z.number().nullish(),
})
export type Alarm = z.infer<typeof AlarmSchema>

/** One window of alarms to read; the page is always the first, as the window bounds the result. */
export interface AlarmQuery { start: number; end: number; pageSize: number; appid?: string; severity?: string }
/** What one read returned: the alarms of the page, and how many the window holds in all. */
export interface AlarmPage { alarms: Alarm[]; total: number }

/**
 * The alarms of one window. The CLI prints a banner on stderr and its result as JSON on stdout, so the arguments stay out of
 * the error: they name services. `ret` is the CLI's own status, which is what a refused or failed read reports.
 *
 * A window that holds more alarms than one page returns the newest ones, so `total` above the page length means older alarms
 * of the window were not read.
 */
export async function listAlarms(commands: Commands, cli: string, env: string, query: AlarmQuery, tally?: Tally): Promise<AlarmPage> {
  const args = ['--env', env, 'alert', 'list_alarms', `--query.start=${query.start}`, `--query.end=${query.end}`, '--query.page=1',
    `--query.page_size=${query.pageSize}`, ...query.appid ? [`--query.appid=${query.appid}`] : [],
    ...query.severity ? [`--query.severity=${query.severity}`] : [], '--json']
  const parsed = z.looseObject({ ret: z.number().nullish(), msg: z.string().nullish(),
    data: z.looseObject({ list: z.array(z.unknown()).nullish(), total: z.number().nullish() }).nullish() }).parse(await runJson(commands, cli, args))
  if (parsed.ret !== undefined && parsed.ret !== 0) throw new Error(`monitor-cli reported a failure: ${(parsed.msg ?? '').slice(0, 200)}`)
  // A window with no alarm at all comes back as `list: null` rather than an empty page.
  return { alarms: validItems(AlarmSchema, parsed.data?.list ?? [], tally), total: parsed.data?.total ?? 0 }
}
