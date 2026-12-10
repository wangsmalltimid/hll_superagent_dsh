import "./deployment-B3upfrJ-.js";
import { g as Tally, n as SourceContext, t as SourceKind } from "./kind-BfFOHEyS.js";
import { Context } from "@deepseek-ai/cordis";
import { z } from "zod";
//#region src/sources/gitlab-trigger.d.ts
/**
 * A merge request as `merge_requests/<iid>` returns it; `state` is `opened`, `merged`, `closed` or `locked`, and `source_project_id` is
 * null once the fork it came from is deleted. GitLab 11.7 marks a draft with `work_in_progress` and has no `draft`, whereas newer versions
 * send both.
 */
declare const MergeRequestSchema: z.ZodObject<{
  iid: z.ZodNumber;
  title: z.ZodString;
  description: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  state: z.ZodString;
  author: z.ZodObject<{
    username: z.ZodString;
  }, z.core.$loose>;
  created_at: z.ZodString;
  updated_at: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  closed_at: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  web_url: z.ZodString;
  source_branch: z.ZodString;
  target_branch: z.ZodString;
  source_project_id: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  target_project_id: z.ZodNumber;
  merged_at: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  work_in_progress: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
  draft: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
}, z.core.$loose>;
//#endregion
//#region src/sources/gitlab-mr.d.ts
type Mr = z.infer<typeof MergeRequestSchema>;
//#endregion
//#region src/sources/gitlab.d.ts
declare const GitlabConfigSchema: z.ZodObject<{
  project: z.ZodDefault<z.ZodString>;
  cli: z.ZodDefault<z.ZodString>;
  pollSeconds: z.ZodDefault<z.ZodNumber>;
  failuresBeforeError: z.ZodDefault<z.ZodNumber>;
  observeIssues: z.ZodDefault<z.ZodBoolean>;
  observeMergeRequests: z.ZodDefault<z.ZodBoolean>;
  observeNotes: z.ZodDefault<z.ZodBoolean>;
  observePipelines: z.ZodDefault<z.ZodBoolean>;
}, z.core.$strict>;
type GitlabConfig = z.infer<typeof GitlabConfigSchema>;
declare const gitlabKind: SourceKind<GitlabConfig>;
declare const name = "dsh-hll-superagent-gitlab";
declare const inject: string[];
declare function apply(ctx: Context): void;
interface Round {
  started: string;
  signal?: AbortSignal | undefined;
  merges: Map<number, Promise<Mr>>;
  read: Set<string>;
  failures: string[];
  dropped: string[];
  tally: Tally;
}
/** Polls the merge requests of open tickets, which ends a ticket whose merge request merged or closed, and binds the agent's merge request on a ticket's branch. */
declare function pollTicketMrs(ctx: SourceContext, signal?: AbortSignal, round?: Round): Promise<void>;
/** Polls subscribed Issue and merge request Threads not already read in this round; a deleted (410) one is still polled within the horizon (costing one read) and does not fail the round. */
declare function pollThreads(ctx: SourceContext, signal?: AbortSignal, round?: Round): Promise<void>;
/**
 * One polling round: the Todos of the agent, then the observed project streams and the default branch's pipeline, then the merge
 * requests of open tickets, then subscribed Threads. Each step and each Issue, merge request, or Thread fails independently so all
 * steps run before the round fails. Other read failures (including 404) fail the round toward the error threshold, whereas deleted
 * (410) Threads are recorded only on the thread and in health detail.
 */
declare function pollRound(ctx: SourceContext, signal?: AbortSignal): Promise<void>;
//#endregion
export { GitlabConfig, apply, gitlabKind, inject, name, pollRound, pollThreads, pollTicketMrs };