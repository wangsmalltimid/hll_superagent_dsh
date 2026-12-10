import { H as key, R as escapeRegExp, S as validItems, k as gitlabOf, q as liveTicket, z as sameName } from "./poll-zGEZvReJ.js";
import { a as pullNumber, i as ticketBranch, o as pullNumbers } from "./github-pull-ldG2kSwX.js";
import { z } from "zod";
//#region src/sources/gitlab-trigger.ts
/** Normalizes GitLab Issues, merge requests, notes, and pipeline transitions into domain Triggers. */
const SOURCE = "gitlab";
/** GitLab numbers Issues and merge requests separately, so the Thread names the kind: `issue:3` or `mr:7`. */
const threadIdOf = (ref) => `${ref.kind}:${ref.iid}`;
/** GitLab reply address: the Issue or merge request that receives the note, and its page when known. */
const gitlabChannel = (ref, url) => ({
	source: SOURCE,
	thread: `${SOURCE}:${threadIdOf(ref)}`,
	address: {
		kind: ref.kind,
		iid: String(ref.iid),
		...url ? { url } : {}
	}
});
/** The account that wrote a note, an Issue or a merge request. */
const UserSchema = z.looseObject({ username: z.string() });
/** A note on an Issue or merge request; `system` marks the ones GitLab writes itself, such as "closed" or "added 1 commit". */
const NoteSchema = z.looseObject({
	id: z.number(),
	body: z.string().nullish(),
	system: z.boolean(),
	author: UserSchema,
	updated_at: z.string()
});
/**
* An Issue as `issues/<iid>` returns it; `iid` is its number in the project, whereas `id` is not. Timestamps carry the instance's offset
* (`+08:00`) in some fields and `Z` in others, so compare them as instants, never as strings.
*/
const IssueSchema = z.looseObject({
	iid: z.number(),
	title: z.string(),
	description: z.string().nullish(),
	state: z.string(),
	author: UserSchema,
	created_at: z.string(),
	updated_at: z.string().nullish(),
	closed_at: z.string().nullish(),
	web_url: z.string()
});
/**
* A merge request as `merge_requests/<iid>` returns it; `state` is `opened`, `merged`, `closed` or `locked`, and `source_project_id` is
* null once the fork it came from is deleted. GitLab 11.7 marks a draft with `work_in_progress` and has no `draft`, whereas newer versions
* send both.
*/
const MergeRequestSchema = IssueSchema.extend({
	source_branch: z.string(),
	target_branch: z.string(),
	source_project_id: z.number().nullish(),
	target_project_id: z.number(),
	merged_at: z.string().nullish(),
	work_in_progress: z.boolean().nullish(),
	draft: z.boolean().nullish()
});
/**
* True when `text` mentions `@login`. A user name holds letters, digits, `_`, `-` and `.`, never ends with `.`, and matches without regard
* to case, so `foo@login` (an email address) and `@logins` or `@login.x` (longer names) are no mention, whereas `@login.` and `@login,`
* at the end of a sentence are.
*/
const mentions = (text, login) => new RegExp(`(?:^|[^a-zA-Z0-9_.@-])@${escapeRegExp(login)}(?![a-zA-Z0-9_-]|\\.[a-zA-Z0-9_-])`, "i").test(text);
const author = (user, agent) => ({
	actor: {
		source: SOURCE,
		id: user.username
	},
	human: !sameName(user.username, agent)
});
/**
* Builds a trigger for a note; returns undefined for a note GitLab wrote itself and for the agent's own, which it must never answer.
* The ID holds the note's text rather than its `updated_at`, which GitLab also moves when a discussion is resolved, so only an edit of
* the text makes the note a new Trigger.
*/
function noteTrigger(note, ref, agent) {
	if (note.system || sameName(note.author.username, agent)) return void 0;
	const thread = threadIdOf(ref);
	const body = note.body ?? "";
	return {
		id: key("gitlab-note", thread, String(note.id), body),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: thread
		}],
		...author(note.author, agent),
		at: note.updated_at,
		text: body,
		...mentions(body, agent) ? { addressed: "mention" } : {},
		channel: gitlabChannel(ref, ref.url),
		...ref.url ? { url: ref.url } : {},
		meta: {
			iid: ref.iid,
			isMr: ref.kind === "mr",
			...ref.mrAuthor ? { mrAuthor: ref.mrAuthor } : {},
			noteId: note.id,
			kind: "note"
		}
	};
}
/**
* Builds the trigger for a newly opened Issue's or merge request's title and description.
* The ID holds only the Thread, because GitLab also moves `updated_at` for comments and labels, so an edit of the description cannot be
* told from them: only the opening is ingested.
*/
function openedTrigger(item, ref, agent) {
	const thread = threadIdOf(ref);
	const body = item.description ?? "";
	return {
		id: key("gitlab-opened", thread),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: thread
		}],
		...author(item.author, agent),
		at: item.created_at,
		text: `${item.title}\n\n${body}`,
		...mentions(body, agent) ? { addressed: "mention" } : {},
		channel: gitlabChannel(ref, item.web_url),
		url: item.web_url,
		meta: {
			iid: ref.iid,
			isMr: ref.kind === "mr",
			...ref.kind === "mr" ? { mrAuthor: item.author.username } : {},
			kind: ref.kind
		}
	};
}
/** Builds a trigger for a pipeline status change on `ref`; a pipeline has no person to reply to, so it has no `channel`. */
function pipelineTrigger(ref, status, revision, url) {
	return {
		id: key("gitlab-pipeline", ref, String(revision)),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: `pipeline:${ref}`
		}],
		actor: {
			source: SOURCE,
			id: ""
		},
		human: false,
		at: (/* @__PURE__ */ new Date()).toISOString(),
		text: `Pipeline on ${ref}: ${status}`,
		url,
		meta: {
			ci: true,
			ref,
			status,
			revision
		}
	};
}
//#endregion
//#region src/sources/gitlab-read.ts
/** Read-only GitLab project, conversation, and pipeline inspection for assessments and workers. */
const TreeEntrySchema = z.looseObject({ name: z.string() });
const PipelineSchema = z.looseObject({
	id: z.number(),
	status: z.string(),
	sha: z.string(),
	ref: z.string().nullish(),
	web_url: z.string().nullish()
});
/** A note with the time it was written, which `NoteSchema` leaves out because a Trigger carries the time of its last edit. */
const ListedNoteSchema = NoteSchema.extend({ created_at: z.string().nullish() });
const LabelsSchema = z.object({ labels: z.array(z.string()).nullish() });
const IssueDescriptionSchema = IssueSchema.extend(LabelsSchema.shape);
const MrDescriptionSchema = MergeRequestSchema.extend(LabelsSchema.shape);
/**
* Reads a non-hidden file or directory listing from the project's default branch via the GitLab API; hidden entries and `node_modules`
* are rejected. A file's whole path is one encoded path segment, so nothing in it can leave the project.
*/
async function readGitlabPath(commands, path, kind) {
	const parts = path.split("/").filter((part) => part && part !== ".");
	if (parts.some((part) => part === ".." || part.startsWith(".") || part === "node_modules")) throw new Error("Only non-hidden repository source paths are available");
	const { defaultBranch } = gitlabOf(commands.deployment);
	const ref = defaultBranch ? `ref=${encodeURIComponent(defaultBranch)}` : "";
	const place = encodeURIComponent(parts.join("/"));
	if (kind === "file") {
		if (!parts.length) throw new Error("Name a file of the repository");
		return commands.gitlabRaw(`repository/files/${place}/raw${ref && `?${ref}`}`);
	}
	const query = [...parts.length ? [`path=${place}`] : [], ...ref ? [ref] : []].join("&");
	return (await commands.gitlabPages(TreeEntrySchema, `repository/tree${query && `?${query}`}`)).map((entry) => entry.name).filter((name) => !name.startsWith(".") && name !== "node_modules").sort().join("\n");
}
/** Formats a GitLab Issue, merge request, or note as a model-facing ContextMessage; GitLab names a page for the first two only. */
function gitlabMessage(item, at, text, id, url) {
	return {
		id,
		from: item.author.username,
		at,
		text,
		...url ? { url } : {}
	};
}
const noteMessage = (note) => gitlabMessage(note, note.created_at ?? note.updated_at, note.body ?? "", String(note.id));
/**
* Reads an Issue or merge request, a page of its notes, or a merge request's pipelines as model-facing `{ id, from, at, text, url? }`
* messages rather than raw GitLab API records. GitLab's own notes ("closed", "added 1 commit") are left out.
*/
async function readGitlab(commands, resource) {
	const match = /^gitlab\/(issues|merge_requests)\/([1-9]\d*)(?:\/(notes|pipelines)(?:\/([1-9]\d*))?)?$/.exec(resource);
	if (!match) throw new Error("Use gitlab/issues/<iid> or gitlab/merge_requests/<iid> for the description, and append /notes/<page>, or /pipelines for a merge request");
	const [, kind, iid, section, page = "1"] = match;
	if (kind === "issues" && section === "pipelines") throw new Error("Pipelines require a merge request");
	const path = `${kind}/${iid}`;
	if (section === "pipelines") {
		if (match[4]) throw new Error("Pipelines do not take a page number");
		return { pipelines: validItems(PipelineSchema, await commands.gitlab(z.array(z.unknown()), `${path}/pipelines`)).slice(0, 20).map((pipeline) => ({
			id: pipeline.id,
			status: pipeline.status,
			...pipeline.ref ? { ref: pipeline.ref } : {},
			sha: pipeline.sha.slice(0, 7),
			...pipeline.web_url ? { url: pipeline.web_url } : {}
		})) };
	}
	if (!section) {
		const labelled = (labels) => labels?.length ? { labels } : {};
		if (kind === "issues") {
			const item = await commands.gitlab(IssueDescriptionSchema, path);
			return {
				iid: item.iid,
				title: item.title,
				state: item.state,
				...labelled(item.labels),
				...gitlabMessage(item, item.created_at, item.description ?? "", String(item.iid), item.web_url)
			};
		}
		const item = await commands.gitlab(MrDescriptionSchema, path);
		return {
			iid: item.iid,
			title: item.title,
			state: item.state,
			...item.draft || item.work_in_progress ? { draft: true } : {},
			source_branch: item.source_branch,
			target_branch: item.target_branch,
			...labelled(item.labels),
			...gitlabMessage(item, item.created_at, item.description ?? "", String(item.iid), item.web_url)
		};
	}
	const listed = await commands.gitlab(z.array(z.unknown()), `${path}/notes?sort=asc&order_by=created_at&per_page=20&page=${page}`);
	const tally = { skipped: 0 };
	return {
		messages: validItems(ListedNoteSchema, listed, tally).filter((note) => !note.system).map(noteMessage),
		...tally.skipped ? { skipped: tally.skipped } : {},
		...listed.length === 20 ? { next_resource: `gitlab/${kind}/${iid}/notes/${Number(page) + 1}` } : {}
	};
}
/** Reads one page of an Issue or merge request conversation (with its description first on page 1), using the description's page and the notes' ids as message IDs. */
async function conversationPage(commands, trigger, page) {
	if (!Number.isSafeInteger(page) || page < 1) throw new Error("Not a GitLab page number");
	const iid = Number(trigger.meta.iid);
	if (!Number.isSafeInteger(iid) || iid < 1) throw new Error("Missing GitLab Issue or merge request number");
	const path = `${trigger.meta.isMr === true ? "merge_requests" : "issues"}/${iid}`;
	const messages = [];
	if (page === 1) {
		const item = await commands.gitlab(IssueSchema, path);
		messages.push(gitlabMessage(item, item.created_at, `${item.title}\n\n${item.description ?? ""}`, item.web_url, item.web_url));
	}
	const listed = await commands.gitlab(z.array(z.unknown()), `${path}/notes?sort=asc&order_by=created_at&per_page=100&page=${page}`);
	const tally = { skipped: 0 };
	messages.push(...validItems(ListedNoteSchema, listed, tally).filter((note) => !note.system).map(noteMessage));
	return {
		messages,
		next_resource: listed.length === 100 ? String(page + 1) : null,
		...tally.skipped ? { skipped: tally.skipped } : {}
	};
}
/**
* Context reader for a GitLab Trigger: the Issue or merge request conversation by page, whose first page is its root and parent, or,
* for a pipeline, the Trigger itself. A note is its own message by its id, and an opening by its page.
*/
const gitlabThreadContext = {
	messageId: (trigger) => trigger.meta.kind === "note" ? String(trigger.meta.noteId) : trigger.url ?? "",
	read: async (commands, trigger, _part, cursor) => {
		if (trigger.meta.ci === true) {
			const message = {
				id: trigger.url ?? trigger.id,
				from: "CI",
				at: trigger.at,
				text: trigger.text,
				bot: true
			};
			return {
				messages: [message],
				body: {
					status: "pipeline",
					messages: [message]
				},
				status: "pipeline"
			};
		}
		const body = await conversationPage(commands, trigger, Number(cursor ?? "1"));
		return {
			messages: body.messages,
			next: body.next_resource ?? void 0,
			body
		};
	}
};
//#endregion
//#region src/sources/gitlab-mr.ts
/** The Thread of merge request `iid`, as `Follow.thread` and the Source's Thread keys name it. */
const threadOf = (iid) => `${SOURCE}:${threadIdOf({
	kind: "mr",
	iid
})}`;
const readMr = (ctx, iid, signal) => ctx.commands.withSignal(signal).gitlab(MergeRequestSchema, `merge_requests/${iid}`);
/** True when the MR was opened by the agent account from a branch in the configured project (not a fork). */
const agentMr = (mr, deployment) => {
	const { login, projectId } = gitlabOf(deployment);
	return sameName(mr.author.username, login) && mr.source_project_id === projectId && mr.target_project_id === projectId;
};
/** Whether `ticket` follows merge request `iid` and it is still open; the number alone does not tell it from a pull request on another code host. */
const followsOpen = (ticket, iid) => !!ticket.follows?.some((item) => item.thread === threadOf(iid) && !item.closed);
/**
* Validates and binds an open MR to a ticket when the MR is either the ticket's origin MR or an agent-authored MR on the ticket's branch, enforcing that one MR binds to at most one open ticket.
* Returns an error message when binding is rejected, or undefined when the MR is bound or when the MR is not open (which is not an error).
*/
function claimMr(ctx, ticketId, mr) {
	const ticket = ctx.tickets.get(ticketId);
	if (!ticket || !liveTicket(ticket)) return "Ticket ended because its MR was closed";
	const source = ctx.triggers.get(ticket.origin.triggerId);
	const started = source?.source === "gitlab" && source.meta.isMr === true && source.meta.iid === mr.iid;
	const opened = agentMr(mr, ctx.deployment) && ticketBranch(ticket, mr.source_branch);
	if (!started && !opened) {
		const { login } = gitlabOf(ctx.deployment);
		return `MR does not belong to this ticket: use the source MR or an MR by ${login} from a branch whose last path segment is DSH_HLL_SUPERAGENT_NAME; omit pr_number when no MR exists`;
	}
	const owner = ctx.tickets.open().find((item) => followsOpen(item, mr.iid));
	if (owner && owner.id !== ticketId) return "MR already belongs to another active ticket";
	const follow = ticket.follows?.find((item) => item.thread === threadOf(mr.iid));
	if (mr.state === "opened" && (!follow || follow.closed || opened && !follow.own)) bind(ctx, ticketId, mr, opened);
}
/**
* Reconciles a polled MR's opened/merged/closed state with any bound or branch-matching ticket.
* An open agent MR auto-binds to the single open ticket on its branch unless that ticket already follows another open MR
* (which only the Executor's report changes). A draft is an open MR: GitLab 11.7 marks it with `work_in_progress` and sends no `draft`.
* @returns whether the MR has ended.
*/
async function observeMr(ctx, mr) {
	const ended = mr.state === "merged" || mr.state === "closed";
	if (ended) closeMr(ctx, mr);
	else {
		const candidates = agentMr(mr, ctx.deployment) ? ctx.tickets.open().filter((ticket) => ticketBranch(ticket, mr.source_branch)) : [];
		const ticket = candidates.length === 1 ? candidates[0] : void 0;
		const reopened = ticket?.follows?.some((item) => item.thread === threadOf(mr.iid) && item.closed);
		if (ticket && (reopened || pullNumbers(ticket, true).every((number) => number === mr.iid))) claimMr(ctx, ticket.id, mr);
	}
	return ended;
}
function bind(ctx, ticketId, mr, own) {
	ctx.atomic(() => {
		ctx.tickets.bindThread(ticketId, {
			source: SOURCE,
			id: threadIdOf({
				kind: "mr",
				iid: mr.iid
			})
		}, own);
		ctx.threads.patch(threadOf(mr.iid), {
			iid: mr.iid,
			isMr: true,
			url: mr.web_url,
			mrAuthor: mr.author.username
		});
	});
}
/**
* Reports a merged or closed MR once to the open tickets that follow it, whose end the core decides.
* Their subscription to the MR stays so a later human note there resumes the ticket.
*/
function closeMr(ctx, mr) {
	if (!ctx.tickets.open().some((ticket) => followsOpen(ticket, mr.iid))) return;
	const merged = mr.state === "merged";
	const at = (merged ? mr.merged_at : mr.closed_at) ?? mr.updated_at ?? (/* @__PURE__ */ new Date()).toISOString();
	ctx.tickets.threadClosed({
		source: SOURCE,
		id: threadIdOf({
			kind: "mr",
			iid: mr.iid
		})
	}, merged ? "merged" : "closed", at);
}
/**
* Builds idempotent outbound notices for IM conversations when a ticket ends with its MR (selecting the last-closed MR it
* opened, else the last one it followed). The notice language follows the ticket's source request: Chinese when it contains
* Han characters and no kana, otherwise English. `url` gives the page GitLab named for an MR, which is linked when there is one.
*/
function mrEndNotices(ticket, request, url) {
	const outcome = ticket.ended?.outcome;
	const follows = (ticket.follows ?? []).filter((item) => item.closed && item.thread.startsWith(`gitlab:`) && pullNumber(item.thread) !== void 0);
	const latest = (items) => items.sort((a, b) => b.closed.at.localeCompare(a.closed.at))[0];
	const follow = latest(follows.filter((item) => item.own)) ?? latest(follows);
	if (outcome !== "merged" && outcome !== "closed" || !follow) return [];
	const iid = pullNumber(follow.thread);
	const page = url(iid);
	const name = page ? `[MR !${iid}](${page})` : `MR !${iid}`;
	const text = /\p{Script=Han}/u.test(request) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(request) ? outcome === "merged" ? `${name} 已合并。` : `${name} 已关闭，未合并。` : outcome === "merged" ? `${name} has merged.` : `${name} was closed without merging.`;
	return ticket.channels.filter((channel) => channel.source !== SOURCE).map((channel) => ({
		id: key("mr-terminal", String(iid), channel.source, JSON.stringify(channel.address), outcome),
		channel,
		text,
		kind: "notice",
		ticketId: ticket.id
	}));
}
/**
* The merge requests of a GitLab deployment, read from and noticed with the configured project.
* @throws when the deployment has no GitLab account.
*/
function gitlabPullHost(ctx) {
	const { login } = gitlabOf(ctx.deployment);
	return {
		agent: login,
		prepare: async (iid, signal) => {
			const mr = await readMr(ctx, iid, signal);
			return (ticketId) => claimMr(ctx, ticketId, mr);
		},
		endNotices: (ticket, request) => mrEndNotices(ticket, request, (iid) => {
			const url = ctx.threads.get(threadOf(iid))?.meta.url;
			return typeof url === "string" && url ? url : void 0;
		})
	};
}
//#endregion
export { readGitlab as a, NoteSchema as c, openedTrigger as d, pipelineTrigger as f, gitlabThreadContext as i, SOURCE as l, observeMr as n, readGitlabPath as o, threadIdOf as p, readMr as r, IssueSchema as s, gitlabPullHost as t, noteTrigger as u };
