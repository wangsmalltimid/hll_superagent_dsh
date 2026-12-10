import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
//#region src/company/runner.ts
/** Worker CLI relay: preserve CLI behavior, report only confirmed authentication failures to the local UI. */
const COMPANY_CLI_NAMES = [
	"lapi-cli",
	"lone-cli",
	"monitor-cli",
	"dms-cli"
];
function authenticationFailed(text) {
	if (/\bHTTP\s+401\b|\bunauthenticated\b|\bnot logged in\b|\btoken[_ -](?:expired|invalid)\b|登录(?:已?失效|已?过期)|未登录/i.test(text)) return true;
	try {
		const value = JSON.parse(text);
		return value.error?.code === 401 || value.error?.type === "authentication" || value.error?.type === "authorization" && value.error.subtype === "token_expired";
	} catch {
		return false;
	}
}
async function relay(argv) {
	const [origin, id, program, ...args] = argv;
	if (!origin || !id || !program || !COMPANY_CLI_NAMES.includes(id)) return 2;
	let url;
	try {
		url = new URL(origin);
	} catch {
		return 2;
	}
	if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password) return 2;
	return await new Promise((resolve) => {
		const child = spawn(program, args, {
			stdio: [
				"inherit",
				"pipe",
				"pipe"
			],
			env: process.env
		});
		let diagnostic = "";
		const collect = (data) => {
			if (diagnostic.length < 16384) diagnostic += data.toString().slice(0, 16384 - diagnostic.length);
		};
		child.stdout.on("data", (data) => {
			process.stdout.write(data);
			collect(data);
		});
		child.stderr.on("data", (data) => {
			process.stderr.write(data);
			collect(data);
		});
		const signals = ["SIGINT", "SIGTERM"];
		const forward = (signal) => {
			child.kill(signal);
		};
		const listeners = signals.map((signal) => {
			const run = () => forward(signal);
			process.on(signal, run);
			return [signal, run];
		});
		const cleanup = () => {
			for (const [signal, run] of listeners) process.off(signal, run);
		};
		child.on("error", () => {
			cleanup();
			resolve(127);
		});
		child.on("close", (code, signal) => {
			cleanup();
			const result = code ?? (signal === "SIGINT" ? 130 : 143);
			if (result === 0 || !authenticationFailed(diagnostic)) {
				resolve(result);
				return;
			}
			fetch(new URL("/hll-superagent/company/required", url), {
				method: "POST",
				headers: {
					"x-hll-superagent-request": "1",
					"content-type": "application/json"
				},
				body: JSON.stringify({ service: id }),
				signal: AbortSignal.timeout(2e3),
				redirect: "error"
			}).catch(() => {}).finally(() => resolve(result));
		});
	});
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) relay(process.argv.slice(2)).then((code) => {
	process.exitCode = code;
}).catch(() => {
	process.exitCode = 1;
});
//#endregion
export { COMPANY_CLI_NAMES, authenticationFailed, relay };
