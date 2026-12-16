/**
 * The RPC between the trajectory server plugin and the Rune panel. Imports from
 * \`@opencode/*\` stay type-only, so loading this file loads no OpenCode package.
 */
import type { Rpc } from "@opencode/plugin";
import type { FullDetail, TraceView } from "./trajectory.js";

export const TRAJECTOIRE_RPC_ID = "erwan.opencode-trajectoire";

type StandardValueSchema = Extract<Rpc.PortableValueSchema, { "~standard": unknown }>;
type Schema<T> = StandardValueSchema & { "~standard": { types?: { input: T; output: T } } };

function schema<T>(check: (value: unknown) => string | null): Schema<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "opencode-trajectoire",
      validate: (value) => {
        const issue = check(value);
        return issue ? { issues: [{ message: issue }] } : { value: value as T };
      },
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `since` is the updatedAt the client already has; an unchanged trace is not sent again. */
export type TraceInput = { sessionID: string; since?: number };
export type TraceOutput = {
  trace: TraceView | null;
  now: number;
  /** Latest update of the trace or its subagents; pass it back as `since`. */
  version: number;
  unchanged?: boolean;
};

export type DetailInput = { sessionID: string; spanId: string };
export type DetailOutput = { detail: FullDetail | null };

/** Health of the server plugin, to tell "not loaded" from "loaded but deaf". */
export type StatsOutput = {
  loadedAt: number;
  events: number;
  recorded: number;
  lastEvent?: { type: string; at: number };
  sessions: number;
  subscription: "open" | "closed" | "failed";
  failures?: number;
  error?: string;
};

export const TrajectoireRpc = {
  id: TRAJECTOIRE_RPC_ID,
  events: {},
  methods: {
    stats: {
      input: schema<Record<string, never>>((v) => (isObject(v) ? null : "input must be an object")),
      output: schema<StatsOutput>((v) => (isObject(v) ? null : "output must be an object")),
    },
    detail: {
      input: schema<DetailInput>((v) =>
        !isObject(v) || typeof v.sessionID !== "string" || typeof v.spanId !== "string"
          ? "expected sessionID and spanId strings"
          : null,
      ),
      output: schema<DetailOutput>((v) => (isObject(v) ? null : "output must be an object")),
    },
    trace: {
      input: schema<TraceInput>((v) =>
        !isObject(v) || typeof v.sessionID !== "string"
          ? "expected sessionID string"
          : v.since !== undefined && typeof v.since !== "number"
            ? "since must be a number"
            : null,
      ),
      output: schema<TraceOutput>((v) => (isObject(v) ? null : "output must be an object")),
    },
  },
} satisfies Rpc.PortableDefinition;
