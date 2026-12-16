/**
 * Pixel regression of the Rune panel: the render tree is laid out as HTML in a pinned headless
 * Chromium and compared with committed PNG baselines. UPDATE_VISUAL=1 rewrites the baselines.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pixelmatch from "pixelmatch";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TrajectoryStore, view } from "../../src/trajectory.js";
import { replay, scenario, T0 } from "../fixtures/scenario.js";
import { findAll, mount, toHtml } from "../rune/harness.js";
import { headlessShell } from "./chromium.js";

const baselines = join(import.meta.dirname, "baselines");
const output = join(import.meta.dirname, "..", "..", "test-results", "visual");

const executablePath = headlessShell();
let browser: Awaited<ReturnType<typeof chromium.launch>>;

beforeAll(async () => {
  if (executablePath)
    browser = await chromium.launch({
      executablePath,
      args: ["--font-render-hinting=none", "--disable-gpu"],
    });
});
afterAll(async () => browser?.close());

async function render(state: {
  finished?: boolean;
  theme: "dark" | "light";
  width: number;
  expand?: string;
  press?: readonly string[];
  dialog?: boolean;
}) {
  const store = new TrajectoryStore();
  replay(store, scenario({ finished: state.finished }));
  const m = mount({
    theme: state.theme,
    now: 5_000_000,
    rpc: async (_m, input) => ({
      ok: true,
      json: {
        output: {
          trace: view(store, (input as { sessionID: string }).sessionID),
          now: T0 + 30_000,
        },
      },
    }),
  });
  m.panel({ width: state.width });
  await m.flush();
  for (const key of state.press ?? []) {
    const node =
      findAll(m.panel({ width: state.width }), (n) => n.props.key === key)[0] ??
      findAll(m.dialog(), (n) => n.props.key === key)[0];
    (node.props.onPress as () => void)();
  }
  const page = await browser.newPage({
    viewport: { width: state.width, height: 900 },
    deviceScaleFactor: 1,
  });
  const root = state.dialog ? m.dialog() : m.panel({ width: state.width });
  await page.setContent(toHtml(root, state.theme, state.width));
  const png = await page.locator("#root").screenshot({ animations: "disabled" });
  await page.close();
  return png;
}

const cases = [
  { name: "dark-440", theme: "dark", width: 440 },
  { name: "light-440", theme: "light", width: 440 },
  { name: "dark-340", theme: "dark", width: 340 },
  { name: "dark-440-running", theme: "dark", width: 440, finished: false },
  { name: "dark-440-inspector", theme: "dark", width: 440, press: ["rec-c2"] },
  { name: "dark-440-subagent", theme: "dark", width: 440, press: ["rec-sub:ses_child", "turn-2"] },
  { name: "dark-440-errors", theme: "dark", width: 440, press: ["filter-errors"] },
  { name: "dark-440-sequence", theme: "dark", width: 440, press: ["duration-mode"] },
  { name: "dark-440-turn2", theme: "dark", width: 440, press: ["band-2"] },
  { name: "dark-440-zoom", theme: "dark", width: 440, press: ["zoom-in", "zoom-in", "rec-c2"] },
  {
    name: "dark-640-dialog",
    theme: "dark",
    width: 640,
    press: ["rec-c2", "insp-open", "dlg-tab-input"],
    dialog: true,
  },
] as const;

describe.skipIf(!executablePath)("Rune panel pixels", () => {
  for (const c of cases)
    it(c.name, async () => {
      const actual = await render(c);
      mkdirSync(output, { recursive: true });
      writeFileSync(join(output, `${c.name}.png`), actual);
      const file = join(baselines, `${c.name}.png`);
      if (process.env.UPDATE_VISUAL || !existsSync(file)) {
        mkdirSync(baselines, { recursive: true });
        writeFileSync(file, actual);
        return;
      }
      const a = PNG.sync.read(actual);
      const b = PNG.sync.read(readFileSync(file));
      expect([a.width, a.height]).toEqual([b.width, b.height]);
      const diff = new PNG({ width: a.width, height: a.height });
      const changed = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0.1 });
      if (changed) writeFileSync(join(output, `${c.name}.diff.png`), PNG.sync.write(diff));
      expect(changed).toBe(0);
    });
});
