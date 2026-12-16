import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FullDetail, Trace } from "./trajectory.js";

/** One JSON file per session, so a restart keeps the trajectories already seen. */
export function traceDirectory(env = process.env): string {
  const base = env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return env.OPENCODE_TRAJECTOIRE_DIR || join(base, "opencode-trajectoire", "traces");
}

const safe = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");

export function writeTrace(dir: string, trace: Trace) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${safe(trace.sessionId)}.json`);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(trace), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Loads the most recent traces only, newest first by file content. */
export function readTraces(dir: string, limit = 200): Trace[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const traces: Trace[] = [];
  for (const name of names) {
    try {
      traces.push(JSON.parse(readFileSync(join(dir, name), "utf8")));
    } catch {}
  }
  return traces.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

/** Batches writes: a busy session emits many events per second. */
export function debouncedWriter(dir: string, delayMs = 1500) {
  const pending = new Map<string, Trace>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    for (const trace of pending.values()) {
      try {
        writeTrace(dir, trace);
      } catch (error) {
        console.warn("[opencode-trajectoire] write failed", error);
      }
    }
    pending.clear();
  };
  return {
    schedule(trace: Trace) {
      pending.set(trace.sessionId, trace);
      timer ??= setTimeout(flush, delayMs);
    },
    flush() {
      if (timer) clearTimeout(timer);
      flush();
    },
  };
}

/** Full inputs and outputs live in a sidecar file, so the trace itself stays small. */
export function detailPath(dir: string, sessionId: string) {
  return join(dir, `${safe(sessionId)}.detail`);
}

export function writeDetails(dir: string, sessionId: string, details: Map<string, FullDetail>) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = detailPath(dir, sessionId);
  writeFileSync(`${path}.tmp`, JSON.stringify(Object.fromEntries(details)), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export function readDetails(
  dir: string,
  sessionId: string,
): Record<string, FullDetail> | undefined {
  try {
    return JSON.parse(readFileSync(detailPath(dir, sessionId), "utf8"));
  } catch {
    return undefined;
  }
}

/** Batches sidecar writes per session. */
export function debouncedDetailWriter(dir: string, delayMs = 1500) {
  const pending = new Map<string, Map<string, FullDetail>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    for (const [id, details] of pending) {
      try {
        writeDetails(dir, id, details);
      } catch (error) {
        console.warn("[opencode-trajectoire] detail write failed", error);
      }
    }
    pending.clear();
  };
  return {
    schedule(sessionId: string, details: Map<string, FullDetail>) {
      pending.set(sessionId, details);
      timer ??= setTimeout(flush, delayMs);
    },
    flush() {
      if (timer) clearTimeout(timer);
      flush();
    },
  };
}
