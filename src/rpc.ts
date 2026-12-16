/**
 * The RPC between the trajectory server plugin and the Rune panel. Imports from
 * \`@opencode/*\` stay type-only, so loading this file loads no OpenCode package.
 */
import type { Rpc } from "@opencode/plugin";
import type { TraceView } from "./trajectory.js";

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

export type TraceInput = { sessionID: string };
export type TraceOutput = { trace: TraceView | null; now: number };

export const TrajectoireRpc = {
  id: TRAJECTOIRE_RPC_ID,
  events: {},
  methods: {
    trace: {
      input: schema<TraceInput>((v) =>
        isObject(v) && typeof v.sessionID === "string" ? null : "expected sessionID string",
      ),
      output: schema<TraceOutput>((v) => (isObject(v) ? null : "output must be an object")),
    },
  },
} satisfies Rpc.PortableDefinition;
