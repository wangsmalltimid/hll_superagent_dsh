import { c as health, r as pause } from "./poll-zGEZvReJ.js";
//#region src/sources/platform/cli.ts
/**
* Runs `program` with `args` and parses its stdout as JSON. Both CLIs print their result as JSON on stdout and every
* diagnostic on stderr, so output that does not parse means the CLI printed something else; the arguments stay out of the
* error, as they name services.
*/
async function runJson(commands, program, args) {
	const output = await commands.run(program, [...args]);
	try {
		return JSON.parse(output);
	} catch {
		throw new Error(`${program} printed no JSON`);
	}
}
//#endregion
//#region src/sources/platform/round.ts
const newRound = () => ({
	received: 0,
	failures: [],
	tally: { skipped: 0 }
});
/** The error a round raises once every target has been read, so that one failing target does not stop the others. */
const roundError = (round) => round.failures.length ? /* @__PURE__ */ new Error(`${round.failures.length} reads failed: ${round.failures.slice(0, 3).join("; ")}`) : void 0;
//#endregion
//#region src/sources/platform/supervise.ts
/** Health entry this kind reports through; its instance prefix is added by the registry. */
const entryOf = (kind) => kind.health[0] ?? kind.kind;
/** Enabled instances of one kind to poll; a kind whose schema cannot be read yet has none, and that must not fail the plugin. */
function instancesOf(ctx, kind) {
	try {
		return ctx.hllSuperagent.sources.instances().filter((instance) => instance.kind === kind && instance.enabled).map((instance) => instance.id);
	} catch {
		return [];
	}
}
/** The Source context of one instance, so its health entries are keyed by the instance id. */
function contextOf(ctx, kind, instance) {
	return ctx.hllSuperagent.context({
		kind: kind.kind,
		id: instance,
		health: kind.health
	});
}
/**
* Polls one instance: quiet while it is off or has nothing configured, and a round that keeps failing becomes that
* instance's error health once it has failed `failuresBeforeError` times in a row.
*
* Returns `fatal` when the runtime itself never became ready. That promise settles once and stays rejected, so a loop that
* ended there would fail identically on every retry; the supervisor keeps such an instance out of the rotation instead of
* restarting it every reconcile tick, and reports the reason once.
*/
async function watch(source, watched, instance, signal) {
	const entry = entryOf(watched.kind);
	try {
		await source.ready;
	} catch (error) {
		if (!signal.aborted) source.report(entry, {
			state: "error",
			detail: String(error)
		});
		return "fatal";
	}
	let failures = 0;
	while (!signal.aborted) {
		const config = source.config(instance);
		let seconds = config?.pollSeconds ?? 60;
		if (!config || !watched.ready(config)) {
			failures = 0;
			if (!signal.aborted) source.report(entry, health("paused", "sourceOff"));
		} else {
			seconds = config.pollSeconds;
			let round;
			try {
				round = await watched.poll(source, instance, config, signal);
			} catch (error) {
				if (signal.aborted) break;
				round = {
					received: 0,
					failures: [String(error)],
					tally: { skipped: 0 }
				};
			}
			const error = roundError(round);
			failures = error ? failures + 1 : 0;
			if (!signal.aborted) {
				if (error && failures >= config.failuresBeforeError) source.report(entry, health("error", "pollFailures", {
					count: String(failures),
					error: error.message
				}));
				else source.report(entry, {
					state: "ready",
					at: (/* @__PURE__ */ new Date()).toISOString(),
					detail: `${round.received} events; ${error ? `${failures} failed round(s), retried; ` : ""}next poll ≥ ${seconds}s`
				});
			}
		}
		await pause(seconds * 1e3, signal);
	}
	return "aborted";
}
/**
* How long the polling effect waits between two reads of the settings, for instances that were enabled, added or removed
* while the plugin stayed loaded. It is not a poll interval: each loop keeps its own `pollSeconds`.
*/
const RECONCILE_MS = 5e3;
/**
* Starts one loop per enabled instance and stops the loops whose instance went away, re-reading the settings on a timer
* rather than once when the plugin loads.
*
* `Settings.save` restarts the plugin only when a save changes a field setup reads. A Source enabled, configured or added
* afterwards therefore keeps the plugin — and this effect — loaded, so a set read only at load would leave that Source
* without a loop for the rest of the plugin's life. Re-reading the set costs one settings parse per interval, and a loop
* that is already running is left alone.
*
* A loop that ended `fatal` (the runtime never became ready) is not restarted: `source.ready` is settled for the life of
* the process, so every retry would fail the same way and overwrite the health detail with the same message on every tick.
* Such an instance is recorded in `dead` and left alone; it leaves that set when it is switched off and back on, so an
* operator who fixed the runtime by editing settings does get a fresh attempt.
*/
function supervise(ctx, watched, intervalMs = RECONCILE_MS) {
	const loops = /* @__PURE__ */ new Map();
	/** Instances whose loop cannot run in this process; cleared when the instance is disabled. */
	const dead = /* @__PURE__ */ new Set();
	const start = (instance) => {
		const controller = new AbortController();
		const source = contextOf(ctx, watched.kind, instance);
		const done = watch(source, watched, instance, controller.signal).catch((error) => {
			source.report(entryOf(watched.kind), {
				state: "error",
				detail: String(error)
			});
			return "fatal";
		}).then((outcome) => {
			loops.delete(instance);
			if (outcome === "fatal") dead.add(instance);
		});
		loops.set(instance, {
			stop: () => controller.abort(),
			done
		});
	};
	const reconcile = () => {
		const wanted = new Set(instancesOf(ctx, watched.kind.kind));
		for (const instance of [...dead]) if (!wanted.has(instance)) dead.delete(instance);
		for (const [instance, loop] of loops) if (!wanted.has(instance)) {
			loop.stop();
			loops.delete(instance);
		}
		for (const instance of wanted) if (!loops.has(instance) && !dead.has(instance)) start(instance);
	};
	reconcile();
	const timer = setInterval(reconcile, intervalMs);
	return async () => {
		clearInterval(timer);
		const running = [...loops.values()];
		loops.clear();
		for (const loop of running) loop.stop();
		await Promise.all(running.map((loop) => loop.done));
	};
}
//#endregion
export { newRound as n, runJson as r, supervise as t };
