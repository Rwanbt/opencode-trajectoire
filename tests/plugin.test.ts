import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/plugin.js";
import type { StatsOutput, TraceOutput } from "../src/rpc.js";
import { TrajectoryStore } from "../src/trajectory.js";
import { PARENT, scenario, T0 } from "./fixtures/scenario.js";

type Hook = (event: Record<string, unknown>) => void;

/** A fake OpenCode plugin context: the bus replays the scenario, then waits for abort. */
function fakeContext(events: unknown[]) {
  const hooks = new Map<string, Hook>();
  let handlers:
    | {
        trace: (input: { sessionID: string; since?: number }) => Promise<TraceOutput>;
        stats: (input: object) => Promise<StatsOutput>;
      }
    | undefined;
  let drained!: () => void;
  const done = new Promise<void>((resolve) => {
    drained = resolve;
  });
  const ctx = {
    tool: { hook: async (name: string, fn: Hook) => void hooks.set(name, fn) },
    session: { hook: async (name: string, fn: Hook) => void hooks.set(name, fn) },
    rpc: {
      register: async (_def: unknown, h: typeof handlers) => {
        handlers = h;
      },
    },
    event: {
      subscribe: ({ signal }: { signal: AbortSignal }) =>
        (async function* () {
          for (const event of events as Array<{
            type: string;
            created: number;
            data: Record<string, unknown>;
          }>) {
            if (event.type !== "test.prompt") {
              yield event;
              continue;
            }
            vi.setSystemTime(event.created);
            hooks.get("prompt")?.({
              sessionID: event.data.sessionID,
              prompt: { text: event.data.text },
            });
            vi.useRealTimers();
          }
          drained();
          await new Promise((resolve) => signal.addEventListener("abort", resolve));
        })(),
    },
  };
  return { ctx, hooks, done, rpc: () => handlers! };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "trajectoire-"));
  process.env.OPENCODE_TRAJECTOIRE_DIR = dir;
});
afterEach(() => {
  delete process.env.OPENCODE_TRAJECTOIRE_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe("server plugin", () => {
  it("serves the trajectory built from the bus over RPC", async () => {
    const fake = fakeContext(scenario());
    const dispose = await plugin.setup(fake.ctx as never);
    await fake.done;
    const { trace } = await fake.rpc().trace({ sessionID: PARENT });
    expect(trace).not.toBeNull();
    expect(trace?.totals).toEqual({
      cost: expect.closeTo(0.083, 9),
      steps: 3,
      tools: 5,
      errors: 1,
      tokens: { input: 41_000, output: 1_500, reasoning: 300, cacheRead: 34_000, cacheWrite: 0 },
    });
    expect(trace?.end).toBe(T0 + 21_100);
    expect(trace?.turns).toEqual([
      {
        n: 1,
        start: T0 + 50,
        end: T0 + 11_100,
        prompt: "Le build casse, trouve pourquoi et corrige.",
      },
      { n: 2, start: T0 + 20_000, end: T0 + 21_100, prompt: "Merci, corrige les deux erreurs." },
    ]);
    const edit = trace?.spans.find((s) => s.id === "c5");
    expect(edit).toMatchObject({ turn: 2, output: "Edit applied." });
    expect(edit?.input).toContain('"newString": "x: number"');
    expect(trace?.spans.find((s) => s.kind === "subagent")?.parentSpanId).toBe("c3");
    expect(trace?.children[0].spans.map((s) => s.name)).toEqual(["haiku", "grep"]);
    expect(trace?.children.map((c) => [c.agent, c.status, c.totals.tools])).toEqual([
      ["explore", "idle", 1],
    ]);
    expect(
      trace?.spans.map((s) => [
        s.kind,
        s.name,
        s.category,
        s.status,
        s.start - T0,
        (s.end ?? 0) - T0,
      ]),
    ).toMatchSnapshot();
    if (typeof dispose === "function") dispose();
  });

  it("returns strict JSON with no undefined field, as OpenCode requires", async () => {
    const fake = fakeContext(scenario());
    await plugin.setup(fake.ctx as never);
    await fake.done;
    const output = await fake.rpc().trace({ sessionID: PARENT });
    const walk = (v: unknown): boolean =>
      v === undefined
        ? false
        : Array.isArray(v)
          ? v.every(walk)
          : typeof v === "object" && v !== null
            ? Object.values(v).every(walk)
            : true;
    expect(walk(output)).toBe(true);
    expect(JSON.parse(JSON.stringify(output))).toEqual(output);
  });

  it("names a tool from the execute.before hook", async () => {
    const events = scenario().filter((e) => e.type !== "session.tool.input.started");
    const fake = fakeContext(events);
    await plugin.setup(fake.ctx as never);
    await fake.done;
    fake.hooks.get("execute.before")?.({ id: "c2", tool: "bash", sessionID: PARENT });
    const { trace } = await fake.rpc().trace({ sessionID: PARENT });
    expect(trace?.spans.find((s) => s.id === "c2")).toMatchObject({
      name: "bash",
      category: "shell",
    });
  });

  it("persists traces on dispose and reloads them on the next start", async () => {
    const first = fakeContext(scenario());
    const dispose = await plugin.setup(first.ctx as never);
    await first.done;
    if (typeof dispose === "function") dispose();
    expect(readdirSync(dir).sort()).toEqual(["ses_child.json", "ses_parent.json"]);

    const second = fakeContext([]);
    await plugin.setup(second.ctx as never);
    await second.done;
    const before = await first.rpc().trace({ sessionID: PARENT });
    const after = await second.rpc().trace({ sessionID: PARENT });
    expect(after.trace).toEqual(before.trace);
  });

  it("serves the full detail of a record, and null for an unknown one", async () => {
    const { ctx, done, rpc } = fakeContext(scenario());
    await plugin.setup(ctx as never);
    await done;
    const { trace } = await rpc().trace({ sessionID: PARENT });
    const span = trace?.spans.find((s: { id: string }) => s.id === "c2");
    const out = await rpc().detail({ sessionID: PARENT, spanId: "c2" });
    expect(out.detail?.input).toBe(span?.input);
    expect(await rpc().detail({ sessionID: PARENT, spanId: "nope" })).toEqual({ detail: null });
  });

  it("keeps listening after an event that throws, and reports it in stats", async () => {
    const events = [
      { type: "session.created", created: 1, data: { sessionID: PARENT } },
      ...scenario(),
    ];
    const fake = fakeContext(events);
    const original = TrajectoryStore.prototype.apply;
    let thrown = false;
    TrajectoryStore.prototype.apply = function (event) {
      if (!thrown) {
        thrown = true;
        throw new Error("boom");
      }
      return original.call(this, event);
    };
    try {
      await plugin.setup(fake.ctx as never);
      await fake.done;
    } finally {
      TrajectoryStore.prototype.apply = original;
    }
    const stats = await fake.rpc().stats({});
    expect(stats).toMatchObject({ failures: 1, error: "boom", subscription: "open" });
    expect((await fake.rpc().trace({ sessionID: PARENT })).trace?.totals.tools).toBe(5);
  });

  it("answers unchanged while nothing new was recorded", async () => {
    const fake = fakeContext(scenario());
    await plugin.setup(fake.ctx as never);
    await fake.done;
    const first = await fake.rpc().trace({ sessionID: PARENT });
    expect(first.version).toBe(T0 + 21_100);
    expect(await fake.rpc().trace({ sessionID: PARENT, since: first.version })).toMatchObject({
      trace: null,
      unchanged: true,
    });
    expect(
      (await fake.rpc().trace({ sessionID: PARENT, since: first.version - 1 })).trace,
    ).not.toBeNull();
  });

  it("returns null for an unknown session", async () => {
    const fake = fakeContext([]);
    await plugin.setup(fake.ctx as never);
    expect((await fake.rpc().trace({ sessionID: "nope" })).trace).toBeNull();
  });
});
