import { H as key, S as validItems, s as KV } from "./poll-zGEZvReJ.js";
import { i as appids, s as monitorEnvs } from "./choices-Bs9KWNQ4.js";
import { n as newRound, r as runJson, t as supervise } from "./supervise-DWtwQ8uM.js";
import { z } from "zod";
//#region src/sources/platform/monitor/kind.ts
/** The Monitor source kind: alarms and recoveries of the services an operator names, read through `monitor-cli`. */
const unique = (rows, name) => new Set(rows.map(name)).size === rows.length;
const MonitorConfigSchema = z.object({
	cli: z.string().trim().min(1).default("monitor-cli"),
	env: z.string().trim().min(1).default("cn-prd"),
	appids: z.array(z.object({ appid: z.string().trim().min(1) }).strict()).default([]).refine((rows) => unique(rows, (row) => row.appid), "A service is listed twice"),
	severity: z.enum([
		"",
		"p0",
		"p1",
		"p2"
	]).default(""),
	watchAlarms: z.boolean().default(false),
	watchRecoveries: z.boolean().default(false),
	pollSeconds: z.number().int().min(60).max(3600).default(120),
	failuresBeforeError: z.number().int().min(1).max(20).default(3)
}).strict();
/** The receiving scope each kind of event belongs to, and the switch that opens it. */
const WATCHED = {
	alarm: "watchAlarms",
	recovery: "watchRecoveries"
};
const ROWS = ["alarm", "recovery"];
const ROW_LABEL = {
	alarm: {
		zh: "告警触发",
		en: "An alarm that started firing"
	},
	recovery: {
		zh: "告警恢复",
		en: "An alarm that recovered"
	}
};
/** The receiving scope of a Trigger of this kind, from the `row` its Trigger records. */
const monitorRow = (meta) => ROWS.find((row) => meta.row === row);
/** The stored configuration, or the defaults when what is stored does not parse. */
const configOf = (stored) => MonitorConfigSchema.safeParse(stored).data ?? MonitorConfigSchema.parse({});
/** Whether anything is switched on. */
const monitorReady = (config) => config.watchAlarms || config.watchRecoveries;
const monitorKind = {
	kind: "monitor",
	title: {
		zh: "Monitor 告警平台",
		en: "Monitor alarm platform"
	},
	description: {
		zh: "用 monitor-cli 只读轮询告警平台：告警触发和告警恢复。收到的是平台事件，没有人的消息。",
		en: "Polls the alarm platform read-only through monitor-cli: an alarm that started firing and an alarm that recovered. What arrives are platform events, not a person's messages."
	},
	schema: MonitorConfigSchema,
	choices: {
		"monitor-envs": monitorEnvs,
		appids
	},
	fields: [
		{
			key: "cli",
			type: "text",
			label: {
				zh: "Monitor CLI",
				en: "Monitor CLI"
			},
			hint: {
				zh: "命令名或绝对路径，通常是 monitor-cli。来源和执行器都用它查询告警，只读。",
				en: "A command name or absolute path, usually monitor-cli. Both the Source and the Executor query alarms with it, read-only."
			}
		},
		{
			key: "env",
			type: "combo",
			choices: "monitor-envs",
			label: {
				zh: "Monitor 环境",
				en: "Monitor environment"
			},
			hint: {
				zh: "monitor-cli --env 的环境标识，例如 cn-prd。",
				en: "The environment monitor-cli --env reads, such as cn-prd."
			}
		},
		{
			key: "appids",
			type: "rows",
			label: {
				zh: "告警服务",
				en: "Alarm services"
			},
			hint: {
				zh: "要读告警的服务名。列表为空时读账号能看到的全部告警，量可能很大。",
				en: "The services whose alarms are read. With an empty list every alarm the account can see is read, which may be a lot."
			},
			columns: [{
				key: "appid",
				type: "combo",
				choices: "appids",
				label: {
					zh: "服务名",
					en: "App ID"
				}
			}]
		},
		{
			key: "severity",
			type: "select",
			label: {
				zh: "告警级别",
				en: "Alarm severity"
			},
			options: [
				{
					value: "",
					label: {
						zh: "全部",
						en: "All"
					}
				},
				{
					value: "p0",
					label: {
						zh: "P0",
						en: "P0"
					}
				},
				{
					value: "p1",
					label: {
						zh: "P1",
						en: "P1"
					}
				},
				{
					value: "p2",
					label: {
						zh: "P2",
						en: "P2"
					}
				}
			],
			hint: {
				zh: "只读这个级别的告警。",
				en: "Only alarms of this severity are read."
			}
		},
		{
			key: "watchAlarms",
			type: "switch",
			label: {
				zh: "接收告警触发",
				en: "Receive alarms that start firing"
			},
			hint: {
				zh: "打开后，窗口里新出现的告警会收到，恢复后再次触发的也会收到。从打开的时候开始，不读以前的。",
				en: "An alarm that appears in the window is received, and so is one that fires again after recovering. Starts when switched on; earlier ones are not read."
			}
		},
		{
			key: "watchRecoveries",
			type: "switch",
			label: {
				zh: "接收告警恢复",
				en: "Receive alarms that recover"
			},
			hint: {
				zh: "打开后，收到过触发事件的告警恢复时收到。",
				en: "An alarm whose firing was received is received again when it recovers."
			}
		},
		{
			key: "pollSeconds",
			type: "number",
			advanced: true,
			min: 60,
			max: 3600,
			label: {
				zh: "轮询间隔 / 秒",
				en: "Polling interval / seconds"
			},
			hint: {
				zh: "每次轮询读一遍告警。读取的时间窗是间隔的三倍，至少五分钟，重复的告警不会重复收到。",
				en: "Every poll reads the alarms once. The window read is three times the interval and at least five minutes, so an alarm read twice is received once."
			}
		},
		{
			key: "failuresBeforeError",
			type: "number",
			advanced: true,
			min: 1,
			max: 20,
			label: {
				zh: "连续失败几次后报告异常",
				en: "Failed polls before reporting an error"
			},
			hint: {
				zh: "单次网络中断会在下一次轮询时自动重试，不必报告。",
				en: "A single network interruption is retried on the next poll and need not be reported."
			}
		}
	],
	scope: ({ meta }, config) => {
		const row = monitorRow(meta);
		return {
			listened: true,
			observed: row !== void 0 && config[WATCHED[row]],
			...row ? { row } : {}
		};
	},
	health: ["monitor"],
	policy: {
		schema: z.object({ allowed: z.array(z.object({ id: z.string().trim().min(1) }).strict()).default([]) }).strict(),
		fields: [],
		explicit: {
			zh: "这个来源收到的都是平台事件，没有人的消息，也没有 @ 智能体的说法；只有「名单外 · 未 @」这一格决定事件是否成为候选。",
			en: "Everything this Source receives is a platform event: there is no person's message and nothing addresses the agent, so only the unlisted, unaddressed cell decides whether an event becomes a candidate."
		},
		rows(stored) {
			const config = configOf(stored);
			const row = (id) => ({
				id,
				label: ROW_LABEL[id],
				note: config[WATCHED[id]] ? {
					zh: "接收",
					en: "Received"
				} : {
					zh: "不接收",
					en: "Not received"
				},
				cells: {
					listedUnaddressed: false,
					unlistedAddressed: false,
					unlistedUnaddressed: config[WATCHED[id]]
				}
			});
			return ROWS.map(row);
		},
		warnings(stored, part) {
			const config = configOf(stored);
			const admission = part.admission ?? {};
			const names = (rows, language) => rows.map((id) => ROW_LABEL[id][language]).join(language === "zh" ? "、" : ", ");
			const ignored = ROWS.filter((id) => config[WATCHED[id]] && admission[id]?.unlistedUnaddressed !== "inferred");
			return ignored.length ? [{
				zh: `已打开接收，但接收表里「名单外 · 未 @」还不是「推断的候选」，这些事件会被直接忽略：${names(ignored, "zh")}。`,
				en: `Reception is on, but the unlisted, unaddressed cell is not set to inferred, so these events are ignored: ${names(ignored, "en")}.`
			}] : [];
		}
	},
	environment: {
		variables: [
			{
				key: "DSH_HLL_SUPERAGENT_MONITOR_CLI",
				description: {
					zh: "查询告警平台的命令名或绝对路径；告警只用它读",
					en: "The command name or absolute path that queries the alarm platform; alarms are read with it alone"
				}
			},
			{
				key: "DSH_HLL_SUPERAGENT_MONITOR_ENV",
				description: {
					zh: "Monitor 环境标识，传给 monitor-cli --env，例如 cn-prd",
					en: "The Monitor environment passed to monitor-cli --env, such as cn-prd"
				}
			},
			{
				key: "DSH_HLL_SUPERAGENT_MONITOR_APPIDS",
				description: {
					zh: "这个来源监听的服务名，逗号分隔；为空表示账号能看到的全部",
					en: "The services this Source watches, comma separated; empty means everything the account can see"
				}
			}
		],
		values: ({ config }) => ({
			DSH_HLL_SUPERAGENT_MONITOR_CLI: config.cli,
			DSH_HLL_SUPERAGENT_MONITOR_ENV: config.env,
			DSH_HLL_SUPERAGENT_MONITOR_APPIDS: config.appids.map((row) => row.appid).join(",")
		})
	}
};
//#endregion
//#region src/sources/platform/monitor/read.ts
/** Monitor alarm reads through `monitor-cli`: the alarms of one time window, optionally of one service and one severity. */
/** One alarm of `monitor-cli alert list_alarms`; its timestamps are epoch milliseconds and some fields are absent. */
const AlarmSchema = z.looseObject({
	id: z.number(),
	appid: z.string().nullish(),
	rule_id: z.string().nullish(),
	rule_name: z.string().nullish(),
	rule_type: z.string().nullish(),
	severity: z.string().nullish(),
	status: z.string().nullish(),
	content: z.string().nullish(),
	instance: z.string().nullish(),
	instance_name: z.string().nullish(),
	value: z.union([z.string(), z.number()]).nullish(),
	team: z.string().nullish(),
	path: z.string().nullish(),
	outlier_label: z.string().nullish(),
	owner: z.array(z.unknown()).nullish(),
	contact_users: z.array(z.unknown()).nullish(),
	started_at: z.number().nullish(),
	created_at: z.number().nullish(),
	updated_at: z.number().nullish()
});
/**
* The alarms of one window. The CLI prints a banner on stderr and its result as JSON on stdout, so the arguments stay out of
* the error: they name services. `ret` is the CLI's own status, which is what a refused or failed read reports.
*
* A window that holds more alarms than one page returns the newest ones, so `total` above the page length means older alarms
* of the window were not read.
*/
async function listAlarms(commands, cli, env, query, tally) {
	const args = [
		"--env",
		env,
		"alert",
		"list_alarms",
		`--query.start=${query.start}`,
		`--query.end=${query.end}`,
		"--query.page=1",
		`--query.page_size=${query.pageSize}`,
		...query.appid ? [`--query.appid=${query.appid}`] : [],
		...query.severity ? [`--query.severity=${query.severity}`] : [],
		"--json"
	];
	const parsed = z.looseObject({
		ret: z.number().nullish(),
		msg: z.string().nullish(),
		data: z.looseObject({
			list: z.array(z.unknown()).nullish(),
			total: z.number().nullish()
		}).nullish()
	}).parse(await runJson(commands, cli, args));
	if (parsed.ret !== void 0 && parsed.ret !== 0) throw new Error(`monitor-cli reported a failure: ${(parsed.msg ?? "").slice(0, 200)}`);
	return {
		alarms: validItems(AlarmSchema, parsed.data?.list ?? [], tally),
		total: parsed.data?.total ?? 0
	};
}
//#endregion
//#region src/sources/platform/monitor/trigger.ts
/** Monitor alarms as senderless Triggers: an alarm that started firing, and an alarm that recovered. */
/** The statuses an alarm is still firing in, and the ones it has left. */
const FIRING = /* @__PURE__ */ new Set([
	"firing",
	"active",
	"acked"
]);
const RECOVERED = /* @__PURE__ */ new Set(["recovered", "resolved"]);
const time = (ms) => typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : "";
const people = (alarm) => (alarm.owner?.length ? alarm.owner : alarm.contact_users ?? []).filter((person) => typeof person === "string").join("、");
/**
* One alarm on the Thread of that alarm. The ID carries the status and the alarm's own update time, so an alarm that fires,
* recovers and fires again produces a distinct Trigger each time instead of being deduplicated as the same event.
*/
function alarm(source, item, row, at) {
	const severity = (item.severity ?? "").toUpperCase();
	const title = `${row === "alarm" ? "Monitor 告警触发" : "Monitor 告警恢复"}：${item.rule_name ?? ""}${severity ? `（${severity}）` : ""}`;
	const started = time(item.started_at ?? item.created_at);
	const lines = [
		title,
		item.appid ? `服务：${item.appid}` : "",
		item.content ? `内容：${item.content}` : "",
		item.instance_name || item.instance ? `实例：${item.instance_name ?? item.instance}` : "",
		row === "alarm" && item.value !== null && item.value !== void 0 ? `当前值：${item.value}` : "",
		item.team ? `团队：${item.team}` : "",
		item.path ? `路径：${item.path}` : "",
		people(item) ? `负责人：${people(item)}` : "",
		started ? `开始时间：${started}` : "",
		`时间：${at}`
	].filter(Boolean);
	return {
		id: key("monitor-alarm", source, String(item.id), row, item.status ?? "", String(item.updated_at ?? item.started_at ?? "")),
		source,
		threads: [{
			source,
			id: `alarm:${item.id}`
		}],
		actor: {
			source,
			id: ""
		},
		human: false,
		at,
		text: lines.join("\n"),
		meta: {
			row,
			alarmId: item.id,
			appid: item.appid ?? "",
			ruleId: item.rule_id ?? "",
			ruleName: item.rule_name ?? "",
			severity: item.severity ?? "",
			status: item.status ?? "",
			instance: item.instance_name ?? item.instance ?? "",
			value: String(item.value ?? "")
		}
	};
}
/** An alarm that started firing. */
const alarmTrigger = (source, item, at = (/* @__PURE__ */ new Date()).toISOString()) => alarm(source, item, "alarm", at);
/** An alarm that recovered after it was seen firing. */
const recoveryTrigger = (source, item, at = (/* @__PURE__ */ new Date()).toISOString()) => alarm(source, item, "recovery", at);
//#endregion
//#region src/sources/platform/monitor/poll.ts
/** How many alarms one read asks for; the platform refuses a larger page, and a window that holds more is cut to the newest. */
const LIMIT = 50;
/** The shortest window one read covers, so a slow poll still overlaps the previous one. */
const WINDOW_MS = 3e5;
/**
* Reads the alarms of every configured service once. Each service fails on its own, so a service the account cannot read
* does not keep the others from being read, and a read that has no record yet only writes the baseline: the alarms already
* firing when the Source was switched on are not received.
*/
async function pollMonitor(ctx, instance, config, signal) {
	const commands = ctx.commands.withSignal(signal);
	const round = newRound();
	const stopped = () => !!signal?.aborted || !ctx.config(instance);
	const scopes = config.appids.length ? config.appids.map((row) => row.appid) : [""];
	for (const appid of scopes) {
		if (stopped()) break;
		try {
			await pollScope(ctx, commands, instance, config, appid, round);
		} catch (error) {
			if (!stopped()) round.failures.push(`alarms ${appid || "all"}: ${String(error)}`);
		}
	}
	return round;
}
/** Emits a Trigger for each alarm that appeared, recovered or fired again since the last read of one scope. */
async function pollScope(ctx, commands, instance, config, appid, round) {
	const key = KV.monitor.alarms(instance, appid || "*");
	const known = ctx.state.get(key)?.statuses;
	const end = Date.now();
	const page = await listAlarms(commands, config.cli, config.env, {
		start: end - Math.max(config.pollSeconds * 3e3, WINDOW_MS),
		end,
		pageSize: LIMIT,
		...appid ? { appid } : {},
		...config.severity ? { severity: config.severity } : {}
	}, round.tally);
	if (page.total > page.alarms.length) round.failures.push(`alarms ${appid || "all"}: read ${page.alarms.length} of ${page.total} in the window; narrow the services or the severity`);
	const statuses = { ...known };
	for (const alarm of [...page.alarms].sort((a, b) => (a.started_at ?? a.created_at ?? 0) - (b.started_at ?? b.created_at ?? 0))) {
		const id = String(alarm.id);
		const status = alarm.status ?? "";
		if (!status) continue;
		statuses[id] = status;
		if (!known) continue;
		const before = known[id];
		if (before === status) continue;
		const firing = FIRING.has(status), wasFiring = before !== void 0 && FIRING.has(before);
		if (firing && !wasFiring) {
			if (!config.watchAlarms) continue;
			await ctx.receive(alarmTrigger(instance, alarm));
			round.received += 1;
			ctx.threads.describe(`${instance}:alarm:${id}`, { label: `${alarm.appid ?? appid} ${alarm.rule_name ?? id}` });
		} else if (!firing && wasFiring && RECOVERED.has(status)) {
			if (!config.watchRecoveries) continue;
			await ctx.receive(recoveryTrigger(instance, alarm));
			round.received += 1;
		}
	}
	ctx.state.set(key, { statuses: Object.fromEntries(Object.entries(statuses).slice(-500)) });
}
//#endregion
//#region src/sources/monitor-watch.ts
const kind = monitorKind;
const name = "dsh-hll-superagent-monitor";
const inject = ["hllSuperagent"];
const watched = {
	kind: monitorKind,
	ready: monitorReady,
	poll: pollMonitor
};
function apply(ctx) {
	ctx.effect(() => ctx.hllSuperagent.sources.register(monitorKind), "monitor: source kind");
	ctx.effect(() => supervise(ctx, watched), "monitor: platform polling");
}
//#endregion
export { apply, inject, kind, name };
