import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/plugin.js";
import type { TraceOutput } from "../src/rpc.js";
import { PARENT, scenario, T0 } from "./fixtures/scenario.js";

type Hook = (event: Record<string, unknown>) => void;

/** A fake OpenCode plugin context: the bus replays the scenario, then waits for abort. */
function fakeContext(events: unknown[]) {
  const hooks = new Map<string, Hook>();
  let handlers: { trace: (input: { sessionID: string }) => Promise<TraceOutput> } | undefined;
  let drained!: () => void;
  const done = new Promise<void>((resolve) => {
    drained = resolve;
  });
  const ctx = {
    tool: { hook: async (name: string, fn: Hook) => void hooks.set(name, fn) },
    rpc: {
      register: async (_def: unknown, h: typeof handlers) => {
        handlers = h;
      },
    },
    event: {
      subscribe: ({ signal }: { signal: AbortSignal }) =>
        (async function* () {
          for (const event of events) yield event;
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
      cost: expect.closeTo(0.073, 9),
      steps: 2,
      tools: 4,
      errors: 1,
      tokens: { input: 26_000, output: 1_400, reasoning: 300, cacheRead: 20_000, cacheWrite: 0 },
    });
    expect(trace?.end).toBe(T0 + 11_100);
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

  it("returns null for an unknown session", async () => {
    const fake = fakeContext([]);
    await plugin.setup(fake.ctx as never);
    expect((await fake.rpc().trace({ sessionID: "nope" })).trace).toBeNull();
  });
});
