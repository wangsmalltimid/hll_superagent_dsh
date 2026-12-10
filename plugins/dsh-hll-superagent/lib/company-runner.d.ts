//#region src/company/runner.d.ts
declare const COMPANY_CLI_NAMES: readonly ["lapi-cli", "lone-cli", "monitor-cli", "dms-cli"];
declare function authenticationFailed(text: string): boolean;
declare function relay(argv: string[]): Promise<number>;
//#endregion
export { COMPANY_CLI_NAMES, authenticationFailed, relay };