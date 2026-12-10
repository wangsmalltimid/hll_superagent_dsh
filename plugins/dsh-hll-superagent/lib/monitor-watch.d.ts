import { t as SourceKind } from "./kind-BfFOHEyS.js";
import { Context } from "@deepseek-ai/cordis";
//#region src/sources/monitor-watch.d.ts
declare const kind: SourceKind<{
  cli: string;
  env: string;
  appids: {
    appid: string;
  }[];
  severity: "" | "p0" | "p1" | "p2";
  watchAlarms: boolean;
  watchRecoveries: boolean;
  pollSeconds: number;
  failuresBeforeError: number;
}>;
declare const name = "dsh-hll-superagent-monitor";
declare const inject: string[];
declare function apply(ctx: Context): void;
//#endregion
export { apply, inject, kind, name };