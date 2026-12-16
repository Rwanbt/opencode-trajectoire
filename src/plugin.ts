/**
 * OpenCode V2 server plugin: listens to the session bus, keeps a trajectory per session and
 * serves it to the Rune panel over RPC. It never calls a model and adds nothing to the context.
 */
import { Plugin } from "@opencode/plugin";
import {
  debouncedDetailWriter,
  debouncedWriter,
  readDetails,
  readTraces,
  traceDirectory,
} from "./persist.js";
import { type StatsOutput, TrajectoireRpc } from "./rpc.js";
import { type BusEvent, promptText, TrajectoryStore, view } from "./trajectory.js";

export function toJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

export const TrajectoirePlugin = Plugin.define({
  id: "opencode-trajectoire.server",
  async setup(ctx) {
    const dir = traceDirectory();
    const writer = debouncedWriter(dir);
    const details = debouncedDetailWriter(dir);
    const store = new TrajectoryStore(
      (trace) => writer.schedule(trace),
      (id, map) => details.schedule(id, map),
    );
    for (const trace of readTraces(dir)) {
      store.load(trace);
      const kept = readDetails(dir, trace.sessionId);
      if (kept) store.loadFull(trace.sessionId, kept);
    }

    await ctx.tool.hook("execute.before", (event) => {
      store.setToolName(String(event.id), event.tool, String(event.sessionID));
    });

    await ctx.session.hook("prompt", (event) => {
      const text = promptText(event.prompt);
      if (text) store.prompt(String(event.sessionID), text);
    });

    const stats: StatsOutput = {
      loadedAt: Date.now(),
      events: 0,
      recorded: 0,
      sessions: store.traces.size,
      subscription: "open",
    };

    await ctx.rpc.register(TrajectoireRpc, {
      stats: async () => toJson({ ...stats, sessions: store.traces.size }),
      // OpenCode encodes RPC output as strict JSON, which rejects undefined fields.
      trace: async (input) => {
        const now = Date.now();
        const current = store.get(input.sessionID);
        const updated = Math.max(
          current?.updatedAt ?? 0,
          ...store.children(input.sessionID).map((c) => c.updatedAt),
        );
        if (current && input.since !== undefined && input.since >= updated)
          return { trace: null, now, version: updated, unchanged: true };
        return toJson({ trace: view(store, input.sessionID), now, version: updated });
      },
      detail: async (input) => toJson({ detail: store.fullDetail(input.sessionID, input.spanId) }),
    });

    const events = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: events.signal })) {
        stats.events++;
        stats.lastEvent = { type: String(event.type), at: Date.now() };
        // One malformed event or stored trace must never end the subscription.
        try {
          if (store.apply(event as unknown as BusEvent)) stats.recorded++;
        } catch (error) {
          stats.failures = (stats.failures ?? 0) + 1;
          stats.error = String((error as Error)?.message ?? error);
        }
      }
      stats.subscription = "closed";
    })().catch((error) => {
      stats.subscription = "failed";
      stats.error = String(error?.message ?? error);
      if (!events.signal.aborted)
        console.warn("[opencode-trajectoire] event subscription stopped", error);
    });

    return () => {
      events.abort();
      writer.flush();
      details.flush();
    };
  },
});

export default TrajectoirePlugin;
