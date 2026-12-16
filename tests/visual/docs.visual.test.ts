/**
 * Screenshots for the README, from the fictional scenario only (never real sessions).
 * DOCS=1 pnpm vitest run tests/visual/docs.visual.test.ts writes them to docs/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { describe, it } from "vitest";
import { TrajectoryStore, view } from "../../src/trajectory.js";
import { replay, scenario, T0 } from "../fixtures/scenario.js";
import { findAll, mount, toHtml } from "../rune/harness.js";
import { headlessShell } from "./chromium.js";

const executablePath = headlessShell();
const docs = join(import.meta.dirname, "..", "..", "docs");
const shots = [
  { name: "panel-dark", theme: "dark", width: 440, press: [] },
  { name: "panel-light", theme: "light", width: 440, press: [] },
  { name: "panel-inspector", theme: "dark", width: 440, press: ["rec-c2"] },
  { name: "panel-zoom", theme: "dark", width: 440, press: ["zoom-in"] },
  {
    name: "detail-dialog",
    theme: "dark",
    width: 640,
    press: ["rec-c2", "insp-open"],
    dialog: true,
  },
] as const;

describe.skipIf(!executablePath || !process.env.DOCS)("README screenshots", () => {
  it("renders the fictional session", async () => {
    const browser = await chromium.launch({ executablePath });
    mkdirSync(docs, { recursive: true });
    for (const shot of shots) {
      const store = new TrajectoryStore();
      replay(store, scenario({}));
      const m = mount({
        theme: shot.theme,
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
      m.panel({ width: shot.width });
      await m.flush();
      for (const key of shot.press) {
        const node =
          findAll(m.panel({ width: shot.width }), (n) => n.props.key === key)[0] ??
          findAll(m.dialog(), (n) => n.props.key === key)[0];
        (node.props.onPress as () => void)();
      }
      const root = "dialog" in shot ? m.dialog() : m.panel({ width: shot.width });
      const page = await browser.newPage({
        viewport: { width: shot.width, height: 900 },
        deviceScaleFactor: 2,
      });
      await page.setContent(toHtml(root, shot.theme, shot.width));
      writeFileSync(
        join(docs, `${shot.name}.png`),
        await page.locator("#root").screenshot({ animations: "disabled" }),
      );
      await page.close();
    }
    await browser.close();
  });
});
