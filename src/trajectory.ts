/**
 * Builds the trajectory of each session from OpenCode bus events: model steps, tool calls,
 * reasoning, permissions and subagents, with durations, tokens and cost. Pure and synchronous,
 * so the server plugin only feeds events and the tests replay recorded sequences.
 */

export type SpanKind =
  | "user"
  | "step"
  | "tool"
  | "reasoning"
  | "text"
  | "permission"
  | "skill"
  | "shell"
  | "subagent"
  | "compaction"
  | "retry";

export type SpanStatus = "running" | "ok" | "error" | "waiting";

export type Tokens = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
};

export type Span = {
  id: string;
  kind: SpanKind;
  name: string;
  category: string;
  status: SpanStatus;
  start: number;
  end?: number;
  detail?: string;
  error?: string;
  stepId?: string;
  childSessionId?: string;
  /** Tool call that started this subagent, so the panel nests it under the call. */
  parentSpanId?: string;
  turn: number;
  input?: string;
  /** The input or output was cut to DETAIL; the full text comes from `detail`. */
  truncated?: boolean;
  output?: string;
  tokens?: Tokens;
  cost?: number;
  /** First streamed token of a model step: splits waiting (TTFT) from generation. */
  firstToken?: number;
};

export type Trace = {
  version: 1;
  sessionId: string;
  parentId?: string;
  title?: string;
  agent?: string;
  model?: string;
  status: "idle" | "running" | "error";
  start: number;
  end?: number;
  updatedAt: number;
  spans: Span[];
  turns: Turn[];
  dropped: number;
  totals: { cost: number; tokens: Tokens; steps: number; tools: number; errors: number };
};

export type Turn = { n: number; start: number; end?: number; prompt?: string };

export type BusEvent = { type: string; created?: number; data?: Record<string, unknown> };

export const MAX_SPANS = 600;
const PREVIEW = 140;
/** Inputs and outputs kept for the inspector; long enough to read, bounded on disk. */
export const DETAIL = 4000;
/** Full inputs and outputs, kept beside the trace and served on demand. */
export const FULL = 200_000;
/** Full details kept per session; older ones fall back to the preview. */
export const MAX_FULL = 300;

export type FullDetail = { input?: string; output?: string; error?: string };

const FILE_TOOLS = new Set([
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "list",
  "patch",
  "multiedit",
  "apply_patch",
]);

/** Maps a tool name to a palette category shared with OpenCode's Context panel. */
export function categorize(tool: string): string {
  const name = tool.toLowerCase();
  if (FILE_TOOLS.has(name)) return "files";
  if (name === "bash" || name === "shell") return "shell";
  if (name === "task" || name === "subagent" || name === "agent") return "agents";
  if (name === "execute" || name === "search") return "codemode";
  if (name === "skill") return "skills";
  if (name.includes("_") || name.includes(".") || name.includes("/")) return "mcp";
  if (name === "webfetch" || name === "websearch") return "media";
  return "cm_catalog";
}

function zero(): Tokens {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
}

function tokensOf(value: unknown): Tokens | undefined {
  if (!value || typeof value !== "object") return undefined;
  const t = value as Record<string, unknown>;
  const cache = (t.cache ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    input: n(t.input),
    output: n(t.output),
    reasoning: n(t.reasoning),
    cacheRead: n(cache.read),
    cacheWrite: n(cache.write),
  };
}

function add(into: Tokens, t: Tokens) {
  into.input += t.input;
  into.output += t.output;
  into.reasoning += t.reasoning;
  into.cacheRead += t.cacheRead;
  into.cacheWrite += t.cacheWrite;
}

