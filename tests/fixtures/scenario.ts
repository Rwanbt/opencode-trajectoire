import type { BusEvent } from "../../src/trajectory.js";

/** A fixed session: two model steps, tools (one failing), a permission and a subagent. */
export const T0 = 1_800_000_000_000;
export const PARENT = "ses_parent";
export const CHILD = "ses_child";

const at = (ms: number) => T0 + ms;
const e = (type: string, ms: number, data: Record<string, unknown>): BusEvent => ({
  type,
  created: at(ms),
  data,
});
const tokens = (input: number, output: number, reasoning = 0, read = 0) => ({
  input,
  output,
  reasoning,
  cache: { read, write: 0 },
});

export function scenario(options: { finished?: boolean } = {}): BusEvent[] {
  const s = { sessionID: PARENT };
  const events = [
    e("session.created", 0, { ...s, title: "Corriger le build", agent: "build" }),
    e("session.execution.started", 100, s),
    e("session.step.started", 200, {
      ...s,
      assistantMessageID: "m1",
      agent: "build",
      model: { id: "claude-opus" },
      started: at(200),
    }),
    e("session.reasoning.started", 300, { ...s, assistantMessageID: "m1", ordinal: 0 }),
    e("session.reasoning.ended", 1_500, {
      ...s,
      assistantMessageID: "m1",
      ordinal: 0,
      text: "Lire la config puis lancer le build",
    }),
    e("session.tool.input.started", 1_600, {
      ...s,
      assistantMessageID: "m1",
      id: "c1",
      name: "read",
    }),
    e("session.tool.called", 1_700, {
      ...s,
      assistantMessageID: "m1",
      id: "c1",
      input: { filePath: "/repo/tsconfig.json" },
    }),
    e("session.tool.success", 1_900, { ...s, assistantMessageID: "m1", id: "c1", content: [] }),
    e("session.tool.input.started", 2_000, {
      ...s,
      assistantMessageID: "m1",
      id: "c2",
      name: "bash",
    }),
    e("permission.asked", 2_050, { ...s, id: "p1", permission: "bash", resources: ["pnpm build"] }),
    e("permission.replied", 3_000, { ...s, requestID: "p1", reply: "once" }),
    e("session.tool.called", 3_100, {
      ...s,
      assistantMessageID: "m1",
      id: "c2",
      input: { command: "pnpm build" },
    }),
    e("session.tool.failed", 7_100, {
      ...s,
      assistantMessageID: "m1",
      id: "c2",
      error: { type: "exit", message: "tsc: 2 errors" },
    }),
    e("session.step.ended", 7_200, {
      ...s,
      assistantMessageID: "m1",
      finish: "tool-calls",
      cost: 0.042,
      tokens: tokens(12_000, 800, 300, 9_000),
    }),
    e("session.step.started", 7_300, {
      ...s,
      assistantMessageID: "m2",
      agent: "build",
      model: { id: "claude-opus" },
      started: at(7_300),
    }),
    e("session.tool.input.started", 7_400, {
      ...s,
      assistantMessageID: "m2",
      id: "c3",
      name: "task",
    }),
    e("session.tool.called", 7_500, {
      ...s,
      assistantMessageID: "m2",
      id: "c3",
      input: { description: "Explorer les erreurs" },
    }),
    e("session.created", 7_600, {
      sessionID: CHILD,
      parentID: PARENT,
      agent: "explore",
      title: "Explorer les erreurs",
    }),
    e("session.execution.started", 7_650, { sessionID: CHILD }),
    e("session.step.started", 7_700, {
      sessionID: CHILD,
      assistantMessageID: "k1",
      agent: "explore",
      model: { id: "haiku" },
      started: at(7_700),
    }),
    e("session.tool.input.started", 7_800, {
      sessionID: CHILD,
      assistantMessageID: "k1",
      id: "k1c1",
      name: "grep",
    }),
    e("session.tool.called", 7_900, {
      sessionID: CHILD,
      assistantMessageID: "k1",
      id: "k1c1",
      input: { pattern: "TS2345" },
    }),
    e("session.tool.success", 8_400, {
      sessionID: CHILD,
      assistantMessageID: "k1",
      id: "k1c1",
      content: [],
    }),
    e("session.step.ended", 9_000, {
      sessionID: CHILD,
      assistantMessageID: "k1",
      finish: "stop",
      cost: 0.003,
      tokens: tokens(3_000, 200),
    }),
    e("session.execution.succeeded", 9_100, { sessionID: CHILD }),
    e("session.tool.success", 9_200, { ...s, assistantMessageID: "m2", id: "c3", content: [] }),
    e("session.tool.input.started", 9_300, {
      ...s,
      assistantMessageID: "m2",
      id: "c4",
      name: "github_get_issue",
    }),
    e("session.tool.called", 9_400, {
      ...s,
      assistantMessageID: "m2",
      id: "c4",
      input: { query: "build" },
    }),
  ];
  if (options.finished !== false)
    events.push(
      e("session.tool.success", 10_000, { ...s, assistantMessageID: "m2", id: "c4", content: [] }),
      e("session.text.ended", 10_500, {
        ...s,
        assistantMessageID: "m2",
        ordinal: 0,
        text: "Le build échoue sur deux erreurs de type.",
      }),
      e("session.step.ended", 11_000, {
        ...s,
        assistantMessageID: "m2",
        finish: "stop",
        cost: 0.031,
        tokens: tokens(14_000, 600, 0, 11_000),
      }),
      e("session.execution.succeeded", 11_100, s),
    );
  return events;
}
