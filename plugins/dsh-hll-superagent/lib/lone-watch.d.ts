import { t as SourceKind } from "./kind-BfFOHEyS.js";
import { Context } from "@deepseek-ai/cordis";
//#region src/sources/lone-watch.d.ts
declare const kind: SourceKind<{
  cli: string;
  env: "cn-prd" | "cn-stg" | "cn-pre" | "sg-stg" | "sg-pre" | "sg-prd" | "ud-prd" | "br-prd" | "de-prd" | "us-prd" | "xl-stg" | "xl-pre" | "xl-prd" | "dev-stg";
  services: {
    appid: string;
    relType: "1" | "2";
  }[];
  apollo: {
    appid: string;
    namespace: string;
    cluster: string;
  }[];
  namespacePresets: string;
  clusterPresets: string;
  watchRelease: boolean;
  watchApollo: boolean;
  watchBuild: boolean;
  pollSeconds: number;
  failuresBeforeError: number;
}>;
declare const name = "dsh-hll-superagent-lone";
declare const inject: string[];
declare function apply(ctx: Context): void;
//#endregion
export { apply, inject, kind, name };