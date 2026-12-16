/**
 * OpenCode V2 server plugin: listens to the session bus, keeps a trajectory per session and
 * serves it to the Rune panel over RPC. It never calls a model and adds nothing to the context.
 */
import { Plugin } from "@opencode/plugin";
import { debouncedWriter, readTraces, traceDirectory } from "./persist.js";
import { TrajectoireRpc } from "./rpc.js";
import { type BusEvent, promptText, TrajectoryStore, view } from "./trajectory.js";

export function toJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

export const TrajectoirePlugin = Plugin.define({
  id: "opencode-trajectoire.server",
  async setup(ctx) {
    const dir = traceDirectory();
    const writer = debouncedWriter(dir);
    const store = new TrajectoryStore((trace) => writer.schedule(trace));
    for (const trace of readTraces(dir)) store.load(trace);

    await ctx.tool.hook("execute.before", (event) => {
      store.setToolName(String(event.id), event.tool, String(event.sessionID));
    });

    await ctx.session.hook("prompt", (event) => {
      const text = promptText(event.prompt);
      if (text) store.prompt(String(event.sessionID), text);
    });

    await ctx.rpc.register(TrajectoireRpc, {
      // OpenCode encodes RPC output as strict JSON, which rejects undefined fields.
      trace: async (input) => toJson({ trace: view(store, input.sessionID), now: Date.now() }),
    });

    const events = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: events.signal })) {
        store.apply(event as unknown as BusEvent);
      }
    })().catch((error) => {
      if (!events.signal.aborted)
        console.warn("[opencode-trajectoire] event subscription stopped", error);
    });

    return () => {
      events.abort();
      writer.flush();
    };
  },
});

export default TrajectoirePlugin;
