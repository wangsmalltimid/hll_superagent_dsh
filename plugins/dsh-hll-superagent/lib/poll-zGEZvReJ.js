import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import s from "@deepseek-ai/schemastery";
import { homedir, tmpdir } from "node:os";
//#region src/core/model.ts
/** Stable key of a thread across the whole domain. */
const threadKey = (ref) => `${ref.source}:${ref.id}`;
/**
* Normalizes valid timestamps to `Date#toISOString` form so stored timestamps compare lexicographically in memory and SQL;
* values that do not parse as a timestamp are returned unchanged.
*/
function isoTime(value) {
	const time = Date.parse(value);
	return Number.isFinite(time) ? new Date(time).toISOString() : value;
}
/**
* The tickets whose worker decides a person's follow-up: those it reached on their own Threads that can still decide it
* and did not hand it back. A ticket can while it is live, also once a person dropped its Subscription to the Thread, and
* while it is ended, not by a person, with the Trigger waiting to resume it. None once a person sent it to Eval, or while
* an Eval holds it, which an earlier version may have queued. While a ticket owns it, the message goes to no Eval, and the
* main Session may only stop the work on it.
*/
function followupOwners(trigger, records) {
	if (!trigger.human) return [];
	const disposition = records.triggers.disposition(trigger.id);
	if (!disposition || disposition.requeued) return [];
	const returned = new Set(disposition.handbacks?.map((item) => item.ticketId));
	const reached = disposition.fanout.filter((id) => !returned.has(id) && !disposition.context?.includes(id));
	if (!reached.length || records.threads.get(threadKey(trigger.threads[0]))?.evaluating?.triggerIds.includes(trigger.id)) return [];
	return reached.filter((id) => {
		const ticket = records.tickets.get(id);
		return !!ticket && (liveTicket(ticket) || ticket.ended?.by !== "human" && ticket.inputs.some((input) => input.kind === "trigger" && input.triggerId === trigger.id && ticket.undelivered.includes(input.id)));
	});
}
/**
* Whether a Decision settled what a person's message asks for: a stop on it, taken or refused, decides only that ticket's
* work, routing it to a ticket leaves it to that ticket's worker, and an unavailable one decided nothing.
*/
const settled = (decision) => !["stop", "unavailable"].includes(decision.kind) && !decision.reason.some((reason) => [
	"stopNotExplicit",
	"stopUnknown",
	"routed"
].includes(reason.code));
/** Whether a ticket is open: it has not ended. */
const liveTicket = (ticket) => !ticket.ended;
/** How a ticket ended. */
const ticketOutcome = (ticket) => ticket.ended?.outcome;
const runningAssignment = (ticket) => ticket.assignments.find((assignment) => assignment.state === "running");
/**
* Whether a Trigger reached a ticket: it started the ticket, came to it as an Input, or is on a Thread the ticket subscribes
* to; with `context` false, not a Thread the ticket follows only for context, where its worker may read but not write.
*/
function reached(ticket, trigger, thread, context = true) {
	if (ticket.origin.triggerId === trigger.id) return true;
	const input = ticket.inputs.some((item) => item.kind === "trigger" && item.triggerId === trigger.id);
	return trigger.threads.some((ref) => {
		const current = thread(threadKey(ref));
		return current?.subscriptions.includes(ticket.id) === true && (context || !current.context?.includes(ticket.id));
	}) || input && (context || !trigger.threads.every((ref) => thread(threadKey(ref))?.context?.includes(ticket.id)));
}
const latestAssignment = (ticket) => ticket.assignments.at(-1);
/** The latest report any of a ticket's Assignments made, which is what the ticket last said. */
const latestReport = (ticket) => ticket.assignments.findLast((assignment) => assignment.report)?.report;
/**
* Until when a ticket's worker had a turn to read what reached it: its latest report, but a progress report when `progress`
* is false, or the end of its latest turn, whichever is later.
*/
function readUntil(ticket, progress = true) {
	return [(ticket.assignments.findLast((assignment) => assignment.report && (progress || assignment.report.state !== "progress"))?.report)?.at ?? "", ...ticket.assignments.map((assignment) => assignment.idleAt ?? "")].reduce((a, b) => a > b ? a : b);
}
/**
* Whether a ticket waits for a person: its latest Assignment reported blocked or failed, and no person's message reached it
* since. A later report that is neither, a person's message, or a retry, which starts a new Assignment, lifts it.
*/
function waitsForPerson(ticket) {
	const report = latestAssignment(ticket)?.report;
	if (report?.state !== "blocked" && report?.state !== "failed") return false;
	return !ticket.inputs.some((input) => input.kind === "trigger" && input.human && !input.context && input.at > report.at);
}
//#endregion
//#region src/core/ids.ts
/** Stable content-derived identifiers; equal inputs always produce the same id. */
function key(...values) {
	return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
}
//#endregion
//#region src/limits.ts
/** Validation bounds shared between host schemas and management panel forms. */
const LIMITS = {
	ruleName: 100,
	ruleInstruction: 2e3,
	evalTimeoutSeconds: {
		min: 30,
		max: 600
	},
	maxWorkers: {
		min: 1,
		max: 16
	},
	prepareCommand: 4e3,
	promptMaxChars: {
		min: 1e3,
		max: 1e6
	},
	admissionContextMaxPages: {
		min: 1,
		max: 100
	},
	admissionContextTimeoutMs: {
		min: 1,
		max: 9e4
	}
};
//#endregion
//#region src/infra/text.ts
/** Word counting and string formatting utilities for IM message limits and templates. */
const words = new Intl.Segmenter("zh", { granularity: "word" });
/** Counts word-like segments across Chinese, English, and mixed text, ignoring punctuation. */
function wordCount(text) {
	let count = 0;
	for (const segment of words.segment(text)) if (segment.isWordLike) count++;
	return count;
}
/** Validates that an outgoing IM Markdown message does not exceed `IM_WORDS` (link labels and URLs both count toward the limit). */
function checkedImText(text) {
	const count = wordCount(text);
	if (count > 100) throw new Error(`IM message has ${count} words; maximum is 100. Rewrite as a short high-level update. Do not split it into multiple messages.`);
	return text;
}
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
/** Case-insensitive comparison for GitHub logins and repository names. */
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
//#endregion
//#region src/setup.ts
/** Structured startup and configuration errors with the settings location where the operator can fix them. */
const SETUP_PROBLEMS = {
	foreignFile: ["deployment", "{file} was not written by dsh-hll-superagent; move it, or choose another state directory."],
	gitTooOld: ["deployment", "git does not read the github.com credential configuration dsh-hll-superagent writes; dsh-hll-superagent needs git 2.32 or later."],
	gitConfigUnread: ["deployment", "git does not read the credential configuration dsh-hll-superagent writes; dsh-hll-superagent needs git 2.32 or later."],
	environmentFailed: ["deployment", "Preparing the agent environment failed."],
	codeHostsBoth: ["deployment", "Set the GitHub or the GitLab Source, not both: one installation works on one repository."],
	lastSource: ["deployment", "Saving this would leave no Source set; an installation needs at least one."],
	repositoryUnset: ["github", "The GitHub Source names no repository."],
	agentCliUnset: ["github", "The agent GitHub CLI is not set."],
	agentCliMissing: ["github", "The agent GitHub CLI was not found."],
	agentCliSignedOut: ["github", "The agent GitHub CLI cannot read its account."],
	agentCliNoAccount: ["github", "The agent GitHub CLI did not report a GitHub account."],
	repositoryUnreadable: ["github", "@{account} cannot read {repository}."],
	repositoryUnreported: ["github", "The agent GitHub CLI did not return {repository}."],
	repositoryReadOnly: ["github", "@{account} cannot push to {repository}."],
	gitlabProjectUnset: ["gitlab", "The GitLab Source names no project."],
	gitlabCliUnset: ["gitlab", "The agent GitLab CLI is not set."],
	gitlabCliMissing: ["gitlab", "The agent GitLab CLI was not found."],
	gitlabSignedOut: ["gitlab", "The agent GitLab CLI cannot read its account."],
	gitlabProjectUnreadable: ["gitlab", "@{account} cannot read {project}."],
	gitlabReadOnly: ["gitlab", "@{account} cannot push to {project}."],
	feishuCliFailed: ["feishu", "The bot lark-cli does not work."],
	feishuNoApp: ["feishu", "auth status of the bot lark-cli did not report the app."],
	feishuBotNotReady: ["feishu", "The bot identity of app {app} is {status}; configure the app secret with lark-cli."],
	feishuUserIdentity: ["feishu", "The bot lark-cli allows user identities (strict mode {mode}); give the bot its own lark-cli configuration in strict mode bot, as docs/006-deployment.md describes."],
	feishuNoBot: ["feishu", "The Feishu bot API did not return the bot's open_id."]
};
/**
* Thrown by deployment and account verification checks when a required CLI, account, or repository check fails.
* `Setup` records it for the management overview, and the HTTP layer returns `problem` so the panel can localize it.
*/
var SetupError = class extends Error {
	code;
	values;
	place;
	constructor(code, values = {}) {
		const [place, text] = SETUP_PROBLEMS[code];
		const sentence = fill(text, values);
		super(values.output ? `${sentence}\n${values.output}` : sentence);
		this.code = code;
		this.values = values;
		this.place = place;
	}
	get problem() {
		return {
			place: this.place,
			code: this.code,
			values: this.values,
			detail: this.message
		};
	}
};
//#endregion
//#region src/deployment.ts
/** Plugin configuration and startup verification for repository access and agent CLI identities. */
const reason = (error) => error instanceof Error ? error.message : String(error);
const absolute = (description) => s.string().pattern(/^\//).description(`${description} Absolute path.`);
/** Plugin configuration of the dsh-hll-superagent entry. Volatile fields apply without a restart because dsh-hll-superagent reads them on each use; changing `stateDir` remounts the plugin. */
const Config = s.object({
	stateDir: absolute("Directory for the database, locks, worker shims, the agent's git configuration and, by default, the ticket directories.").required(),
	promptMaxChars: s.number().min(LIMITS.promptMaxChars.min).max(LIMITS.promptMaxChars.max).step(1).default(1e5).description("Largest saved prompt configuration, in characters.").volatile(),
	admissionContextMaxPages: s.number().min(LIMITS.admissionContextMaxPages.min).max(LIMITS.admissionContextMaxPages.max).step(1).default(10).description("Pages of thread context one assessment may read.").volatile(),
	admissionContextTimeoutMs: s.number().min(LIMITS.admissionContextTimeoutMs.min).max(LIMITS.admissionContextTimeoutMs.max).step(1).default(15e3).description("Time limit of one context read during an assessment, in milliseconds.").volatile()
});
const MOVED = {
	repository: "on the GitHub Source",
	branchPrefix: "in the prepare command of the Execution settings",
	github: "on the GitHub Source",
	feishu: "on the Feishu Source",
	author: "prompt text",
	repositoryPath: "in the prepare command of the Execution settings",
	worktreeRoot: "the ticket directory of the Execution settings",
	blockedCommands: "in the Execution settings"
};
/** Read machine settings and reject unknown configuration keys (naming where deprecated keys moved). */
function machineOf(config) {
	const unknown = Object.keys(config).filter((key) => !(key in (Config.dict ?? {})));
	if (unknown.length) throw new Error(`dsh-hll-superagent configuration has keys it does not use: ${unknown.map((key) => MOVED[key] ? `${key} (now ${MOVED[key]})` : key).join(", ")}; docs/006-deployment.md lists the keys`);
	const { stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs } = config;
	return {
		stateDir,
		promptMaxChars,
		admissionContextMaxPages,
		admissionContextTimeoutMs
	};
}
const GithubAccountsSchema = z.object({
	repository: z.string().trim().regex(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?$/, "owner/name").default(""),
	cli: z.string().trim().default("")
});
const GitlabAccountsSchema = z.object({
	project: z.string().trim().default(""),
	cli: z.string().trim().default("")
});
const FeishuBotSchema = z.object({ cli: z.string().trim().default("") });
/** Source configuration keys that affect deployment setup and trigger a restart when changed. */
const SETUP_FIELDS = {
	github: Object.keys(GithubAccountsSchema.shape),
	gitlab: Object.keys(GitlabAccountsSchema.shape),
	feishu: Object.keys(FeishuBotSchema.shape)
};
/** The agent's GitHub account, for code that acts only on a GitHub deployment. @throws when the deployment has none. */
function githubOf(deployment) {
	if (!deployment.github) throw new Error("This installation has no GitHub account; set the repository and the agent CLI on the GitHub Source");
	return deployment.github;
}
/** The agent's GitLab account, for code that acts only on a GitLab deployment. @throws when the deployment has none. */
function gitlabOf(deployment) {
	if (!deployment.gitlab) throw new Error("This installation has no GitLab account; set the project and the agent CLI on the GitLab Source");
	return deployment.gitlab;
}
/** Which Sources hold a value in one of their `SETUP_FIELDS`, enabled or not, as setup reads them; a kind without an entry there sets nothing. */
function sourcesSet(settings) {
	const set = (id) => (SETUP_FIELDS[id] ?? []).some((key) => {
		const value = settings.sources[id]?.config[key];
		return typeof value === "string" && value.trim() !== "";
	});
	return {
		github: set("github"),
		gitlab: set("gitlab"),
		feishu: set("feishu")
	};
}
/** Resolve a command name or absolute path to an executable file, ignoring the worker shim directory. */
function executable(name, path, exclude) {
	if (name.includes("/") && !isAbsolute(name)) throw new Error(`${name} must be a command name or an absolute path`);
	const candidates = isAbsolute(name) ? [name] : path.split(delimiter).filter((dir) => isAbsolute(dir) && !(exclude && sameDirectory(dir, exclude))).map((dir) => join(dir, name));
	for (const candidate of candidates) try {
		if (statSync(candidate).isFile()) {
			accessSync(candidate, constants.X_OK);
			return candidate;
		}
	} catch {}
	throw new Error(`${name} is not an executable file${isAbsolute(name) ? "" : " on PATH"}`);
}
/** Run startup checks through DSH's worker subprocess service with worker shims removed from PATH so a `gh` or `glab` wrapper script reaches the real binary. */
function workerProbe(subprocess, stateDir, cwd, signal) {
	const path = withoutDirectory(process.env.PATH ?? "", workerBin(stateDir));
	return (argv) => runAsWorker(subprocess, [
		"env",
		`PATH=${path}`,
		...argv
	], cwd, AbortSignal.any([signal, AbortSignal.timeout(6e4)]));
}
const GithubUser = z.object({
	login: z.string().regex(/^[A-Za-z0-9-]+$/),
	id: z.number().int().positive()
});
const RepositoryAccess = z.object({
	name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
	push: z.boolean().nullable()
});
function parsed(schema, text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return;
	}
	const result = schema.safeParse(value);
	return result.success ? result.data : void 0;
}
/** Verify the agent's GitHub CLI identity and push access to the configured repository. */
async function resolveDeployment(machine, github, probe, path = process.env.PATH ?? "") {
	const { stateDir } = machine;
	const accounts = GithubAccountsSchema.parse(github ?? {});
	const remote = accounts.repository;
	if (!remote) throw new SetupError("repositoryUnset");
	if (!accounts.cli) throw new SetupError("agentCliUnset");
	let cli;
	try {
		cli = executable(accounts.cli, path, workerBin(stateDir));
	} catch (error) {
		throw new SetupError("agentCliMissing", { output: reason(error) });
	}
	const text = await probe([
		cli,
		"api",
		"user"
	]).catch((error) => {
		throw new SetupError("agentCliSignedOut", { output: reason(error) });
	});
	const agent = parsed(GithubUser, text);
	if (!agent) throw new SetupError("agentCliNoAccount");
	const access = parsed(RepositoryAccess, await probe([
		cli,
		"api",
		`repos/${remote}`,
		"--jq",
		"{name: .full_name, push: .permissions.push}"
	]).catch((error) => {
		throw new SetupError("repositoryUnreadable", {
			account: agent.login,
			repository: remote,
			output: reason(error)
		});
	}));
	if (!access) throw new SetupError("repositoryUnreported", { repository: remote });
	const repository = access.name;
	if (access.push !== true) throw new SetupError("repositoryReadOnly", {
		account: agent.login,
		repository
	});
	return {
		...machine,
		repository,
		github: {
			cli,
			login: agent.login,
			noreply: `${agent.id}+${agent.login}@users.noreply.github.com`
		}
	};
}
const GitlabUser = z.object({
	username: z.string().regex(/^[A-Za-z0-9_.-]+$/),
	email: z.string().nullish(),
	commit_email: z.string().nullish()
});
const GitlabAccess = z.object({ access_level: z.number() }).nullish();
const GitlabProject = z.object({
	id: z.number().int().positive(),
	path_with_namespace: z.string().regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/),
	web_url: z.string(),
	ssh_url_to_repo: z.string().nullish(),
	default_branch: z.string().nullish(),
	permissions: z.object({
		project_access: GitlabAccess,
		group_access: GitlabAccess
	}).optional()
});
/** The lowest GitLab access level that pushes branches: Developer. */
const GITLAB_PUSH_LEVEL = 30;
/**
* The part of a project's SSH address before the project, such as `git@host:` or `ssh://git@host:2222/`; undefined unless the address
* ends in the project, holds no whitespace, quote or control character, and is an `ssh://` address or a `user@host:` one.
*/
function sshRootOf(address, project) {
	const suffix = [`${project}.git`, project].find((end) => address?.endsWith(end));
	if (!address || !suffix) return void 0;
	const root = address.slice(0, -suffix.length);
	if (/[\s"'\\\x00-\x1f\x7f]/.test(root)) return void 0;
	return /^ssh:\/\/[^/]+\/$/.test(root) || /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:$/.test(root) ? root : void 0;
}
/** The origin of an http or https address, or undefined for anything else. */
function originOf(address) {
	try {
		const url = new URL(address);
		return url.protocol === "http:" || url.protocol === "https:" ? url.origin : void 0;
	} catch {
		return;
	}
}
/**
* Verify the agent's GitLab CLI identity and push access to the configured project. The project's `web_url` gives the instance's origin,
* so git credentials need not be configured by hand. Only `glab api` is used: the higher-level commands panic on old instances.
*/
async function resolveGitlab(machine, gitlab, probe, path = process.env.PATH ?? "") {
	const { stateDir } = machine;
	const accounts = GitlabAccountsSchema.parse(gitlab ?? {});
	const configured = accounts.project;
	if (!configured) throw new SetupError("gitlabProjectUnset");
	if (!accounts.cli) throw new SetupError("gitlabCliUnset");
	let cli;
	try {
		cli = executable(accounts.cli, path, workerBin(stateDir));
	} catch (error) {
		throw new SetupError("gitlabCliMissing", { output: reason(error) });
	}
	const user = parsed(GitlabUser, await probe([
		cli,
		"api",
		"user"
	]).catch((error) => {
		throw new SetupError("gitlabSignedOut", { output: reason(error) });
	}));
	const email = user?.commit_email || user?.email;
	if (!user || !email) throw new SetupError("gitlabSignedOut");
	const { username: login } = user;
	const unreadable = (output) => new SetupError("gitlabProjectUnreadable", {
		account: login,
		project: configured,
		...output ? { output } : {}
	});
	const project = parsed(GitlabProject, await probe([
		cli,
		"api",
		`projects/${encodeURIComponent(configured)}`
	]).catch((error) => {
		throw unreadable(reason(error));
	}));
	const origin = project && originOf(project.web_url);
	if (!project || !origin) throw unreadable();
	const access = Math.max(project.permissions?.project_access?.access_level ?? 0, project.permissions?.group_access?.access_level ?? 0);
	const projectPath = project.path_with_namespace;
	if (access < GITLAB_PUSH_LEVEL) throw new SetupError("gitlabReadOnly", {
		account: login,
		project: projectPath
	});
	const sshRoot = sshRootOf(project.ssh_url_to_repo, projectPath);
	return {
		cli,
		login,
		email,
		project: projectPath,
		projectId: project.id,
		webUrl: project.web_url,
		origin,
		defaultBranch: project.default_branch ?? "",
		...sshRoot ? { sshRoot } : {}
	};
}
const AuthStatus = z.object({
	appId: z.string().regex(/^cli_[A-Za-z0-9]+$/),
	brand: z.enum(["feishu", "lark"]).default("feishu"),
	identities: z.object({ bot: z.object({ status: z.string() }) })
});
const BotInfo = z.object({ bot: z.object({
	open_id: z.string().regex(/^ou_[A-Za-z0-9]+$/),
	app_name: z.string().default("")
}) });
/**
* Verify that the configured Feishu CLI is authenticated as a bot and restricted to strict mode `bot`.
* Workers invoke this CLI as `lark-cli`, so a CLI that also permits a user identity would let workers act as that user.
*/
async function resolveFeishuBot(machine, feishu, probe, path = process.env.PATH ?? "") {
	const { cli: name } = FeishuBotSchema.parse(feishu ?? {});
	if (!name) return void 0;
	const fail = (error) => {
		throw error instanceof SetupError ? error : new SetupError("feishuCliFailed", { output: reason(error) });
	};
	let cli = "";
	try {
		cli = executable(name, path, workerBin(machine.stateDir));
	} catch (error) {
		fail(error);
	}
	const run = (...args) => probe([
		"env",
		"LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1",
		"LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1",
		cli,
		...args
	]).catch(fail);
	const text = await run("auth", "status");
	const status = parsed(AuthStatus, text.slice(text.indexOf("{")));
	if (!status) return fail(new SetupError("feishuNoApp"));
	if (status.identities.bot.status !== "ready") fail(new SetupError("feishuBotNotReady", {
		app: status.appId,
		status: status.identities.bot.status
	}));
	const mode = /strict-mode:\s*(\w+)/.exec(await run("config", "strict-mode"))?.[1];
	if (mode !== "bot") fail(new SetupError("feishuUserIdentity", { mode: mode ?? "unknown" }));
	const info = parsed(BotInfo, (await run("api", "GET", "/open-apis/bot/v3/info", "--as", "bot", "--format", "ndjson")).split("\n")[0] ?? "");
	if (!info) return fail(new SetupError("feishuNoBot"));
	return {
		cli,
		appId: status.appId,
		brand: status.brand,
		botId: info.bot.open_id,
		name: info.bot.app_name
	};
}
//#endregion
//#region src/infra/commands.ts
/** Subprocess wrapper for running gh, glab, lark-cli, and git commands under the deployment's configured accounts. */
const exec = promisify(execFile);
const TIMEOUT_MS = 9e4;
/** GitLab's largest page. */
const PAGE_SIZE = 100;
/** An API path that leaves the place it is joined to: absolute, a URL, or with a `..` segment. */
const OUTSIDE = /^\/|^[a-z]+:|(^|\/)\.\.?(\/|\?|$)/i;
/**
* Error thrown by Commands when a CLI invocation fails, capturing stderr diagnostics, API error codes, and exit status without echoing command arguments.
* Source channels and pollers inspect its code to distinguish deleted conversations from retryable failures.
*/
var CliError = class extends Error {
	code;
	exitCode;
	constructor(message, code, exitCode) {
		super(message);
		this.code = code;
		this.exitCode = exitCode;
	}
};
/** Extracts a sanitized error from a failed subprocess without echoing argv, which may contain message text. */
function commandError(error, program = "command") {
	if (error instanceof Error && error.name === "AbortError") return error;
	const exitCode = error && typeof error === "object" && "code" in error && typeof error.code === "number" ? error.code : void 0;
	if (error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string") {
		const stderr = error.stderr.trim();
		let parsed;
		try {
			parsed = JSON.parse(stderr.slice(stderr.indexOf("{")));
		} catch {}
		const code = parsed?.error?.code;
		if (parsed?.error?.message) return new CliError(`${parsed.error.message}${code ? ` (${code})` : ""}`, code, exitCode);
		if (stderr) return new CliError(stderr.slice(0, 2e3), Number(/\bHTTP (\d{3})\b/.exec(stderr)?.[1]) || void 0, exitCode);
	}
	return new CliError(`${basename(program)} ${ended(error)}`, void 0, exitCode);
}
function ended(error) {
	const { killed, signal, code } = error ?? {};
	if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "printed more output than it may";
	if (killed && signal === "SIGTERM") return `timed out after ${TIMEOUT_MS / 1e3} s`;
	if (signal) return `was stopped by ${signal}`;
	if (typeof code === "number") return `exited with code ${code}`;
	return typeof code === "string" ? `could not run: ${code}` : "failed";
}
/** Parses array elements against a schema, skipping invalid items and incrementing `tally.skipped`. */
function validItems(item, list, tally) {
	const items = list.flatMap((value) => {
		const parsed = item.safeParse(value);
		return parsed.success ? [parsed.data] : [];
	});
	if (tally) tally.skipped += list.length - items.length;
	return items;
}
/** Rewrites Feishu error 232011 (bot not in chat) with remediation instructions. */
function membership(error) {
	if (!(error instanceof CliError) || error.code !== 232011) return error;
	return new CliError("The Feishu bot is not a member of the chat. Add the bot in the chat settings, then retry.", error.code, error.exitCode);
}
/**
* Executes gh, glab, lark-cli, and git subprocesses with deployment account credentials, timeouts, and abort signals.
* Restricts GitHub API calls to the configured repository and GitLab API calls to the configured project, and translates CLI failures into CliError instances for Sources, MasterAssessor, Outbox, and Settings.
*/
var Commands = class Commands {
	resolved;
	environment;
	signal;
	authFailure;
	/**
	* @param resolved - returns the resolved deployment setup, or throws while setup is still pending.
	* @param environment - variables overriding `process.env` for every command (such as isolated git settings).
	*/
	constructor(resolved, environment, signal, authFailure) {
		this.resolved = resolved;
		this.environment = environment;
		this.signal = signal;
		this.authFailure = authFailure;
	}
	get deployment() {
		return this.resolved();
	}
	/** The GitHub repository that `api` and `pages` are restricted to. @throws when the deployment has no GitHub account. */
	get repository() {
		githubOf(this.deployment);
		return this.deployment.repository;
	}
	withSignal(signal) {
		return signal ? new Commands(this.resolved, this.environment, AbortSignal.any([this.signal, signal]), this.authFailure) : this;
	}
	/**
	* Runs `program` and returns its output; `stdin` is the text it reads on standard input, which stays open and unused without it.
	* `env` adds variables for this command alone, such as a value that must not show in the process list as an argument would.
	*/
	async run(program, args, cwd, stdin, env = {}) {
		try {
			const pending = exec(program, args, {
				cwd,
				signal: this.signal,
				timeout: TIMEOUT_MS,
				maxBuffer: 16777216,
				env: {
					...process.env,
					...this.environment,
					GH_PROMPT_DISABLED: "1",
					LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
					LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
					...env
				}
			});
			if (stdin !== void 0) {
				pending.child.stdin?.on("error", () => {});
				pending.child.stdin?.end(stdin);
			}
			const { stdout } = await pending;
			return stdout;
		} catch (error) {
			const failure = commandError(error, program);
			this.authFailure?.(program, failure);
			throw failure;
		}
	}
	/** Runs the agent's GitHub CLI and parses its JSON output; callers should prefer `api`, which is restricted to the configured repository and validates output. */
	async gh(args) {
		return JSON.parse(await this.run(githubOf(this.deployment).cli, args));
	}
	async api(schema, ...rest) {
		if (typeof schema === "string") return this.run(githubOf(this.deployment).cli, [
			"api",
			this.path(schema),
			...rest
		]);
		const [path = "", ...flags] = rest;
		return schema.parse(await this.gh([
			"api",
			this.path(path),
			...flags
		]));
	}
	/** Fetches all pages of a GitHub API list within the configured repository, skipping items that fail schema validation. */
	async pages(item, path, tally) {
		return validItems(item, z.array(z.array(z.unknown())).parse(await this.gh([
			"api",
			this.path(path),
			"--paginate",
			"--slurp"
		])).flat(), tally);
	}
	path(path) {
		if (OUTSIDE.test(path)) throw new Error("GitHub calls are restricted to the configured repository");
		return path ? `repos/${this.repository}/${path}` : `repos/${this.repository}`;
	}
	/**
	* Calls the GitLab API on a path within the configured project (`projects/<id>/<path>`) through the agent's `glab api`, validating the JSON output.
	* Only `glab api` is used: the higher-level glab commands panic on old instances.
	* @throws CliError with GitLab's HTTP status as `code` on failure, or an Error when the deployment has no GitLab account.
	*/
	async gitlab(schema, path, ...flags) {
		const { cli, projectId } = gitlabOf(this.deployment);
		return schema.parse(JSON.parse(await this.run(cli, [
			"api",
			this.gitlabPath(path, `projects/${projectId}`),
			...flags
		])));
	}
	/**
	* Fetches all pages of a GitLab API list within the configured project, 100 items at a time until one comes back short, skipping items
	* that fail schema validation. `path` carries no `per_page` or `page` of its own.
	*/
	async gitlabPages(item, path, tally) {
		const list = [];
		for (let page = 1;; page++) {
			const items = await this.gitlab(z.array(z.unknown()), `${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE_SIZE}&page=${page}`);
			list.push(...items);
			if (items.length < PAGE_SIZE) return validItems(item, list, tally);
		}
	}
	/** Calls the GitLab API on a path within the configured project and returns the raw output, such as a file's content. */
	async gitlabRaw(path, ...flags) {
		const { cli, projectId } = gitlabOf(this.deployment);
		return this.run(cli, [
			"api",
			this.gitlabPath(path, `projects/${projectId}`),
			...flags
		]);
	}
	/** Calls the GitLab API on a path of the agent's account rather than of the project, such as `todos`, validating the JSON output. */
	async gitlabAccount(schema, path, ...flags) {
		return schema.parse(JSON.parse(await this.run(gitlabOf(this.deployment).cli, [
			"api",
			this.gitlabPath(path),
			...flags
		])));
	}
	/** `path` under `base` when there is one, once it is known to stay there. */
	gitlabPath(path, base) {
		if (OUTSIDE.test(path)) throw new Error("GitLab calls are restricted to the configured project");
		return base === void 0 ? path : path ? `${base}/${path}` : base;
	}
	/**
	* Runs the Feishu bot's `lark-cli` and returns the JSON `data` payload.
	* @throws CliError with Feishu's error code on failure (rewriting 232011 when the bot is not in the chat).
	*/
	async lark(args, cwd) {
		const bot = this.deployment.feishu;
		if (!bot) throw new Error("The Feishu Source has no working bot CLI");
		const output = await this.run(bot.cli, [
			...args,
			"--as",
			"bot",
			"--format",
			"json"
		], cwd).catch((error) => {
			throw membership(error);
		});
		const result = JSON.parse(output);
		const code = result.error?.code;
		if (!result.ok) throw membership(new CliError(`${result.error?.message ?? "Feishu command failed"}${code ? ` (${code})` : ""}`, code));
		return result.data;
	}
	/** Runs `git` on PATH using the agent's isolated git environment and credential helper. */
	async git(args, cwd) {
		return this.run("git", args, cwd);
	}
};
//#endregion
//#region src/company/terminal-login.ts
/** Opens the official interactive CLI in a dedicated native Terminal window, never relaying its input or output. */
const execute = promisify(execFile);
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
function interactiveLoginScript(file, env, marker, node = process.execPath) {
	if (![
		"stg",
		"pre",
		"prd"
	].includes(env)) throw new Error("Unsupported SSO environment");
	return `#!/bin/sh\n# Company SSO login: credentials are entered only into the official CLI.\nunset HLL_SSO_VERBOSE\nprintf '\\033]0;HLL SSO 登录 [${env}]\\007'\nprintf '%s\\n' '请在此窗口完成公司 SSO 登录。密码不会显示，也不会发送到 DSH。' '取消请按 Control+C。'\nfinish() { code=$?; trap - EXIT; printf '%s\\n' "$code" > ${quote(`${marker}.tmp`)}; mv ${quote(`${marker}.tmp`)} ${quote(marker)}; }\ntrap finish EXIT\ntrap 'exit 130' INT\ntrap 'exit 143' TERM HUP\n${quote(node)} ${quote(file)} --json --env ${quote(env)} login --force\ncode=$?\nprintf '\\n%s\\n' '登录命令已结束。回到公司服务页面可查看验证结果。'\nexit "$code"\n`;
}
async function nativeSsoLogin(file, env, options = {}) {
	if ((options.platform ?? process.platform) !== "darwin") throw new Error("Interactive SSO login requires the macOS native terminal");
	if (options.signal?.aborted) return false;
	const dir = await mkdtemp(join(tmpdir(), "dsh-hll-sso-login-"));
	const script = join(dir, "公司SSO登录.command");
	const marker = join(dir, "result");
	const timeoutMs = options.timeoutMs ?? 3e5;
	try {
		await writeFile(script, interactiveLoginScript(file, env, marker), { mode: 448 });
		if (options.signal?.aborted) return false;
		await (options.launch ?? (async (path) => {
			await execute("/usr/bin/open", [
				"-a",
				"Terminal",
				path
			], {
				timeout: 1e4,
				signal: options.signal
			});
		}))(script);
		const deadline = Date.now() + timeoutMs;
		while (!options.signal?.aborted && Date.now() < deadline) {
			try {
				const status = (await readFile(marker, "utf8")).trim();
				if (/^\d{1,3}$/.test(status)) return status === "0";
				return false;
			} catch (error) {
				if (error.code !== "ENOENT") return false;
			}
			await new Promise((done) => {
				const timer = setTimeout(finish, 500);
				function finish() {
					clearTimeout(timer);
					options.signal?.removeEventListener("abort", finish);
					done();
				}
				options.signal?.addEventListener("abort", finish, { once: true });
				if (options.signal?.aborted) finish();
			});
		}
		return false;
	} finally {
		if (dirname(resolve(script)) === resolve(dir) && dirname(resolve(marker)) === resolve(dir) && dirname(resolve(dir)) === resolve(tmpdir()) && dir.startsWith(join(tmpdir(), "dsh-hll-sso-login-"))) await rm(dir, {
			recursive: true,
			force: true
		});
	}
}
//#endregion
//#region src/company/cli.ts
const DEFINITIONS = [
	{
		id: "lapi-cli",
		name: "LAPI",
		authMechanism: "cli-auth-sdk / Keychain",
		sharedGroup: "cli-auth-sdk",
		supportsStatus: true,
		supportsLogin: true
	},
	{
		id: "monitor-cli",
		name: "Monitor",
		authMechanism: "cli-auth-sdk / Keychain",
		sharedGroup: "cli-auth-sdk",
		supportsStatus: true,
		supportsLogin: true
	},
	{
		id: "lone-cli",
		name: "Lone",
		authMechanism: "QBox / browser SSO",
		supportsStatus: true,
		supportsLogin: true
	},
	{
		id: "dms-cli",
		name: "DMS",
		authMechanism: "SSO exchange / DMS account token",
		supportsStatus: true,
		supportsLogin: true
	},
	{
		id: "hll-sso",
		name: "HLL SSO",
		authMechanism: "Official interactive login / dedicated native Terminal window",
		supportsStatus: true,
		supportsLogin: true
	},
	{
		id: "qbox-cli",
		name: "QBox CLI",
		authMechanism: "QBox local session bridge",
		supportsStatus: false,
		supportsLogin: false
	},
	{
		id: "lark-cli",
		name: "Feishu CLI",
		authMechanism: "Feishu user OAuth / app identity",
		supportsStatus: true,
		supportsLogin: false
	},
	{
		id: "jaf-cli",
		name: "JAF",
		authMechanism: "Not verified",
		supportsStatus: false,
		supportsLogin: false
	}
];
const ENVIRONMENTS = /* @__PURE__ */ new Set([
	"cn-stg",
	"cn-pre",
	"cn-prd",
	"sg-stg",
	"sg-pre",
	"sg-prd",
	"br-stg",
	"br-pre",
	"br-prd",
	"xl-stg",
	"xl-pre",
	"xl-prd",
	"de-prd",
	"eu-prd",
	"us-prd",
	"ud-prd",
	"dev-stg"
]);
async function isExecutable(file) {
	try {
		await access(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
function runCommand(file, args, timeoutMs, signal) {
	return new Promise((resolve) => {
		execFile(file, [...args], {
			timeout: timeoutMs,
			maxBuffer: 1048576,
			encoding: "utf8",
			windowsHide: true,
			signal,
			env: {
				...process.env,
				LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
				LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1"
			}
		}, (error, stdout, stderr) => {
			resolve({
				stdout,
				stderr,
				exitCode: error ? typeof error.code === "number" ? error.code : -1 : 0
			});
		}).stdin?.end();
	});
}
function installedCandidates(home, id) {
	const modules = join(home, ".npm-global", "lib", "node_modules");
	if (id === "lark-cli") return [join(modules, "@larksuite", "cli", "bin", "lark-cli")];
	if (id === "hll-sso") return [join(modules, "@hll", "sso-cli", "dist", "hll-sso.cjs")];
	if (id === "qbox-cli") return [join(modules, "@hll", "qbox-cli", "bin", "qbox-cli.mjs")];
	if (id === "jaf-cli") return [join(modules, "@hll", id, "bin", id), join(modules, "@hll", id, "npm", "bin", id)];
	return [join(modules, "@hll", id, "bin", id)];
}
function record$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function knownStatus(value) {
	if (typeof value !== "string") return;
	const status = value.trim().toLowerCase().replace(/[ _]+/g, "-");
	if ([
		"logged-in",
		"authenticated",
		"valid",
		"active"
	].includes(status)) return "authenticated";
	if ([
		"logged-out",
		"not-logged-in",
		"not-configured",
		"unauthenticated",
		"invalid",
		"expired",
		"missing",
		"not-authenticated"
	].includes(status)) return "unauthenticated";
}
/** Consume only an explicit state field; raw CLI output must never leave this module. */
function reportedStatus(id, output) {
	try {
		const root = record$1(JSON.parse(output));
		const data = record$1(root?.data) ?? root;
		if (id === "hll-sso" && typeof data?.valid === "boolean") return data.valid ? "authenticated" : "unauthenticated";
		if (id === "lark-cli") {
			const identities = record$1(data?.identities);
			const user = record$1(identities?.user);
			const failed = [user?.status, user?.tokenStatus].some((value) => typeof value === "string" && [
				"verify-failed",
				"expired",
				"unavailable",
				"invalid",
				"not-configured",
				"not-logged-in",
				"logged-out",
				"unauthenticated"
			].includes(value.trim().toLowerCase().replace(/[ _]+/g, "-")));
			if (user?.verified === false || user?.available === false || failed) return "unauthenticated";
			if (user?.verified === true && user?.available === true) return "authenticated";
			if (identities && !user) return "unauthenticated";
			return knownStatus(user?.tokenStatus) === "unauthenticated" || knownStatus(user?.status) === "unauthenticated" ? "unauthenticated" : "unknown";
		}
		return knownStatus(data?.status) ?? "unknown";
	} catch {
		if (id !== "monitor-cli") return "unknown";
		const status = /^\s*status\s*:\s*([^\r\n]+)\s*$/im.exec(output)?.[1];
		return knownStatus(status) ?? "unknown";
	}
}
function createCompanyCliAdapter(options = {}) {
	const home = options.home ?? homedir();
	const executable = options.executable ?? isExecutable;
	const controller = new AbortController();
	const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
	const run = options.run ?? ((file, args, timeoutMs) => runCommand(file, args, timeoutMs, signal));
	const paths = (options.path ?? process.env.PATH ?? "").split(delimiter).filter(Boolean);
	async function find(id) {
		const candidates = installedCandidates(home, id);
		if (id !== "lark-cli") candidates.push(...paths.map((dir) => join(dir, id)));
		for (const candidate of candidates) {
			if (!await executable(candidate)) continue;
			try {
				return await realpath(candidate);
			} catch {
				return candidate;
			}
		}
	}
	async function discover() {
		return Promise.all(DEFINITIONS.map(async (definition) => {
			const path = await find(definition.id);
			return {
				...definition,
				available: Boolean(path),
				...path ? { path } : {}
			};
		}));
	}
	async function perform(id, env, login) {
		const result = (status, message, available = true, exitCode) => ({
			id,
			...env ? { env } : {},
			available,
			status,
			message,
			verification: "cli-reported",
			...exitCode === void 0 ? {} : { exitCode }
		});
		const definition = DEFINITIONS.find((item) => item.id === id);
		if (!definition) return result("unsupported", "不支持的 CLI。", false);
		if (env !== void 0 && !(ENVIRONMENTS.has(env) || id === "hll-sso" && [
			"stg",
			"pre",
			"prd"
		].includes(env))) return result("error", "环境参数无效。", false);
		const file = await find(id);
		if (!file) return result("unsupported", "尚未安装可用的 CLI。", false);
		if (!definition.supportsStatus) return result("unsupported", id === "qbox-cli" ? "请使用 QBox 会话连接检查。" : "尚未验证此 CLI 的认证命令。");
		if (login && !definition.supportsLogin) return result("unsupported", id === "hll-sso" ? "请在终端运行 hll-sso login；该命令需要交互式密码和验证码。" : "飞书用户授权需要选择业务域或 scope，请使用飞书授权入口。");
		const targetEnv = env ?? "cn-prd";
		let args;
		if (id === "hll-sso") {
			if (targetEnv.includes("-") && !targetEnv.startsWith("cn-")) return result("unsupported", "hll-sso 仅支持国内 stg、pre、prd 环境。");
			const ssoEnv = targetEnv.replace(/^cn-/, "");
			if (login) try {
				if (!await (options.interactiveLogin ?? ((file, env, signal) => nativeSsoLogin(file, env, { signal })))(file, ssoEnv, signal) || signal.aborted) return result("unauthenticated", "HLL SSO 登录未完成、已取消或超时。请在专用终端窗口重新登录。");
				return perform(id, env, false);
			} catch {
				return result("error", "无法打开 HLL SSO 交互登录窗口。请确认 macOS Terminal 可用，再重试。");
			}
			args = [
				"--json",
				"--env",
				ssoEnv,
				"token",
				"validate"
			];
		} else if (id === "lark-cli") args = [
			"auth",
			"status",
			"--json",
			"--verify"
		];
		else args = [
			"auth",
			login ? "login" : "status",
			"--env",
			targetEnv
		];
		let response;
		try {
			response = await run(file, args, login ? 18e4 : 2e4);
		} catch {
			return result("error", "CLI 执行失败，未返回认证信息。");
		}
		if (login) {
			if (response.exitCode !== 0) return result("error", "登录未完成或已超时，请在浏览器完成登录后重试。", true, response.exitCode);
			return perform(id, env, false);
		}
		const status = reportedStatus(id, response.stdout);
		if (status !== "unknown") return result(status, id === "hll-sso" ? status === "authenticated" ? "HLL SSO 原生缓存已在线验证有效。" : "HLL SSO 缓存未登录或已失效。点击登录窗口，在专用终端完成账号、密码和验证码输入。" : status === "authenticated" ? "CLI 报告已有登录态。" : "CLI 报告未登录或登录态已失效。", true, response.exitCode);
		if (id === "hll-sso" && response.exitCode === 3) return result("unauthenticated", "SSO 登录态无效。", true, response.exitCode);
		return result(response.exitCode === 0 ? "unknown" : "error", response.exitCode === 0 ? "CLI 未报告可识别的用户认证状态。" : "CLI 检查失败；未触发自动登录。", true, response.exitCode);
	}
	return {
		stop: () => controller.abort(),
		discover,
		status: (id, env) => perform(id, env, false),
		refresh: (id, env) => perform(id, env, false),
		openLogin: (id, env) => perform(id, env, true)
	};
}
//#endregion
//#region src/infra/environment.ts
/**
* Process environment and CLI shims that bind git, gh, glab, and lark-cli to the deployment's accounts and block disallowed commands.
* Variables read by workers avoid `KEY|PASSWORD|SECRET|TOKEN` in their names because DSH strips credential-shaped variables from child environments.
* Provides default-path guardrails rather than an OS-level security boundary, as workers run under the operator's OS user.
*/
const MARKER = "# Written by dsh-hll-superagent on every start; edits are lost.";
/** Markers of files written under the project's earlier names (`dsh-tag`, `dsh-go`, `dsh-freelancer`), which `dsh-hll-superagent` owns and replaces too. */
const LEGACY_MARKERS = [
	"dsh-tag",
	"dsh-go",
	"dsh-freelancer"
].map((name) => `# Written by ${name} on every start; edits are lost.`);
/** Commands workers need, which `blockedCommands` cannot block: the shims and git. */
const WORKER_COMMANDS = [
	"gh",
	"git",
	"glab",
	"lark-cli"
];
const workerBin = (stateDir) => join(stateDir, "worker-bin");
const workerGitConfig = (stateDir) => join(stateDir, "worker-gitconfig");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const gitQuote = (value) => `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
/** The SSH address forms of github.com: with the usual user, as a URL, and with the user left to the SSH configuration. */
const GITHUB_SSH = [
	"git@github.com:",
	"ssh://git@github.com/",
	"ssh://github.com/",
	"github.com:"
];
const credentialHelper = (cli) => `!${shellQuote(cli)} auth git-credential`;
function sameDirectory(a, b) {
	const real = (path) => {
		try {
			return realpathSync(path);
		} catch {
			return resolve(path);
		}
	};
	return real(a) === real(b);
}
function withoutDirectory(path, dir) {
	return path.split(delimiter).filter((entry) => !sameDirectory(entry, dir)).join(delimiter);
}
/**
* The variables that tell git which repository, work tree and index to act on. A host started inside git, such as by
* `git rebase --exec`, passes them on, and a git started below it would act on that repository. GIT_CEILING_DIRECTORIES is
* kept: it names no repository, and it stops git's search for one where the operator chose.
*/
const GIT_LOCATION = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_PREFIX",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE"
];
/**
* Returns environment variable overrides that strip ambient GitHub and GitLab tokens, interactive prompts, the repository the host's own
* environment may name, and operator git identity/config overrides.
*/
function agentVariables(stateDir) {
	return {
		GH_TOKEN: void 0,
		GITHUB_TOKEN: void 0,
		GITLAB_TOKEN: void 0,
		GITLAB_ACCESS_TOKEN: void 0,
		OAUTH_TOKEN: void 0,
		...Object.fromEntries(GIT_LOCATION.map((name) => [name, void 0])),
		GIT_CONFIG_GLOBAL: workerGitConfig(stateDir),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_COUNT: void 0,
		GIT_CONFIG_PARAMETERS: void 0,
		GIT_ASKPASS: "",
		SSH_ASKPASS: void 0,
		GIT_TERMINAL_PROMPT: "0",
		GIT_AUTHOR_NAME: void 0,
		GIT_COMMITTER_NAME: void 0,
		GIT_AUTHOR_EMAIL: void 0,
		GIT_COMMITTER_EMAIL: void 0
	};
}
/** True when a regular file starts with the dsh-hll-superagent marker in its first two lines; a symbolic link, directory, or other non-regular file never counts as written by dsh-hll-superagent. */
async function written(file) {
	if (!(await lstat(file)).isFile()) return false;
	const head = (await readFile(file, "utf8")).split("\n", 2);
	return [MARKER, ...LEGACY_MARKERS].some((marker) => head.includes(marker));
}
async function own(file, text, mode = 420) {
	let foreign = false;
	try {
		foreign = !await written(file);
	} catch {}
	if (foreign) throw new SetupError("foreignFile", { file });
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, text, { mode });
	await rename(temporary, file);
}
/**
* The git configuration sections of a GitLab account: its CLI as the credential helper of the instance's origin, and the instance's SSH
* addresses rewritten to the instance's root, so a clone in either form uses the agent's account and not the operator's SSH keys.
* The root is `web_url` without the project, which is the origin unless GitLab is served under a relative URL root. The credential key
* stays scheme and host, because git matches a key with a path only against requests that carry that path, and misses a request that
* names the host alone. The host comes from the instance, so it is written quoted.
*/
function gitlabSections({ origin, cli, webUrl, project, sshRoot }) {
	const { hostname } = new URL(origin);
	const { pathname } = new URL(webUrl);
	const root = `${origin}${pathname.endsWith(`/${project}`) ? pathname.slice(0, -project.length) : "/"}`;
	const ssh = [.../* @__PURE__ */ new Set([
		`git@${hostname}:`,
		`ssh://git@${hostname}/`,
		...sshRoot ? [sshRoot] : []
	])];
	return [
		`[credential ${gitQuote(origin)}]`,
		`\thelper = ${gitQuote(credentialHelper(cli))}`,
		`[url ${gitQuote(root)}]`,
		...ssh.map((form) => `\tinsteadOf = ${gitQuote(form)}`)
	];
}
/**
* Atomically writes worker CLI shims and the isolated git configuration file into the state directory, refusing to overwrite foreign files.
* Each shim strips the shim directory from PATH before exec so wrapper scripts resolving `gh`, `glab` or `lark-cli` by name reach the real binary.
* Without a GitHub account, `gh` fails, the git configuration has no GitHub credential helper or rewrite, and the common github.com
* address forms are sent to `github.invalid` when pushed. A GitLab account gets a credential helper for its instance and the rewrite of
* its SSH addresses, and `glab` fails without one. The file shuts out the operator's own configuration in every case.
*/
async function writeEnvironment(deployment, blockedCommands, company) {
	const { stateDir, repository, github, gitlab, feishu } = deployment;
	const dir = workerBin(stateDir);
	await mkdir(dir, { recursive: true });
	const before = await readdir(dir);
	for (const name of before) {
		const file = join(dir, name);
		if (!await written(file)) throw new SetupError("foreignFile", { file });
	}
	const kept = /* @__PURE__ */ new Set();
	const shim = async (name, body) => {
		const temporary = join(dir, `.${name}.${process.pid}.tmp`);
		await writeFile(temporary, `#!/bin/sh\n${MARKER}\n${body}\n`, { mode: 493 });
		await rename(temporary, join(dir, name));
		kept.add(name);
	};
	const withoutShims = [
		`self=${shellQuote(dir)}`,
		"rest=",
		"IFS=:",
		"set -f",
		"for entry in $PATH; do [ \"$entry\" = \"$self\" ] || rest=\"${rest:+$rest:}$entry\"; done",
		"set +f",
		"unset IFS",
		"PATH=$rest",
		"export PATH"
	].join("\n");
	const run = (program) => `${withoutShims}\nexec ${shellQuote(program)} "$@"`;
	const fail = (message) => `echo ${shellQuote(message)} >&2\nexit 1`;
	await shim("gh", github ? run(github.cli) : fail("gh is unavailable: this installation has no GitHub account."));
	await shim("glab", gitlab ? run(gitlab.cli) : fail("glab is unavailable: this installation has no GitLab account."));
	await shim("lark-cli", feishu ? run(feishu.cli) : fail("lark-cli is unavailable: this installation has no Feishu bot."));
	if (company) {
		const supported = /* @__PURE__ */ new Set([
			"lapi-cli",
			"lone-cli",
			"monitor-cli",
			"dms-cli"
		]);
		for (const cli of await createCompanyCliAdapter().discover()) {
			if (!cli.available || !cli.path || !supported.has(cli.id)) continue;
			await shim(cli.id, `${withoutShims}\nexec ${shellQuote(process.execPath)} ${shellQuote(company.runner)} ${shellQuote(company.origin)} ${shellQuote(cli.id)} ${shellQuote(cli.path)} "$@"`);
		}
	}
	const alternative = github ? `; use gh, which acts as ${github.login}` : gitlab ? `; use glab, which acts as ${gitlab.login}` : "";
	for (const name of new Set(blockedCommands.filter((name) => !WORKER_COMMANDS.includes(name)))) await shim(name, fail(`${name} is blocked in this installation${alternative}.`));
	for (const name of before) if (!kept.has(name)) await unlink(join(dir, name));
	await own(workerGitConfig(stateDir), [
		MARKER,
		"[user]",
		"	useConfigOnly = true",
		"[credential]",
		"	helper =",
		...github ? [
			"[credential \"https://github.com\"]",
			`\thelper = ${gitQuote(credentialHelper(github.cli))}`,
			"[url \"https://github.com/\"]",
			"	insteadOf = git@github.com:",
			"	insteadOf = ssh://git@github.com/"
		] : ["[url \"https://github.com/\"]", ...GITHUB_SSH.map((form) => `\tinsteadOf = ${form}`)],
		...gitlab ? gitlabSections(gitlab) : [],
		...github ? [] : [
			"[url \"https://github.invalid/\"]",
			"	pushInsteadOf = https://github.com/",
			...GITHUB_SSH.map((form) => `\tpushInsteadOf = ${form}`)
		],
		"[filter \"lfs\"]",
		"	clean = git-lfs clean -- %f",
		"	smudge = git-lfs smudge -- %f",
		"	process = git-lfs filter-process",
		"	required = true"
	].join("\n") + "\n");
}
/** Applies environment overrides and prepends worker shims to `process.env.PATH`, returning a restore callback. */
function applyEnvironment(variables, stateDir, path) {
	const values = {
		...variables,
		PATH: [workerBin(stateDir), path].join(delimiter)
	};
	const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
	const apply = (env) => {
		for (const [name, value] of Object.entries(env)) if (value === void 0) delete process.env[name];
		else process.env[name] = value;
	};
	apply(values);
	return () => {
		apply(previous);
	};
}
/** Spawns a command through the DSH subprocess runtime, which strips credential-shaped environment variables. */
async function runAsWorker(subprocess, argv, cwd, signal, env) {
	const handle = subprocess.spawn({
		argv,
		cwd,
		graceMs: 2e3,
		signal,
		...env ? { env } : {},
		stdio: {
			stdin: "ignore",
			stdout: { maxBytes: 1 << 20 },
			stderr: { maxBytes: 65536 }
		}
	});
	const { exitCode } = await handle.done;
	const read = (reader) => reader?.readFrom(0).text ?? "";
	if (exitCode === 0) return read(handle.collected.stdout);
	const ended = exitCode === null ? "was stopped before it finished" : `exited with ${exitCode}`;
	throw new CliError(read(handle.collected.stderr).trim() || `${argv.join(" ")} ${ended}`, void 0, exitCode ?? void 0);
}
/**
* Verifies that worker git invocations read the agent's git configuration: they resolve the credential helper of the deployment's code
* host (github.com, or the GitLab instance's origin), or without one no helper but the empty one that shuts out the operator's.
* @throws SetupError `gitTooOld` with a GitHub account, whose sentence names github.com, and `gitConfigUnread` otherwise.
*/
async function verifyEnvironment(deployment, subprocess, signal) {
	const { github, gitlab, stateDir } = deployment;
	const host = github ? {
		origin: "https://github.com",
		cli: github.cli
	} : gitlab;
	if ((await runAsWorker(subprocess, [
		"git",
		"config",
		"-z",
		"--show-origin",
		"--get-all",
		host ? `credential.${host.origin}.helper` : "credential.helper"
	], stateDir, AbortSignal.any([signal, AbortSignal.timeout(6e4)])).catch(() => "")).split("\0").join("\0") !== [
		`file:${workerGitConfig(stateDir)}`,
		host ? credentialHelper(host.cli) : "",
		""
	].join("\0")) throw new SetupError(github ? "gitTooOld" : "gitConfigUnread");
}
/**
* Verifies that a ticket directory's local or worktree git config defines no custom `credential.*` or `http.*extraheader`
* keys, which the agent's git would read from the repository's own config and act on.
*/
async function verifyDirectory(directory, subprocess, signal) {
	const scoped = (await runAsWorker(subprocess, [
		"git",
		"config",
		"-z",
		"--show-scope",
		"--get-regexp",
		"^(credential\\..*|http\\..*extraheader)$"
	], directory, AbortSignal.any([signal, AbortSignal.timeout(6e4)])).catch((error) => {
		if (error instanceof CliError && error.exitCode === 1) return "";
		throw error;
	})).split("\0");
	const local = scoped.flatMap((scope, index) => index % 2 === 0 && (scope === "local" || scope === "worktree") ? [scoped[index + 1].split("\n")[0]] : []);
	if (local.length) throw new Error(`The git configuration of the repository in ${directory} sets ${local.join(", ")}, which the agent's git would also read; remove them.`);
}
//#endregion
//#region src/sources/host.ts
/** Fixed English health templates (`{name}` placeholders); the panel localizes each `code` in the interface language. */
const HEALTH_TEXT = {
	setupPending: "Waiting for the deployment check",
	sourceOff: "Off",
	sourceUnset: "The Source names no account",
	feishuCliUnset: "The Source is on, and its bot lark-cli is not set",
	feishuBotMissing: "Waiting for the Feishu bot",
	pollFailures: "{count} consecutive failed polls; last: {error}"
};
function health(state, code, values = {}) {
	return {
		state,
		detail: fill(HEALTH_TEXT[code], values),
		code,
		...Object.keys(values).length ? { values } : {}
	};
}
const sourceContext = (host, kind) => host.context(kind);
//#endregion
//#region src/kv.ts
/** Define a single typed KV key; external Source plugins use `record` and `family` to type their own keys. */
const record = (key) => key;
/** Define a KV key family whose keys join `prefix` and name parts with `:` (or a custom `format`). */
function family(prefix, format = (...name) => name.join(":")) {
	return Object.assign((...name) => `${prefix}${format(...name)}`, { prefix });
}
const KV = {
	/** Store: current database schema version. */
	store: { schema: record("schema") },
	/** Settings: current revision, per-block revision, and saved settings snapshots (including the current one). */
	settings: {
		revision: record("settings-revision"),
		block: family("settings-block-revision:"),
		version: family("settings-version:")
	},
	/** Prompts: current revision and saved prompt versions. */
	prompts: {
		revision: record("prompt-revision"),
		version: family("prompt-version:"),
		/** The built-in text of a prompt part an override was edited from, by its `base`, which shows what an upgrade changed. */
		builtIn: family("prompt-built-in:")
	},
	/** Runtime: the main Session's ID. */
	runtime: { masterId: record("master-id") },
	/** Sessions: prompt revisions each Session has worked under, ordered oldest first; the last entry (`.at(-1)`) is its active revision. */
	sessions: { prompts: family("session-prompts:") },
	/** Schema 11 migration: legacy main-Session queues imported into the effect table. */
	queues: {
		relays: record("relay-queue"),
		unsubscribed: record("subscription-results"),
		prompts: record("prompt-notification"),
		settings: record("settings-notification")
	},
	/** Per-Source resolved display names mapping a named ID (such as a Feishu chat ID) to its display name. */
	sources: { labels: family("source-labels:") },
	/**
	* GitHub Source: notification cursor and pending retries; per-Issue/PR read cursor shared by notification and polled reads;
	* per-stream cursor, start times by kind, and ETag; default-branch CI state; and per-PR CI fingerprint and revision (`revision`
	* counts reported CI changes so each produces a distinct Trigger ID).
	*/
	github: {
		since: record("github-since"),
		retries: record("github-retry"),
		cursor: family("github-cursor:"),
		stream: family("github-stream:"),
		branchCi: record("github-branch-ci"),
		ci: family("github-ci:")
	},
	/**
	* GitLab Source: the Todo cursor; the per-Issue/MR read cursor by Thread id (such as `mr:7`), shared by Todo and polled reads; the
	* per-stream cursor; and the status of the latest finished pipeline per ref (`revision` counts reported changes so each produces a
	* distinct Trigger ID, and `status` is absent until the first look after the stream was switched on).
	*/
	gitlab: {
		since: record("gitlab-since"),
		cursor: family("gitlab-cursor:"),
		stream: family("gitlab-stream:"),
		pipeline: family("gitlab-pipeline:")
	},
	/**
	* Feishu Source: known chats (`true` for direct messages); per-chat history cursor and active topics mapped from topic ID
	* to last-seen timestamp; and per-polled-thread seen message IDs and initialization flag.
	*/
	feishu: {
		chats: record("feishu-chats"),
		history: family("feishu-history:"),
		topics: family("feishu-history-threads:"),
		seen: family("thread-seen:"),
		initialized: family("thread-initialized:")
	},
	/**
	* Lone Source, per instance and target: the release statuses last seen for one service and release type, the Apollo values
	* last seen for one namespace, and the build artifact IDs last seen for one service. A target with no record yet is a
	* baseline read, which receives nothing.
	*/
	lone: {
		release: family("lone-release:"),
		apollo: family("lone-apollo:"),
		build: family("lone-build:")
	},
	/** Monitor Source, per instance and query scope: the alarm statuses last seen in that scope's window. */
	monitor: { alarms: family("monitor-alarms:") }
};
//#endregion
//#region src/sources/poll.ts
/** Shared polling helpers for subscribed threads, overlap-safe cursors, and timer-friendly delays. */
/** How long a subscribed Thread with no live Ticket continues to be polled after its last Trigger or Ticket end. */
const POLL_HORIZON_MS = 12096e5;
/** True when a subscribed thread has a live ticket or recent activity/completion within `POLL_HORIZON_MS`. */
function polled(ctx, thread, now = Date.now()) {
	const tickets = thread.subscriptions.map((id) => ctx.tickets.get(id));
	if (tickets.some((ticket) => !!ticket && liveTicket(ticket))) return true;
	const times = [thread.lastAt ?? thread.createdAt, ...tickets.map((ticket) => ticket?.ended?.at ?? "")].map(Date.parse).filter(Number.isFinite);
	return now - Math.max(...times) < POLL_HORIZON_MS;
}
/** Steps a poll start timestamp back by 5 seconds so late-arriving remote events are not missed; deterministic trigger IDs deduplicate overlaps. */
const cursorAt = (started) => (/* @__PURE__ */ new Date(Date.parse(started) - 5e3)).toISOString();
/** Polls each subscribed Thread of `source` within the horizon independently; records failures on the Thread as `pollError` (unless `stopped()`) and clears `pollError` on success. */
async function pollThreads(ctx, source, stopped, poll, skip = () => false) {
	for (const thread of ctx.threads.subscribed(source)) {
		if (stopped()) return;
		if (skip(thread) || !polled(ctx, thread)) continue;
		try {
			await poll(thread);
			ctx.threads.patch(thread.key, { pollError: void 0 });
		} catch (error) {
			if (stopped()) return;
			ctx.threads.patch(thread.key, { pollError: String(error) });
		}
	}
}
/** Returns an error health once `failures` consecutive polls fail, or undefined so a single network interruption stays quiet. */
function pollFailure(failures, threshold, error) {
	return failures >= threshold ? health("error", "pollFailures", {
		count: String(failures),
		error: String(error)
	}) : void 0;
}
/** Waits `ms` or until `signal` aborts using global `setTimeout` so test fake timers can drive polling loops. */
function pause(ms, signal) {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const stop = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", stop);
			resolve();
		}, ms);
		signal.addEventListener("abort", stop, { once: true });
	});
}
//#endregion
export { ticketOutcome as $, machineOf as A, wordCount as B, Config as C, SETUP_FIELDS as D, GitlabAccountsSchema as E, workerProbe as F, latestAssignment as G, key as H, SetupError as I, reached as J, latestReport as K, checkedImText as L, resolveFeishuBot as M, resolveGitlab as N, githubOf as O, sourcesSet as P, threadKey as Q, escapeRegExp as R, validItems as S, GithubAccountsSchema as T, followupOwners as U, LIMITS as V, isoTime as W, runningAssignment as X, readUntil as Y, settled as Z, workerBin as _, pollThreads as a, CliError as b, health as c, agentVariables as d, waitsForPerson as et, applyEnvironment as f, withoutDirectory as g, verifyEnvironment as h, pollFailure as i, resolveDeployment as j, gitlabOf as k, sourceContext as l, verifyDirectory as m, cursorAt as n, polled as o, runAsWorker as p, liveTicket as q, pause as r, KV as s, POLL_HORIZON_MS as t, WORKER_COMMANDS as u, writeEnvironment as v, FeishuBotSchema as w, Commands as x, createCompanyCliAdapter as y, sameName as z };
