import { describe, expect, it } from "vitest";
import {
  categorize,
  DETAIL,
  FULL,
  MAX_SPANS,
  preview,
  TrajectoryStore,
  view,
} from "../src/trajectory.js";

const ev = (type: string, created: number, data: Record<string, unknown>) => ({
  type,
  created,
  data,
});
const S = "ses_parent";

function run() {
  const store = new TrajectoryStore();
  const events = [
    ev("session.created", 0, { sessionID: S, title: "Fix", agent: "build" }),
    ev("session.execution.started", 1, { sessionID: S }),
    ev("session.step.started", 10, {
      sessionID: S,
      assistantMessageID: "m1",
      agent: "build",
      model: { id: "opus" },
      started: 10,
    }),
    ev("session.reasoning.started", 12, { sessionID: S, assistantMessageID: "m1", ordinal: 0 }),
    ev("session.reasoning.ended", 20, {
      sessionID: S,
      assistantMessageID: "m1",
      ordinal: 0,
      text: "think",
    }),
    ev("session.tool.input.started", 21, {
      sessionID: S,
      assistantMessageID: "m1",
      id: "c1",
      name: "bash",
    }),
    ev("session.tool.called", 22, {
      sessionID: S,
      assistantMessageID: "m1",
      id: "c1",
      input: { command: "ls -la" },
    }),
    ev("session.tool.success", 40, {
      sessionID: S,
      assistantMessageID: "m1",
      id: "c1",
      content: [],
    }),
    ev("session.tool.called", 41, {
      sessionID: S,
      assistantMessageID: "m1",
      id: "c2",
      input: { filePath: "/a" },
    }),
    ev("session.tool.failed", 45, {
      sessionID: S,
      assistantMessageID: "m1",
      id: "c2",
      error: { type: "x", message: "nope" },
    }),
    ev("session.step.ended", 50, {
      sessionID: S,
      assistantMessageID: "m1",
      finish: "tool-calls",
      cost: 0.5,
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 7, write: 1 } },
    }),
    ev("session.created", 51, {
      sessionID: "ses_child",
      parentID: S,
      agent: "explore",
      title: "scan",
    }),
    ev("session.step.ended", 60, {
      sessionID: "ses_child",
      assistantMessageID: "m9",
      cost: 0.1,
      tokens: { input: 3, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
    }),
    ev("session.execution.succeeded", 70, { sessionID: "ses_child" }),
    ev("session.execution.succeeded", 80, { sessionID: S }),
  ];
  for (const e of events) store.apply(e);
  return store;
}

describe("TrajectoryStore", () => {
  it("builds steps, tools, durations and totals", () => {
    const store = run();
    store.setToolName("c2", "read", S);
    const trace = store.get(S)!;
    expect(trace.status).toBe("idle");
    expect(trace.totals).toMatchObject({ steps: 1, tools: 2, errors: 1, cost: 0.5 });
    expect(trace.totals.tokens).toEqual({
      input: 100,
      output: 20,
      reasoning: 5,
      cacheRead: 7,
      cacheWrite: 1,
    });
    const bash = trace.spans.find((s) => s.id === "c1")!;
    expect(bash).toMatchObject({
      name: "bash",
      category: "shell",
      status: "ok",
      start: 22,
      end: 40,
      detail: "ls -la",
    });
    expect(trace.spans.find((s) => s.id === "c2")).toMatchObject({
      name: "read",
      category: "files",
      status: "error",
      error: "nope",
    });
    expect(trace.spans.find((s) => s.kind === "step")).toMatchObject({
      status: "ok",
      end: 50,
      cost: 0.5,
    });
  });

  it("links subagents to their parent", () => {
    const store = run();
    const sub = store.get(S)!.spans.find((s) => s.kind === "subagent")!;
    expect(sub).toMatchObject({
      name: "explore",
      status: "ok",
      end: 70,
      cost: 0.1,
      childSessionId: "ses_child",
    });
    expect(view(store, S)!.children.map((c) => c.sessionId)).toEqual(["ses_child"]);
  });

  it("bounds the number of spans", () => {
    const store = new TrajectoryStore();
    for (let i = 0; i < MAX_SPANS + 10; i++)
      store.apply(
        ev("session.text.ended", i, {
          sessionID: S,
          assistantMessageID: "m",
          ordinal: i,
          text: "x",
        }),
      );
    expect(store.get(S)!.spans).toHaveLength(MAX_SPANS);
    expect(store.get(S)!.dropped).toBe(10);
  });

  it("upgrades a trace saved by an older version before recording into it", () => {
    const store = new TrajectoryStore();
    const old = {
      version: 1,
      sessionId: S,
      status: "idle",
      start: 0,
      updatedAt: 5,
      spans: [
        { id: "a", kind: "tool", name: "read", category: "files", status: "ok", start: 1, end: 2 },
      ],
      dropped: 0,
      totals: {
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
        steps: 0,
        tools: 1,
        errors: 0,
      },
    };
    store.load(JSON.parse(JSON.stringify(old)));
    store.apply(ev("session.execution.started", 10, { sessionID: S }));
    store.apply(
      ev("session.tool.called", 11, { sessionID: S, assistantMessageID: "m", id: "b", input: {} }),
    );
    const trace = store.get(S)!;
    expect(trace.turns.map((x) => x.n)).toEqual([1, 2]);
    expect(trace.spans.map((x) => [x.id, x.turn])).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("ignores events without a session", () => {
    expect(new TrajectoryStore().apply({ type: "config.updated", data: {} })).toBeUndefined();
  });
});

describe("helpers", () => {
  it("categorizes tools like the Context panel", () => {
    expect(categorize("edit")).toBe("files");
    expect(categorize("task")).toBe("agents");
    expect(categorize("github_get_issue")).toBe("mcp");
  });
  it("keeps previews short and on one line", () => {
    expect(preview("a\n b".repeat(100), 20)).toHaveLength(20);
  });
});

describe("full detail", () => {
  it("keeps a bounded preview in the trace and the full text aside", () => {
    const kept: string[] = [];
    const store = new TrajectoryStore(undefined, (id) => kept.push(id));
    const long = "x".repeat(DETAIL * 3);
    store.apply(ev("session.created", 0, { sessionID: S, agent: "build" }));
    store.apply(ev("session.execution.started", 0, { sessionID: S }));
    store.apply(
      ev("session.tool.input.started", 1, {
        sessionID: S,
        assistantMessageID: "m",
        id: "c",
        name: "read",
      }),
    );
    store.apply(
      ev("session.tool.called", 2, {
        sessionID: S,
        assistantMessageID: "m",
        id: "c",
        input: { path: "a" },
      }),
    );
    store.apply(
      ev("session.tool.success", 3, {
        sessionID: S,
        assistantMessageID: "m",
        id: "c",
        content: [{ type: "text", text: long }],
      }),
    );
    const span = store.get(S)?.spans.find((x) => x.kind === "tool");
    expect(span?.truncated).toBe(true);
    expect(span?.output?.length).toBe(DETAIL);
    expect(store.fullDetail(S, span?.id ?? "")?.output).toBe(long);
    expect(store.fullDetail(S, "nope")).toBeNull();
    expect(kept).toEqual([S]);
  });

  it("bounds the full text too", () => {
    const store = new TrajectoryStore();
    store.apply(ev("session.created", 0, { sessionID: S, agent: "build" }));
    store.prompt(S, "y".repeat(FULL * 2), 1);
    const span = store.get(S)?.spans[0];
    expect(store.fullDetail(S, span?.id ?? "")?.input?.length).toBe(FULL);
  });
});