/** One line, bounded, so a trace never carries whole file contents or long prompts. */
export function preview(value: unknown, max = PREVIEW): string {
  let text: string;
  if (typeof value === "string") text = value;
  else if (Array.isArray(value) && value.every((v) => typeof v === "string"))
    text = value.join(", ");
  else {
    try {
      text = JSON.stringify(value) ?? "";
    } catch {
      text = String(value);
    }
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Multi-line text for the inspector: JSON is pretty-printed, everything is bounded. */
export function detail(value: unknown, max = DETAIL): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === "string") text = value;
  else if (Array.isArray(value) && value.every((v) => v && typeof v === "object" && "type" in v))
    text = value
      .map((part) =>
        part.type === "text"
          ? String(part.text ?? "")
          : `[${part.type}${part.name ? ` ${part.name}` : ""}]`,
      )
      .join("\n");
  else {
    try {
      text = JSON.stringify(value, null, 2) ?? "";
    } catch {
      text = String(value);
    }
  }
  text = text.trimEnd();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Text of a prompt, whatever its shape (string, parts, or { text }). */
export function promptText(prompt: unknown): string {
  if (typeof prompt === "string") return prompt;
  if (Array.isArray(prompt)) return prompt.map(promptText).filter(Boolean).join("\n");
  if (prompt && typeof prompt === "object") {
    const p = prompt as Record<string, unknown>;
    if (typeof p.text === "string") return p.text;
    for (const key of ["parts", "content", "items"])
      if (Array.isArray(p[key])) return promptText(p[key]);
  }
  return "";
}

/** The most telling argument of common tools, instead of the raw JSON input. */
export function summarizeInput(_tool: string, input: unknown): string {
  if (!input || typeof input !== "object") return preview(input);
  const i = input as Record<string, unknown>;
  const questions = Array.isArray(i.questions)
    ? (i.questions[0] as { question?: unknown })
    : undefined;
  const code = typeof i.code === "string" ? i.code.split("\n").find((l) => l.trim()) : undefined;
  const pick =
    i.command ??
    i.description ??
    i.filePath ??
    i.path ??
    i.pattern ??
    i.url ??
    i.query ??
    i.prompt ??
    questions?.question ??
    code;
  return preview(pick ?? input);
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export class TrajectoryStore {
  readonly traces = new Map<string, Trace>();
  /** Tool names arrive on input.started or the tool hook, before or after the call event. */
  private toolNames = new Map<string, string>();
  private openStep = new Map<string, string>();
  readonly full = new Map<string, Map<string, FullDetail>>();

  constructor(
    private readonly onChange?: (trace: Trace) => void,
    private readonly onFull?: (sessionId: string, details: Map<string, FullDetail>) => void,
  ) {}

  /** The bounded preview for the trace; the full text is kept aside when it is longer. */
  private capture(sessionId: string, spanId: string, field: keyof FullDetail, value: unknown) {
    const full = detail(value, FULL);
    if (full === undefined || full.length <= DETAIL) return full;
    const map = this.full.get(sessionId) ?? new Map<string, FullDetail>();
    this.full.set(sessionId, map);
    map.set(spanId, { ...map.get(spanId), [field]: full });
    while (map.size > MAX_FULL) map.delete(map.keys().next().value as string);
    this.onFull?.(sessionId, map);
    return `${full.slice(0, DETAIL - 1)}…`;
  }

  private captureInto(
    sessionId: string,
    span: Span | undefined,
    field: "input" | "output",
    value: unknown,
  ) {
    if (!span) return;
    const text = this.capture(sessionId, span.id, field, value);
    span[field] = text;
    if (text && text.length >= DETAIL && this.full.get(sessionId)?.get(span.id)?.[field])
      span.truncated = true;
  }

  /** Everything recorded for one span, untruncated when the full text was kept. */
  fullDetail(sessionId: string, spanId: string): FullDetail | null {
    const span = this.get(sessionId)?.spans.find((x) => x.id === spanId);
    if (!span) return null;
    const kept = this.full.get(sessionId)?.get(spanId) ?? {};
    return {
      input: kept.input ?? span.input,
      output: kept.output ?? span.output,
      error: kept.error ?? span.error,
    };
  }

  loadFull(sessionId: string, details: Record<string, FullDetail>) {
    if (!details || typeof details !== "object") return;
    this.full.set(sessionId, new Map(Object.entries(details).slice(-MAX_FULL)));
  }

  get(sessionId: string): Trace | undefined {
    return this.traces.get(sessionId);
  }

  /** Restores a saved trace, upgrading files written by earlier versions of the plugin. */
  load(trace: Trace) {
    if (trace?.version !== 1 || typeof trace.sessionId !== "string") return;
    if (!Array.isArray(trace.spans)) trace.spans = [];
    if (!Array.isArray(trace.turns) || !trace.turns.length)
      trace.turns = [
        {
          n: 1,
          start: trace.start,
          end: trace.status === "running" ? undefined : (trace.end ?? trace.updatedAt),
        },
      ];
    for (const span of trace.spans) span.turn ??= 1;
    trace.dropped ??= 0;
    this.traces.set(trace.sessionId, trace);
  }

  children(sessionId: string): Trace[] {
    return [...this.traces.values()].filter((t) => t.parentId === sessionId);
  }

  private trace(sessionId: string, at: number): Trace {
    let trace = this.traces.get(sessionId);
    if (!trace) {
      trace = {
        version: 1,
        sessionId,
        status: "idle",
        start: at,
        updatedAt: at,
        spans: [],
        turns: [],
        dropped: 0,
        totals: { cost: 0, tokens: zero(), steps: 0, tools: 0, errors: 0 },
      };
      this.traces.set(sessionId, trace);
    }
    return trace;
  }

  private push(trace: Trace, span: Omit<Span, "turn"> & { turn?: number }) {
    if (!trace.turns.length) trace.turns.push({ n: 1, start: span.start });
    trace.spans.push({ ...span, turn: span.turn ?? trace.turns[trace.turns.length - 1].n });
    if (trace.spans.length > MAX_SPANS) {
      const index = trace.spans.findIndex((s) => s.status !== "running");
      trace.spans.splice(index < 0 ? 0 : index, 1);
      trace.dropped++;
    }
  }

  private find(trace: Trace, id: string): Span | undefined {
    for (let i = trace.spans.length - 1; i >= 0; i--)
      if (trace.spans[i].id === id) return trace.spans[i];
    return undefined;
  }

  private close(span: Span | undefined, at: number, status: SpanStatus, error?: string) {
    if (!span || span.status === "ok" || span.status === "error") return;
    span.end = at;
    span.status = status;
    if (error) span.error = preview(error, 240);
  }

  private markFirstToken(trace: Trace, at: number) {
    const step = this.find(trace, this.openStep.get(trace.sessionId) ?? "");
    if (step && step.firstToken === undefined) step.firstToken = at;
  }

  setToolName(callId: string, name: string, sessionId?: string) {
    this.toolNames.set(callId, name);
    if (!sessionId) return;
    const span = this.traces.get(sessionId) && this.find(this.traces.get(sessionId)!, callId);
    if (span && span.kind === "tool") {
      span.name = name;
      span.category = categorize(name);
    }
  }

  /** A user prompt opens a turn; a prompt sent while the agent runs is steering in that turn. */
  prompt(sessionId: string, text: string, at = Date.now()): Trace {
    const trace = this.trace(sessionId, at);
    const last = trace.turns[trace.turns.length - 1];
    const fresh =
      last &&
      last.end === undefined &&
      !trace.spans.some((s) => s.turn === last.n && s.kind !== "step");
    if (fresh && !last.prompt) last.prompt = preview(text, 300);
    else if (!last || last.end !== undefined)
      trace.turns.push({ n: trace.turns.length + 1, start: at, prompt: preview(text, 300) });
    const userId = `user:${at}:${trace.spans.length}`;
    this.push(trace, {
      id: userId,
      kind: "user",
      name: "Utilisateur",
      category: "chat",
      status: "ok",
      start: at,
      end: at,
      detail: preview(text),
    });
    this.captureInto(trace.sessionId, this.find(trace, userId), "input", text);
    trace.updatedAt = at;
    this.onChange?.(trace);
    return trace;
  }

  apply(event: BusEvent): Trace | undefined {
    const d = event.data ?? {};
    const sessionId = str(d.sessionID);
    if (!sessionId) return undefined;
    const at = typeof event.created === "number" ? event.created : Date.now();
    const trace = this.trace(sessionId, at);
    const changed = this.reduce(trace, event.type, d, at);
    if (!changed) return undefined;
    trace.updatedAt = at;
    this.onChange?.(trace);
    return trace;
  }

  private reduce(trace: Trace, type: string, d: Record<string, unknown>, at: number): boolean {
    const sid = trace.sessionId;
    switch (type) {
      case "session.created": {
        trace.parentId = str(d.parentID);
        trace.title = str(d.title);
        trace.agent = str(d.agent);
        const model = d.model as { id?: string } | undefined;
        if (model?.id) trace.model = model.id;
        if (trace.parentId) {
          const parent = this.trace(trace.parentId, at);
          const call = [...parent.spans]
            .reverse()
            .find((s) => s.kind === "tool" && s.category === "agents" && s.status === "running");
          this.push(parent, {
            parentSpanId: call?.id,
            id: `sub:${sid}`,
            kind: "subagent",
            name: trace.agent ?? "subagent",
            category: "agents",
            status: "running",
            start: at,
            detail: trace.title,
            childSessionId: sid,
          });
        }
        return true;
      }
      case "session.renamed":
        trace.title = str(d.title) ?? trace.title;
        return true;
      case "session.execution.started": {
        trace.status = "running";
        trace.end = undefined;
        const last = trace.turns[trace.turns.length - 1];
        if (!last || last.end !== undefined)
          trace.turns.push({ n: trace.turns.length + 1, start: at });
        return true;
      }
      case "session.execution.succeeded":
      case "session.execution.interrupted":
      case "session.execution.failed":
      case "session.idle": {
        const failed = type === "session.execution.failed";
        trace.status = failed ? "error" : "idle";
        trace.end = at;
        const turn = trace.turns[trace.turns.length - 1];
        if (turn && turn.end === undefined) turn.end = at;
        for (const span of trace.spans)
          if (span.status === "running" || span.status === "waiting")
            this.close(
              span,
              at,
              failed ? "error" : "ok",
              failed ? "Exécution interrompue" : undefined,
            );
        if (trace.parentId) {
          const parent = this.traces.get(trace.parentId);
          if (parent) {
            const span = this.find(parent, `sub:${sid}`);
            if (span) {
              span.tokens = { ...trace.totals.tokens };
              span.cost = trace.totals.cost;
            }
            this.close(span, at, failed ? "error" : "ok");
            this.onChange?.(parent);
          }
        }
        return true;
      }
      case "session.step.started": {
        const id = `step:${String(d.assistantMessageID)}:${at}`;
        this.openStep.set(sid, id);
        const model = d.model as { id?: string } | undefined;
        if (model?.id) trace.model = model.id;
        if (str(d.agent)) trace.agent = str(d.agent);
        trace.status = "running";
        trace.totals.steps++;
        this.push(trace, {
          id,
          kind: "step",
          name: model?.id ?? "modèle",
          category: "chat",
          status: "running",
          start: typeof d.started === "number" ? d.started : at,
        });
        return true;
      }
      case "session.step.ended":
      case "session.step.failed": {
        const span = this.find(trace, this.openStep.get(sid) ?? "");
        const tokens = tokensOf(d.tokens);
        const cost = typeof d.cost === "number" ? d.cost : 0;
        if (tokens) add(trace.totals.tokens, tokens);
        trace.totals.cost += cost;
        if (span) {
          span.tokens = tokens;
          span.cost = cost;
          span.detail = str(d.finish);
        }
        const error = (d.error as { message?: string } | undefined)?.message;
        if (error) trace.totals.errors++;
        this.close(span, at, error ? "error" : "ok", error);
        this.openStep.delete(sid);
        return true;
      }
      case "session.usage.recorded": {
        const tokens = tokensOf(d.tokens);
        if (tokens) add(trace.totals.tokens, tokens);
        if (typeof d.cost === "number") trace.totals.cost += d.cost;
        return true;
      }
      case "session.tool.input.started": {
        this.markFirstToken(trace, at);
        const id = str(d.id);
        const name = str(d.name);
        if (id && name) this.toolNames.set(id, name);
        return false;
      }
      case "session.tool.called": {
        const id = str(d.id);
        if (!id || this.find(trace, id)) return false;
        const name = this.toolNames.get(id) ?? "outil";
        trace.totals.tools++;
        this.push(trace, {
          id,
          kind: "tool",
          name,
          category: categorize(name),
          status: "running",
          start: at,
          detail: summarizeInput(name, d.input),
          stepId: this.openStep.get(sid),
        });
        this.captureInto(sid, this.find(trace, id), "input", d.input);
        return true;
      }
      case "session.tool.success": {
        const span = this.find(trace, str(d.id) ?? "");
        this.captureInto(sid, span, "output", d.content);
        this.close(span, at, "ok");
        this.toolNames.delete(str(d.id) ?? "");
        return true;
      }
      case "session.tool.failed": {
        const span = this.find(trace, str(d.id) ?? "");
        this.captureInto(sid, span, "output", d.content);
        if (span && span.status !== "error") trace.totals.errors++;
        const message = (d.error as { message?: string } | undefined)?.message;
        this.close(span, at, "error", message);
        if (span && message && message.length > 240) {
          const map = this.full.get(sid) ?? new Map<string, FullDetail>();
          this.full.set(sid, map);
          map.set(span.id, { ...map.get(span.id), error: detail(message, FULL) });
          span.truncated = true;
          this.onFull?.(sid, map);
        }
        this.toolNames.delete(str(d.id) ?? "");
        return true;
      }
      case "session.reasoning.started":
        this.markFirstToken(trace, at);
        this.push(trace, {
          id: `think:${String(d.assistantMessageID)}:${String(d.ordinal ?? at)}`,
          kind: "reasoning",
          name: "Réflexion",
          category: "reasoning",
          status: "running",
          start: at,
          stepId: this.openStep.get(sid),
        });
        return true;
      case "session.reasoning.ended": {
        const span = this.find(
          trace,
          `think:${String(d.assistantMessageID)}:${String(d.ordinal ?? "")}`,
        );
        if (span) {
          span.detail = preview(d.text);
          this.captureInto(sid, span, "output", d.text);
        }
        this.close(span, at, "ok");
        return true;
      }
      case "session.text.started":
        this.markFirstToken(trace, at);
        return false;
      case "session.text.ended": {
        const textId = `text:${String(d.assistantMessageID)}:${String(d.ordinal ?? at)}`;
        this.push(trace, {
          id: textId,
          kind: "text",
          name: "Réponse",
          category: "chat",
          status: "ok",
          start: at,
          end: at,
          detail: preview(d.text),
          stepId: this.openStep.get(sid),
        });
        this.captureInto(sid, this.find(trace, textId), "output", d.text);
        return true;
      }
      case "session.skill.activated":
        this.push(trace, {
          id: `skill:${String(d.id)}:${at}`,
          kind: "skill",
          name: str(d.name) ?? "skill",
          category: "skills",
          status: "ok",
          start: at,
          end: at,
        });
        return true;
      case "session.shell.started":
        this.push(trace, {
          id: `shell:${String(d.id ?? at)}`,
          kind: "shell",
          name: "Shell",
          category: "shell",
          status: "running",
          start: at,
          detail: preview(d.command),
        });
        return true;
      case "session.shell.ended":
        this.close(this.find(trace, `shell:${String(d.id ?? "")}`), at, "ok");
        return true;
      case "permission.asked":
        this.push(trace, {
          id: `perm:${String(d.id ?? d.requestID ?? at)}`,
          kind: "permission",
          name: `Permission ${str(d.permission) ?? ""}`,
          category: "reserve",
          status: "waiting",
          start: at,
          detail: preview(d.resources ?? d.message ?? ""),
        });
        return true;
      case "permission.replied": {
        const span = this.find(trace, `perm:${String(d.requestID ?? "")}`);
        if (span) span.detail = (span.detail ? `${span.detail} · ` : "") + String(d.reply);
        this.close(span, at, d.reply === "reject" ? "error" : "ok");
        return true;
      }
      case "session.compaction.started":
        this.push(trace, {
          id: `compact:${at}`,
          kind: "compaction",
          name: "Compaction",
          category: "compaction",
          status: "running",
          start: at,
        });
        return true;
      case "session.compaction.ended":
      case "session.compaction.failed": {
        const span = [...trace.spans]
          .reverse()
          .find((s) => s.kind === "compaction" && s.status === "running");
        this.close(span, at, type.endsWith("failed") ? "error" : "ok");
        return true;
      }
      case "session.retry.scheduled":
        this.push(trace, {
          id: `retry:${at}`,
          kind: "retry",
          name: "Nouvel essai",
          category: "reserve",
          status: "ok",
          start: at,
          end: at,
          detail: preview((d.error as { message?: string } | undefined)?.message ?? ""),
        });
        return true;
      default:
        return false;
    }
  }
}

export type ChildTrace = Pick<
  Trace,
  "sessionId" | "title" | "agent" | "model" | "status" | "totals" | "start" | "end" | "spans"
>;
export type TraceView = Trace & { children: ChildTrace[] };

/** What the panel receives: the session's trace plus its subagents' records. */
export function view(store: TrajectoryStore, sessionId: string): TraceView | null {
  const trace = store.get(sessionId);
  if (!trace) return null;
  return {
    ...trace,
    children: store
      .children(sessionId)
      .map(({ sessionId, title, agent, model, status, totals, start, end, spans }) => ({
        sessionId,
        title,
        agent,
        model,
        status,
        totals,
        start,
        end,
        spans,
      })),
  };
}
