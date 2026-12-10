import { H as key, S as validItems, W as isoTime, s as KV } from "./poll-zGEZvReJ.js";
import { i as appids, n as apolloClusters, o as loneEnvs, r as apolloNamespaces, t as LONE_ENVS } from "./choices-Bs9KWNQ4.js";
import { n as newRound, r as runJson, t as supervise } from "./supervise-DWtwQ8uM.js";
import { z } from "zod";
//#region src/sources/platform/lone/kind.ts
/** The Lone source kind: release, Apollo and build events of the services an operator names, read through `lone-cli`. */
const ServiceSchema = z.object({
	appid: z.string().trim().min(1),
	relType: z.enum(["1", "2"]).default("2")
}).strict();
const ApolloSchema = z.object({
	appid: z.string().trim().min(1),
	namespace: z.string().trim().min(1).default("application"),
	cluster: z.string().trim().min(1).default("default")
}).strict();
const unique = (rows, name) => new Set(rows.map(name)).size === rows.length;
const LoneConfigSchema = z.object({
	cli: z.string().trim().min(1).default("lone-cli"),
	env: z.enum(LONE_ENVS).default("cn-prd"),
	services: z.array(ServiceSchema).default([]).refine((rows) => unique(rows, (row) => `${row.appid}/${row.relType}`), "A service is listed twice"),
	apollo: z.array(ApolloSchema).default([]).refine((rows) => unique(rows, (row) => `${row.appid}/${row.namespace}/${row.cluster}`), "A namespace is listed twice"),
	namespacePresets: z.string().default(""),
	clusterPresets: z.string().default(""),
	watchRelease: z.boolean().default(false),
	watchApollo: z.boolean().default(false),
	watchBuild: z.boolean().default(false),
	pollSeconds: z.number().int().min(60).max(3600).default(120),
	failuresBeforeError: z.number().int().min(1).max(20).default(3)
}).strict();
/** The receiving scope each kind of event belongs to, and the switch that opens it. */
const WATCHED = {
	release: "watchRelease",
	apollo: "watchApollo",
	build: "watchBuild"
};
const ROWS = [
	"release",
	"apollo",
	"build"
];
const ROW_LABEL = {
	release: {
		zh: "发布成功或失败",
		en: "A release that succeeded or failed"
	},
	apollo: {
		zh: "Apollo 配置变更",
		en: "An Apollo namespace that changed"
	},
	build: {
		zh: "构建产物",
		en: "A new build artifact"
	}
};
/** The receiving scope of a Trigger of this kind, from the `row` its Trigger records. */
const loneRow = (meta) => ROWS.find((row) => meta.row === row);
/** The stored configuration, or the defaults when what is stored does not parse. */
const configOf = (stored) => LoneConfigSchema.safeParse(stored).data ?? LoneConfigSchema.parse({});
/** Whether anything is switched on that has a target to read. */
const loneReady = (config) => config.watchRelease && config.services.length > 0 || config.watchBuild && config.services.length > 0 || config.watchApollo && config.apollo.length > 0;
const loneKind = {
	kind: "lone",
	title: {
		zh: "Lone 发布平台",
		en: "Lone release platform"
	},
	description: {
		zh: "用 lone-cli 只读轮询 Lone 平台：发布成功或失败（含多泳道）、Apollo 配置变更、新构建产物。收到的是平台事件，没有人的消息。",
		en: "Polls the Lone platform read-only through lone-cli: a release that succeeded or failed (swim lanes included), an Apollo namespace that changed, and a new build artifact. What arrives are platform events, not a person's messages."
	},
	schema: LoneConfigSchema,
	choices: {
		"lone-envs": loneEnvs,
		appids,
		"apollo-clusters": apolloClusters,
		"apollo-namespaces": apolloNamespaces
	},
	fields: [
		{
			key: "cli",
			type: "text",
			label: {
				zh: "Lone CLI",
				en: "Lone CLI"
			},
			hint: {
				zh: "命令名或绝对路径，通常是 lone-cli。来源和执行器都用它查询平台，只读。",
				en: "A command name or absolute path, usually lone-cli. Both the Source and the Executor query the platform with it, read-only."
			}
		},
		{
			key: "env",
			type: "combo",
			choices: "lone-envs",
			label: {
				zh: "Lone 环境",
				en: "Lone environment"
			},
			hint: {
				zh: "lone-cli -e 的环境标识。",
				en: "The environment lone-cli -e reads."
			}
		},
		{
			key: "services",
			type: "rows",
			label: {
				zh: "发布服务",
				en: "Release services"
			},
			hint: {
				zh: "服务名和发布方式。发布事件和构建产物都按这份列表查询；列表为空时这两项没有可读的内容。",
				en: "Service names and release types. Both release events and build artifacts are read for this list; with an empty list neither has anything to read."
			},
			columns: [{
				key: "appid",
				type: "combo",
				choices: "appids",
				label: {
					zh: "服务名",
					en: "App ID"
				}
			}, {
				key: "relType",
				type: "select",
				label: {
					zh: "发布方式",
					en: "Release type"
				},
				options: [{
					value: "1",
					label: {
						zh: "ECS",
						en: "ECS"
					}
				}, {
					value: "2",
					label: {
						zh: "K8S",
						en: "K8S"
					}
				}]
			}]
		},
		{
			key: "apollo",
			type: "rows",
			label: {
				zh: "Apollo 配置空间",
				en: "Apollo namespaces"
			},
			hint: {
				zh: "服务名、分组和配置空间。分组默认 default，配置空间默认 application；泳道配置把分组写成 zone-1、zone-2。",
				en: "Service name, cluster and namespace. The cluster defaults to default and the namespace to application; a swim-lane configuration names its cluster zone-1 or zone-2."
			},
			columns: [
				{
					key: "appid",
					type: "combo",
					choices: "appids",
					label: {
						zh: "服务名",
						en: "App ID"
					}
				},
				{
					key: "cluster",
					type: "combo",
					choices: "apollo-clusters",
					label: {
						zh: "分组",
						en: "Cluster"
					}
				},
				{
					key: "namespace",
					type: "combo",
					choices: "apollo-namespaces",
					label: {
						zh: "配置空间",
						en: "Namespace"
					}
				}
			]
		},
		{
			key: "namespacePresets",
			type: "textarea",
			rows: 3,
			label: {
				zh: "常用配置空间",
				en: "Common namespaces"
			},
			hint: {
				zh: "每行或用逗号分隔多个名称，会作为配置空间下拉的候选；例如 application、application_common、jdbc_group_dal。",
				en: "One name per line or comma separated; they are suggested in the namespace dropdown, such as application, application_common, jdbc_group_dal."
			}
		},
		{
			key: "clusterPresets",
			type: "textarea",
			rows: 3,
			label: {
				zh: "常用分组",
				en: "Common clusters"
			},
			hint: {
				zh: "每行或用逗号分隔多个名称，会追加到分组下拉的候选里；例如 zone-1、zone-2、v61890。",
				en: "One name per line or comma separated; they are appended to the cluster dropdown, such as zone-1, zone-2, v61890."
			}
		},
		{
			key: "watchRelease",
			type: "switch",
			label: {
				zh: "接收发布成功和失败",
				en: "Receive releases that succeeded or failed"
			},
			hint: {
				zh: "打开后，发布记录变成成功或失败时收到；多泳道发布在事件里写明泳道。从打开的时候开始，不读以前的。",
				en: "A release record that turns successful or failed is received, and a swim-lane release names its lane. Starts when switched on; earlier ones are not read."
			}
		},
		{
			key: "watchApollo",
			type: "switch",
			label: {
				zh: "接收 Apollo 配置变更",
				en: "Receive Apollo configuration changes"
			},
			hint: {
				zh: "打开后，配置空间里任何一个 key 的值变了都会收到，事件里写明改了哪些 key。从打开的时候开始，不读以前的值。",
				en: "Any key of a namespace whose value changed is received, and the event names the keys. Starts when switched on; earlier values are not read."
			}
		},
		{
			key: "watchBuild",
			type: "switch",
			label: {
				zh: "接收构建成功",
				en: "Receive successful builds"
			},
			hint: {
				zh: "打开后，发布服务列表里的服务出现新的构建产物时收到。从打开的时候开始，不读以前的。",
				en: "A new build artifact of a service on the release list is received. Starts when switched on; earlier ones are not read."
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
				zh: "每次轮询读一遍所有打开的项。",
				en: "Every poll reads each item that is switched on."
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
		const row = loneRow(meta);
		return {
			listened: true,
			observed: row !== void 0 && config[WATCHED[row]],
			...row ? { row } : {}
		};
	},
	health: ["lone"],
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
			const empty = [
				...config.watchRelease && !config.services.length ? ["release"] : [],
				...config.watchBuild && !config.services.length ? ["build"] : [],
				...config.watchApollo && !config.apollo.length ? ["apollo"] : []
			];
			return [...ignored.length ? [{
				zh: `已打开接收，但接收表里「名单外 · 未 @」还不是「推断的候选」，这些事件会被直接忽略：${names(ignored, "zh")}。`,
				en: `Reception is on, but the unlisted, unaddressed cell is not set to inferred, so these events are ignored: ${names(ignored, "en")}.`
			}] : [], ...empty.length ? [{
				zh: `已打开接收，但还没有配置要读的服务或配置空间：${names(empty, "zh")}。`,
				en: `Reception is on, but no service or namespace is configured to read: ${names(empty, "en")}.`
			}] : []];
		}
	},
	environment: {
		variables: [
			{
				key: "DSH_HLL_SUPERAGENT_LONE_CLI",
				description: {
					zh: "查询 Lone 平台的命令名或绝对路径；发布记录、Apollo 配置和构建产物都只用它读",
					en: "The command name or absolute path that queries the Lone platform; release records, Apollo configuration and build artifacts are read with it alone"
				}
			},
			{
				key: "DSH_HLL_SUPERAGENT_LONE_ENV",
				description: {
					zh: "Lone 环境标识，传给 lone-cli -e，例如 cn-prd",
					en: "The Lone environment passed to lone-cli -e, such as cn-prd"
				}
			},
			{
				key: "DSH_HLL_SUPERAGENT_LONE_APPIDS",
				description: {
					zh: "这个来源监听的服务名，逗号分隔；不在其中的服务不读",
					en: "The services this Source watches, comma separated; a service outside the list is not read"
				}
			}
		],
		values: ({ config }) => ({
			DSH_HLL_SUPERAGENT_LONE_CLI: config.cli,
			DSH_HLL_SUPERAGENT_LONE_ENV: config.env,
			DSH_HLL_SUPERAGENT_LONE_APPIDS: [.../* @__PURE__ */ new Set([...config.services.map((row) => row.appid), ...config.apollo.map((row) => row.appid)])].join(",")
		})
	}
};
//#endregion
//#region src/sources/platform/lone/read.ts
/** Lone platform reads through `lone-cli`: release records, the values of an Apollo namespace, and build artifacts. */
/**
* One release record of `lone-cli release list`. `status` is 0 未发布, 1 成功, 2 失败, 3 进行中; a non-empty `hll_zone`
* marks a swim-lane release, and `hll_group` the group it belongs to.
*/
const ReleaseSchema = z.looseObject({
	id: z.string(),
	status: z.string(),
	service: z.string().nullish(),
	rel_type: z.union([z.string(), z.number()]).nullish(),
	hll_group: z.string().nullish(),
	hll_zone: z.string().nullish(),
	build_branch: z.string().nullish(),
	build_id: z.string().nullish(),
	build_version: z.string().nullish(),
	release_version: z.string().nullish(),
	task_name: z.string().nullish(),
	user_name: z.string().nullish(),
	created_at: z.string().nullish(),
	updated_at: z.string().nullish(),
	extra: z.string().nullish()
});
/** One configuration item of `lone-cli apollo namespace`. */
const ApolloItemSchema = z.looseObject({
	key: z.string(),
	value: z.string().nullish(),
	isDeleted: z.boolean().nullish()
});
/** One build artifact of `lone-cli ci artifacts`. */
const ArtifactSchema = z.looseObject({
	artifact_id: z.number(),
	artifact_created_at: z.string().nullish(),
	build_branch: z.string().nullish(),
	build_created_by: z.string().nullish(),
	build_version: z.string().nullish(),
	image_repo: z.string().nullish(),
	name: z.string().nullish(),
	pipeline_name: z.string().nullish(),
	pipeline_run_id: z.number().nullish(),
	short_name: z.string().nullish(),
	size: z.string().nullish()
});
/** The `{ ok, data }` envelope every `lone-cli` read prints; a read that reports a failure has no usable `data`. */
function data(schema, output) {
	const parsed = z.looseObject({
		ok: z.boolean().nullish(),
		data: schema
	}).parse(output);
	if (parsed.ok === false) throw new Error("lone-cli reported a failure");
	return parsed.data;
}
/** The newest `limit` release records of one service, newest first. */
async function listReleases(commands, cli, env, target, limit, tally) {
	const listed = data(z.array(z.unknown()).nullish(), await runJson(commands, cli, [
		"-e",
		env,
		"release",
		"list",
		"--appid",
		target.appid,
		"--rel-type",
		target.relType,
		"--limit",
		String(limit)
	]));
	return validItems(ReleaseSchema, listed ?? [], tally);
}
/** The live values of one Apollo namespace by key; items the namespace marks deleted are left out. */
async function readNamespace(commands, cli, env, target, tally) {
	const items = validItems(ApolloItemSchema, data(z.array(z.unknown()).nullish(), await runJson(commands, cli, [
		"-e",
		env,
		"apollo",
		"namespace",
		"--appid",
		target.appid,
		"--namespaceName",
		target.namespace,
		"--cluster-name",
		target.cluster
	])) ?? [], tally);
	const values = {};
	for (const item of items) if (item.isDeleted !== true) values[item.key] = item.value ?? "";
	return values;
}
/** The newest `limit` build artifacts of one service, newest first. */
async function listArtifacts(commands, cli, env, appid, limit, tally) {
	const listed = data(z.looseObject({ list: z.array(z.unknown()).nullish() }), await runJson(commands, cli, [
		"-e",
		env,
		"ci",
		"artifacts",
		"--appid",
		appid,
		"--num-per-page",
		String(limit)
	]));
	return validItems(ArtifactSchema, listed.list ?? [], tally).slice(0, limit);
}
//#endregion
//#region src/sources/platform/lone/trigger.ts
/** Lone platform events as senderless Triggers: a release that succeeded or failed, an Apollo namespace that changed, and a new build artifact. */
/** The release statuses a Trigger is raised for; a release still in progress is only recorded. */
const SETTLED = /* @__PURE__ */ new Set(["1", "2"]);
/**
* The time of a record. `lone-cli` prints `YYYY-MM-DD HH:mm:ss` in Beijing time; read as the host's own zone it would shift
* by however far the machine running the Source is from UTC+8, so that form is read as UTC+8.
*/
function loneTime(value) {
	const text = value?.trim();
	if (!text) return (/* @__PURE__ */ new Date()).toISOString();
	const printed = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(text);
	return isoTime(printed ? `${printed[1]}T${printed[2]}+08:00` : text);
}
/** A release record that reached success or failure, on the Thread of that release. */
function releaseTrigger(source, release, relType) {
	const at = loneTime(release.updated_at ?? release.created_at);
	const zone = release.hll_zone?.trim() ?? "", group = release.hll_group?.trim() ?? "";
	const lines = [
		`Lone 发布${release.status === "1" ? "成功" : "失败"}：${release.service ?? ""}（${relType === "1" ? "ECS" : "K8S"}）`,
		`发布记录：${release.id}${release.release_version ? ` · 版本 ${release.release_version}` : ""}${release.task_name ? ` · 任务 ${release.task_name}` : ""}`,
		zone ? `泳道：${zone}（多泳道发布）` : "泳道：无（常规发布）",
		group ? `分组：${group}` : "",
		release.build_id ? `构建：${release.build_id}${release.build_version ? ` · ${release.build_version}` : ""}` : "",
		release.build_branch ? `分支：${release.build_branch}` : "",
		release.user_name ? `操作人：${release.user_name}` : "",
		`时间：${at}`,
		release.extra ? `平台备注：${release.extra}` : ""
	].filter(Boolean);
	return {
		id: key("lone-release", source, release.id, release.status),
		source,
		threads: [{
			source,
			id: `release:${release.id}`
		}],
		actor: {
			source,
			id: ""
		},
		human: false,
		at,
		text: lines.join("\n"),
		meta: {
			row: "release",
			releaseId: release.id,
			appid: release.service ?? "",
			relType,
			status: release.status,
			zone,
			group,
			buildId: release.build_id ?? "",
			branch: release.build_branch ?? "",
			version: release.release_version ?? "",
			operator: release.user_name ?? ""
		}
	};
}
/** The keys of one Apollo namespace whose value changed between two reads. */
function apolloChanges(before, after) {
	return [.../* @__PURE__ */ new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((name) => before[name] === after[name] ? [] : [{
		key: name,
		...name in before ? { before: before[name] } : {},
		...name in after ? { after: after[name] } : {}
	}]);
}
/** The changed keys of one Apollo namespace, on the Thread of that namespace. */
function apolloTrigger(source, target, changes, at = (/* @__PURE__ */ new Date()).toISOString()) {
	const lines = [`Apollo 配置变更：${target.appid} / ${target.namespace}（分组 ${target.cluster}）`, ...changes.map((change) => change.before === void 0 ? `新增 ${change.key} = ${change.after}` : change.after === void 0 ? `删除 ${change.key}（原值 ${change.before}）` : `修改 ${change.key}：${change.before} → ${change.after}`)];
	return {
		id: key("lone-apollo", source, target.appid, target.namespace, target.cluster, JSON.stringify(changes)),
		source,
		threads: [{
			source,
			id: `apollo:${target.appid}:${target.namespace}:${target.cluster}`
		}],
		actor: {
			source,
			id: ""
		},
		human: false,
		at,
		text: lines.join("\n"),
		meta: {
			row: "apollo",
			appid: target.appid,
			namespace: target.namespace,
			cluster: target.cluster,
			keys: changes.map((change) => change.key)
		}
	};
}
/** A build artifact that appeared since the last read, on the Thread of that artifact. */
function buildTrigger(source, appid, artifact) {
	const at = loneTime(artifact.artifact_created_at);
	const lines = [
		`Lone 构建成功：${appid}`,
		`产物：${artifact.artifact_id}${artifact.short_name ? ` · ${artifact.short_name}` : ""}`,
		artifact.name ? `镜像：${artifact.name}` : "",
		artifact.build_branch ? `分支：${artifact.build_branch}` : "",
		artifact.build_version ? `构建版本：${artifact.build_version.trim()}` : "",
		artifact.pipeline_name ? `流水线：${artifact.pipeline_name}${artifact.pipeline_run_id ? ` #${artifact.pipeline_run_id}` : ""}` : "",
		artifact.build_created_by ? `构建人：${artifact.build_created_by}` : "",
		artifact.size ? `大小：${artifact.size}` : "",
		`时间：${at}`
	].filter(Boolean);
	return {
		id: key("lone-build", source, String(artifact.artifact_id)),
		source,
		threads: [{
			source,
			id: `build:${artifact.artifact_id}`
		}],
		actor: {
			source,
			id: ""
		},
		human: false,
		at,
		text: lines.join("\n"),
		meta: {
			row: "build",
			artifactId: artifact.artifact_id,
			appid,
			branch: artifact.build_branch ?? "",
			image: artifact.name ?? "",
			pipeline: artifact.pipeline_name ?? "",
			operator: artifact.build_created_by ?? ""
		}
	};
}
//#endregion
//#region src/sources/platform/lone/poll.ts
/** How many records one read asks for; the newest ones are the ones that can have changed since the last round. */
const LIMIT = 20;
/**
* Reads every switched-on item once. Each target fails on its own, so a service the account cannot read does not keep the
* others from being read, and a read that has no record yet only writes the baseline: what happened before the Source was
* switched on is not received.
*/
async function pollLone(ctx, instance, config, signal) {
	const commands = ctx.commands.withSignal(signal);
	const round = newRound();
	const stopped = () => !!signal?.aborted || !ctx.config(instance);
	const read = async (name, work) => {
		if (stopped()) return;
		try {
			await work();
		} catch (error) {
			if (!stopped()) round.failures.push(`${name}: ${String(error)}`);
		}
	};
	if (config.watchRelease) for (const target of config.services) await read(`release ${target.appid}`, () => pollReleases(ctx, commands, instance, config, target, round));
	if (config.watchBuild) for (const appid of new Set(config.services.map((row) => row.appid))) await read(`build ${appid}`, () => pollBuilds(ctx, commands, instance, config, appid, round));
	if (config.watchApollo) for (const target of config.apollo) await read(`apollo ${target.appid}/${target.namespace}`, () => pollApollo(ctx, commands, instance, config, target, round));
	return round;
}
/** Emits a Trigger for each release record that reached success or failure since the last read. */
async function pollReleases(ctx, commands, instance, config, target, round) {
	const key = KV.lone.release(instance, `${target.appid}/${target.relType}`);
	const known = ctx.state.get(key)?.statuses;
	const releases = await listReleases(commands, config.cli, config.env, target, LIMIT, round.tally);
	const statuses = {};
	for (const release of [...releases].reverse()) {
		statuses[release.id] = release.status;
		if (!known || !SETTLED.has(release.status) || known[release.id] === release.status) continue;
		await ctx.receive(releaseTrigger(instance, release, target.relType));
		round.received += 1;
		ctx.threads.describe(`${instance}:release:${release.id}`, { label: `${release.service ?? target.appid} 发布 ${release.id}` });
	}
	ctx.state.set(key, { statuses });
}
/** Emits a Trigger for each build artifact that was not in the last read. */
async function pollBuilds(ctx, commands, instance, config, appid, round) {
	const key = KV.lone.build(instance, appid);
	const known = ctx.state.get(key)?.ids;
	const artifacts = await listArtifacts(commands, config.cli, config.env, appid, LIMIT, round.tally);
	if (known) for (const artifact of [...artifacts].reverse()) {
		const id = String(artifact.artifact_id);
		if (known.includes(id)) continue;
		await ctx.receive(buildTrigger(instance, appid, artifact));
		round.received += 1;
		ctx.threads.describe(`${instance}:build:${id}`, { label: `${appid} 构建 ${artifact.short_name ?? id}` });
	}
	ctx.state.set(key, { ids: artifacts.map((artifact) => String(artifact.artifact_id)) });
}
/** Emits one Trigger for the keys of one Apollo namespace whose value changed since the last read. */
async function pollApollo(ctx, commands, instance, config, target, round) {
	const key = KV.lone.apollo(instance, `${target.appid}/${target.namespace}/${target.cluster}`);
	const known = ctx.state.get(key)?.values;
	const values = await readNamespace(commands, config.cli, config.env, target, round.tally);
	if (known) {
		const changes = apolloChanges(known, values);
		if (changes.length) {
			await ctx.receive(apolloTrigger(instance, target, changes));
			round.received += 1;
			ctx.threads.describe(`${instance}:apollo:${target.appid}:${target.namespace}:${target.cluster}`, { label: `${target.appid} ${target.namespace}` });
		}
	}
	ctx.state.set(key, { values });
}
//#endregion
//#region src/sources/lone-watch.ts
const kind = loneKind;
const name = "dsh-hll-superagent-lone";
const inject = ["hllSuperagent"];
const watched = {
	kind: loneKind,
	ready: loneReady,
	poll: pollLone
};
function apply(ctx) {
	ctx.effect(() => ctx.hllSuperagent.sources.register(loneKind), "lone: source kind");
	ctx.effect(() => supervise(ctx, watched), "lone: platform polling");
}
//#endregion
export { apply, inject, kind, name };
