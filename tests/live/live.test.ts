/**
 * Checks the installed plugin against the running OpenCode service (opt-in: LIVE=1).
 * It calls the real RPC for a real session, then renders that real trajectory through the
 * Rune panel into test-results/live/*.png.
 * LIVE_SESSION picks the session; LIVE_DIRECTORY its project directory.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { findAll, mount, toHtml } from "../rune/harness.js";
import { headlessShell } from "../visual/chromium.js";

const live = process.env.LIVE === "1";
const out = join(import.meta.dirname, "..", "..", "test-results", "live");

function service() {
  const file = join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
    "opencode",
    "service.json",
  );
  const svc = JSON.parse(readFileSync(file, "utf8")) as { url: string; password: string };
  return {
    url: svc.url,
    auth: `Basic ${Buffer.from(`opencode:${svc.password}`).toString("base64")}`,
  };
}

async function rpc(input: Record<string, unknown>) {
  const { url, auth } = service();
  const dir = encodeURIComponent(process.env.LIVE_DIRECTORY || process.cwd());
  const res = await fetch(
    `${url}/api/rpc/erwan.opencode-trajectoire/trace?location[directory]=${dir}`,
    {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: JSON.stringify({ input }),
    },
  );
  return { status: res.status, body: await res.json() };
}

describe.skipIf(!live)("live OpenCode service", () => {
  it("answers the trace RPC with strict JSON for a real session", async () => {
    const sessionID = process.env.LIVE_SESSION as string;
    expect(sessionID, "LIVE_SESSION").toBeTruthy();
    const first = await rpc({ sessionID });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.output.trace?.spans.length).toBeGreaterThan(0);
    const again = await rpc({ sessionID, since: first.body.output.version });
    expect(again.status).toBe(200);
    expect(typeof again.body.output.version).toBe("number");

    const output = first.body.output;
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "trace.json"), JSON.stringify(output, null, 2));
    const exe = headlessShell();
    if (!exe) return;
    const browser = await chromium.launch({ executablePath: exe });
    for (const [name, press] of [
      ["panel", []],
      ["inspector", ["first-record"]],
    ] as const) {
      const m = mount({
        now: Date.now(),
        session: { id: sessionID, serverId: "local", directory: "/" },
        rpc: async () => ({ ok: true, json: { output } }),
      });
      m.panel();
      await m.flush();
      if (press.length) {
        const row = findAll(m.panel(), (n) => String(n.props.key).startsWith("rec-"))[0];
        (row.props.onPress as () => void)();
      }
      const page = await browser.newPage({ viewport: { width: 440, height: 1200 } });
      await page.setContent(toHtml(m.panel(), "dark", 440));
      writeFileSync(join(out, `${name}.png`), await page.locator("#root").screenshot());
      writeFileSync(
        join(out, `${name}-top.png`),
        await page.screenshot({ clip: { x: 0, y: 0, width: 440, height: 760 } }),
      );
      await page.close();
    }
    await browser.close();
  });
});
