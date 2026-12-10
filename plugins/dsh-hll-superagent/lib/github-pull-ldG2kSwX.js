import { H as key, O as githubOf, R as escapeRegExp, q as liveTicket, z as sameName } from "./poll-zGEZvReJ.js";
import { z } from "zod";
//#region src/sources/github-trigger.ts
/** Normalizes GitHub issues, pull requests, comments, reviews, and CI transitions into domain Triggers. */
const SOURCE = "github";
/** GitHub reply address: issue/PR conversation, or a review thread when `url` points at a discussion comment. */
const githubChannel = (number, url) => ({
	source: SOURCE,
	thread: `github:${number}`,
	address: {
		number: String(number),
		...url ? { url } : {}
	}
});
const githubPage = (repository, number, pr = false) => `https://github.com/${repository}/${pr ? "pull" : "issues"}/${number}`;
/** Parses a web or API URL for an Issue, PR, or review comment in `repository`; returns undefined for other URLs or repositories. */
function githubAddress(url, repository) {
	const match = /^https:\/\/(?:api\.github\.com\/repos|github\.com)\/([^/]+\/[^/]+)\/(issues|pulls?)\/(\d+)\/?(?:#discussion_r(\d+)|#[\w-]*)?$/i.exec(url);
	if (!match || !sameName(match[1], repository)) return void 0;
	return {
		number: Number(match[3]),
		pr: match[2].toLowerCase() !== "issues",
		...match[4] ? { discussion: Number(match[4]) } : {}
	};
}
/** GitHub returns a deleted account as `null` and displays it as `ghost`. */
const UserSchema = z.looseObject({
	login: z.string(),
	type: z.string().optional()
}).nullable().transform((user) => user ?? {
	login: "ghost",
	type: "User"
});
/**
* A GitHub comment or review; a review carries `state` and `commit_id`, and an inline review comment carries its file,
* line, diff hunk, and `in_reply_to_id` (the root comment ID of its review thread).
*/
const CommentSchema = z.looseObject({
	id: z.number(),
	body: z.string().nullish(),
	user: UserSchema,
	html_url: z.string().nullish(),
	created_at: z.string().nullish(),
	updated_at: z.string().nullish(),
	submitted_at: z.string().nullish(),
	state: z.string().nullish(),
	commit_id: z.string().nullish(),
	path: z.string().nullish(),
	line: z.number().nullish(),
	original_line: z.number().nullish(),
	diff_hunk: z.string().nullish(),
	in_reply_to_id: z.number().nullish()
});
/** An Issue as `issues/<number>` returns it; GitHub sets `pull_request` when the number is a pull request. */
const IssueSchema = CommentSchema.extend({
	number: z.number(),
	title: z.string(),
	state: z.string(),
	created_at: z.string(),
	html_url: z.string(),
	pull_request: z.looseObject({ url: z.string() }).nullish()
});
/**
* True when GitHub reports the account as a regular user rather than a bot or GitHub App.
* Review bots running under ordinary user accounts count as human here; the prompts identify which accounts are automated.
*/
const isHumanLogin = (user) => !/\[bot\]$/.test(user.login) && (!user.type || user.type === "User");
/** Formats an inline review comment's file:line and the trailing lines of its diff hunk, which GitHub ends at the commented line. */
function reviewPlace(comment) {
	const line = comment.line ?? comment.original_line;
	const hunk = (comment.diff_hunk ?? "").split("\n").slice(-3).join("\n");
	return [`${comment.path}${line != null ? `:${line}` : ""}`, hunk].filter(Boolean).join("\n");
}
function commentText(comment, kind) {
	return [
		kind === "review" && comment.state && comment.state !== "COMMENTED" ? `${comment.state} review of commit ${comment.commit_id ?? "unknown"}` : "",
		kind === "inline" && comment.path ? reviewPlace(comment) : "",
		comment.body ?? ""
	].filter(Boolean).join("\n\n");
}
const mentions = (text, login) => new RegExp(`(?:^|[^a-zA-Z0-9_@])@${escapeRegExp(login)}(?![a-zA-Z0-9_-])`, "i").test(text);
const author = (user, agent) => ({
	actor: {
		source: SOURCE,
		id: user.login
	},
	human: isHumanLogin(user) && !sameName(user.login, agent)
});
/** Builds a trigger for a comment or review; text is empty for a bodyless comment or a `COMMENTED` review without a body. */
function commentTrigger(comment, ref, kind, agent) {
	const at = comment.updated_at ?? comment.submitted_at ?? comment.created_at ?? (/* @__PURE__ */ new Date()).toISOString();
	const version = comment.updated_at ?? comment.submitted_at ?? "";
	return {
		id: key("github-comment", comment.html_url ?? `github:${ref.number}`, String(comment.id), version),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: String(ref.number)
		}],
		...author(comment.user, agent),
		at,
		text: commentText(comment, kind),
		...mentions(comment.body ?? "", agent) ? { addressed: "mention" } : {},
		channel: githubChannel(ref.number, comment.html_url ?? void 0),
		...comment.html_url ?? ref.url ? { url: comment.html_url ?? ref.url } : {},
		meta: {
			number: ref.number,
			isPr: ref.isPr,
			...ref.prAuthor ? { prAuthor: ref.prAuthor } : {},
			commentId: comment.id,
			kind,
			...comment.path ? {
				path: comment.path,
				line: comment.line ?? comment.original_line ?? null
			} : {},
			...comment.in_reply_to_id ? { inReplyTo: comment.in_reply_to_id } : {}
		}
	};
}
/**
* Builds the trigger for a newly opened Issue's title and body.
* The ID is the same as when Issue bodies were stored previously, so already-stored bodies are not ingested again.
*/
function issueTrigger(issue, agent) {
	const body = issue.body ?? "";
	return {
		id: key("github-issue", String(issue.number)),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: String(issue.number)
		}],
		...author(issue.user, agent),
		at: issue.created_at,
		text: `${issue.title}\n\n${body}`,
		...mentions(body, agent) ? { addressed: "mention" } : {},
		channel: githubChannel(issue.number, issue.html_url),
		url: issue.html_url,
		meta: {
			number: issue.number,
			isPr: false,
			kind: "issue"
		}
	};
}
/**
* Builds the trigger for a newly opened PR's title and description.
* PR and Issue numbers share one sequence in GitHub and never collide, so this reuses `issueTrigger`'s `github-issue` ID format.
*/
function pullTrigger(pull, agent) {
	return {
		...issueTrigger(pull, agent),
		meta: {
			number: pull.number,
			isPr: true,
			prAuthor: pull.user.login,
			kind: "pull"
		}
	};
}
/** Builds a trigger for a default-branch CI transition; default-branch CI has no person to reply to, so it has no `channel`. */
function branchCiTrigger(branch, sha, revision, summary, url) {
	return {
		id: key("github-ci", `branch:${branch}`, String(revision)),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: `ci:${branch}`
		}],
		actor: {
			source: SOURCE,
			id: ""
		},
		human: false,
		at: (/* @__PURE__ */ new Date()).toISOString(),
		text: summary,
		url,
		meta: {
			ci: true,
			branch,
			sha,
			revision
		}
	};
}
function ciTrigger(pr, revision, summary) {
	return {
		id: key("github-ci", String(pr.number), String(revision)),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: String(pr.number)
		}],
		actor: {
			source: SOURCE,
			id: ""
		},
		human: false,
		at: (/* @__PURE__ */ new Date()).toISOString(),
		text: summary,
		channel: githubChannel(pr.number),
		url: pr.html_url,
		meta: {
			number: pr.number,
			isPr: true,
			prAuthor: pr.user.login,
			ci: true,
			revision
		}
	};
}
//#endregion
//#region src/sources/pulls.ts
/** The number a pull request Thread key names, `github:<number>` or `gitlab:mr:<number>`; an Issue, a pipeline or another Source's Thread names none. */
function pullNumber(thread) {
	const digits = /^(?:github|gitlab:mr):(\d+)$/.exec(thread)?.[1];
	return digits === void 0 ? void 0 : Number(digits);
}
/** The numbers of the pull requests a Ticket follows, in the order it began to follow them; with `open`, only those still open. */
function pullNumbers(ticket, open = false) {
	return (ticket.follows ?? []).filter((item) => !open || !item.closed).flatMap((item) => pullNumber(item.thread) ?? []);
}
/** The Ticket's pull request: the latest one it follows that is open, else the latest that closed. */
function pullOf(ticket) {
	return pullNumbers(ticket, true).at(-1) ?? pullNumbers(ticket).at(-1);
}
//#endregion
//#region src/sources/github-pull.ts
/** Pull request binding, lifecycle observation, and terminal IM notification helpers, and the GitHub `PullHost` that offers them. */
const PullSchema = z.looseObject({
	title: z.string().optional(),
	state: z.string(),
	html_url: z.string(),
	user: UserSchema,
	body: z.string().nullish(),
	created_at: z.string().optional(),
	merged: z.boolean().optional(),
	merged_at: z.string().nullish(),
	closed_at: z.string().nullish(),
	auto_merge: z.unknown().optional(),
	head: z.looseObject({
		sha: z.string(),
		ref: z.string(),
		repo: z.looseObject({ full_name: z.string() }).nullish()
	})
});
const readPull = async (ctx, number, signal) => ({
	...await ctx.commands.withSignal(signal).api(PullSchema, `pulls/${number}`),
	number
});
/** True when the PR was opened by the agent account from a branch in the configured repository (not a fork). */
const agentPull = (pr, deployment) => sameName(pr.user.login, githubOf(deployment).login) && sameName(pr.head?.repo?.full_name ?? "", deployment.repository);
/** True when a branch belongs to the ticket: its last path segment is the ticket's short name, such as `agent/<name>`. */
const ticketBranch = (ticket, ref) => !!ticket.execution?.name && ref.split("/").at(-1) === ticket.execution.name;
const AUTO_MERGE_ON = {
	label: {
		zh: "自动合并",
		en: "Auto-merge"
	},
	value: {
		zh: "已开启",
		en: "on"
	}
};
/**
* Validates and binds an open PR to a ticket when the PR is either the ticket's origin PR or an agent-authored PR on the ticket's branch, enforcing that one PR binds to at most one open ticket.
* Returns an error message when binding is rejected, or undefined when the PR is bound or when the PR is not open (which is not an error).
*/
function claimPull(ctx, ticketId, pr) {
	const ticket = ctx.tickets.get(ticketId);
	if (!ticket || !liveTicket(ticket)) return "Ticket ended because its PR was closed";
	const source = ctx.triggers.get(ticket.origin.triggerId);
	const started = source?.source === "github" && source.meta.isPr === true && source.meta.number === pr.number;
	const opened = agentPull(pr, ctx.deployment) && ticketBranch(ticket, pr.head.ref);
	if (!started && !opened) {
		const { login } = githubOf(ctx.deployment);
		return `PR does not belong to this ticket: use the source PR or a PR by ${login} from a branch whose last path segment is DSH_HLL_SUPERAGENT_NAME; omit pr_number when no PR exists`;
	}
	const owner = ctx.tickets.open().find((item) => pullNumbers(item, true).includes(pr.number));
	if (owner && owner.id !== ticketId) return "PR already belongs to another active ticket";
	const follow = ticket.follows?.find((item) => item.thread === `${SOURCE}:${pr.number}`);
	if (pr.state === "open" && (!follow || follow.closed || opened && !follow.own)) bind(ctx, ticketId, pr, opened);
}
/**
* Reconciles a polled PR's open/merged/closed state and auto-merge fact with any bound or branch-matching ticket.
* An open agent PR auto-binds to the single open ticket on its branch unless that ticket already follows another open PR
* (which only the Executor's report changes).
* @returns whether the PR has ended.
*/
async function observePull(ctx, pr) {
	const ended = pr.state === "closed" || !!pr.merged;
	if (ended) closePull(ctx, pr);
	else {
		const candidates = agentPull(pr, ctx.deployment) ? ctx.tickets.open().filter((ticket) => ticketBranch(ticket, pr.head.ref)) : [];
		const ticket = candidates.length === 1 ? candidates[0] : void 0;
		const reopened = ticket?.follows?.some((item) => item.thread === `github:${pr.number}` && item.closed);
		if (ticket && (reopened || pullNumbers(ticket, true).every((number) => number === pr.number))) claimPull(ctx, ticket.id, pr);
	}
	ctx.threads.describe(`github:${pr.number}`, { facts: { autoMerge: !ended && pr.auto_merge != null ? AUTO_MERGE_ON : null } });
	return ended;
}
function bind(ctx, ticketId, pr, own) {
	ctx.atomic(() => {
		ctx.tickets.bindThread(ticketId, {
			source: SOURCE,
			id: String(pr.number)
		}, own);
		ctx.threads.patch(`github:${pr.number}`, {
			number: pr.number,
			isPr: true,
			url: pr.html_url,
			prAuthor: pr.user.login
		});
	});
}
/**
* Reports a merged or closed PR once to the open tickets that follow it, whose end the core decides.
* Their subscription to the PR stays so a later human comment there resumes the ticket.
*/
function closePull(ctx, pr) {
	if (!ctx.tickets.open().some((ticket) => pullNumbers(ticket, true).includes(pr.number))) return;
	const at = pr.merged_at ?? pr.closed_at ?? (/* @__PURE__ */ new Date()).toISOString();
	ctx.tickets.threadClosed({
		source: SOURCE,
		id: String(pr.number)
	}, pr.merged ? "merged" : "closed", at);
}
/**
* Builds idempotent outbound notices for IM conversations when a ticket ends with its PR (selecting the last-closed PR it
* opened, else the last one it followed). The notice language follows the ticket's source request: Chinese when it contains
* Han characters and no kana, otherwise English.
*/
function pullEndNotices(ticket, request, repository) {
	const outcome = ticket.ended?.outcome;
	const follows = (ticket.follows ?? []).filter((item) => item.closed && pullNumber(item.thread) !== void 0);
	const latest = (items) => items.sort((a, b) => b.closed.at.localeCompare(a.closed.at))[0];
	const follow = latest(follows.filter((item) => item.own)) ?? latest(follows);
	if (outcome !== "merged" && outcome !== "closed" || !follow) return [];
	const number = pullNumber(follow.thread);
	const url = githubPage(repository, number, true);
	const text = /\p{Script=Han}/u.test(request) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(request) ? outcome === "merged" ? `[PR #${number}](${url}) 已合并。` : `[PR #${number}](${url}) 已关闭，未合并。` : outcome === "merged" ? `[PR #${number}](${url}) has merged.` : `[PR #${number}](${url}) was closed without merging.`;
	return ticket.channels.filter((channel) => channel.source !== SOURCE).map((channel) => ({
		id: key("pr-terminal", String(number), channel.source, JSON.stringify(channel.address), outcome),
		channel,
		text,
		kind: "notice",
		ticketId: ticket.id
	}));
}
/**
* The pull requests of a GitHub deployment, read from and noticed with the configured repository.
* @throws when the deployment has no GitHub account.
*/
function githubPullHost(ctx) {
	const { login } = githubOf(ctx.deployment);
	return {
		agent: login,
		prepare: async (number, signal) => {
			const pr = await readPull(ctx, number, signal);
			return (ticketId) => claimPull(ctx, ticketId, pr);
		},
		endNotices: (ticket, request) => pullEndNotices(ticket, request, ctx.commands.repository)
	};
}
//#endregion
export { issueTrigger as _, pullNumber as a, CommentSchema as c, branchCiTrigger as d, ciTrigger as f, isHumanLogin as g, githubPage as h, ticketBranch as i, IssueSchema as l, githubAddress as m, observePull as n, pullNumbers as o, commentTrigger as p, readPull as r, pullOf as s, githubPullHost as t, SOURCE as u, pullTrigger as v, reviewPlace as y };
