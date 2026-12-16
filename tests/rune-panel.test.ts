import { describe, expect, it } from "vitest";
import { TrajectoryStore, view } from "../src/trajectory.js";
import { PARENT, replay, scenario, T0 } from "./fixtures/scenario.js";
import { findAll, mount, type Node, serialize, texts } from "./rune/harness.js";

function server(finished = true) {
  const store = new TrajectoryStore();
  replay(store, scenario({ finished }));
  return async (_method: string, input: unknown) => ({
    ok: true,
    json: {
      output: JSON.parse(
        JSON.stringify({
          trace: view(store, (input as { sessionID: string }).sessionID),
          now: T0 + 30_000,
        }),
      ),
    },
  });
}

async function mounted(options: Partial<Parameters<typeof mount>[0]> = {}) {
  const m = mount({ now: 5_000_000, rpc: server(), ...options });
  m.panel();
  await m.flush();
  return m;
}

const byKey = (root: Node | undefined, key: string) => findAll(root, (n) => n.props.key === key)[0];
const press = (n: Node | undefined) => {
  if (!n) throw new Error("node not found");
  (n.props.onPress as () => void)();
};
const ledgerKeys = (root: Node | undefined) =>
  findAll(root, (n) => String(n.props.key).startsWith("rec-")).map((n) =>
    String(n.props.key).slice(4),
  );

describe("Rune header button", () => {
  it("summarizes in words and opens the side panel", async () => {
    const m = await mounted();
    const button = findAll(m.header(), (n) => n.props.role === "button")[0];
    expect(texts(button)).toEqual(["✕", "Trace 5"]);
    expect(button.props.label).toBe("Trajectoire : 3 étapes, 5 outils, 21 s, 1 erreur");
    press(button);
    expect(m.toggles).toEqual([["main", { sessionId: PARENT, pane: "side" }]]);
  });
});

describe("Rune trajectory panel", () => {
  it("shows a status in words, not only colour", async () => {
    const t = texts((await mounted()).panel());
    expect(t.slice(0, 3)).toEqual(["✕", "21 s", "Terminé avec erreurs"]);
    expect(t).toContain(
      "build · claude-opus · 2 tours · 5 outils · 1 erreur · 43 k tokens · $0.083",
    );
  });

  it("groups the ledger by turn with the user prompt as heading", async () => {
    const p = (await mounted()).panel();
    expect(texts(byKey(p, "turn-1"))).toEqual([
      "▾",
      "Tour 1",
      "Le build casse, trouve pourquoi et corrige.",
      "✕ 1",
      "9 actions · 11 s",
    ]);
    expect(texts(byKey(p, "turn-2"))).toEqual([
      "▾",
      "Tour 2",
      "Merci, corrige les deux erreurs.",
      "2 actions · 1.1 s",
    ]);
    expect(byKey(p, "turn-1").props.label).toBe("Tour 1, 9 actions, 1 erreur, déplié");
  });

  it("lists records in order, nesting the subagent under its call, with request separators", async () => {
    const p = (await mounted()).panel();
    expect(ledgerKeys(p)).toEqual([
      "user:1800000000050:0",
      "think:m1:0",
      "c1",
      "perm:p1",
      "c2",
      "c3",
      "sub:ses_child",
      "c4",
      "text:m2:0",
      "user:1800000020000:11",
      "c5",
    ]);
    const t = texts(p);
    expect(t).toEqual(expect.arrayContaining(["REQUÊTE #1", "REQUÊTE #2", "REQUÊTE #3"]));
    expect(t.indexOf("REQUÊTE #1")).toBeLessThan(t.indexOf("REQUÊTE #2"));
    const bash = byKey(p, "rec-c2");
    expect(texts(bash)).toEqual(["OUTIL", "bash", "pnpm build", "tsc: 2 errors", "4.0 s", "✕"]);
    expect(bash.props.label).toBe("OUTIL bash, pnpm build, Erreur, 4.0 s");
    expect(byKey(p, "rec-sub:ses_child").children[0].props.w).toBe(14);
  });

  it("expands a subagent to show its own records", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "rec-sub:ses_child"));
    const keys = ledgerKeys(m.panel());
    expect(keys.slice(keys.indexOf("sub:ses_child"), keys.indexOf("sub:ses_child") + 2)).toEqual([
      "sub:ses_child",
      "k1c1",
    ]);
    expect(byKey(m.panel(), "rec-k1c1").children[0].props.w).toBe(28);
  });

  it("opens an inspector under the selected record with input, output and navigation", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "rec-c5"));
    const inspector = byKey(m.panel(), "inspector");
    const t = texts(inspector);
    expect(t.slice(0, 3)).toEqual(["OUTIL", "edit", "11 / 11"]);
    expect(t).toEqual(
      expect.arrayContaining([
        "Statut",
        "✓ Réussi",
        "Tour",
        "2",
        "Début",
        "+20 s",
        "Durée",
        "300 ms",
        "Entrée",
        "Sortie",
        "Edit applied.",
      ]),
    );
    expect(t).toContain('  "newString": "x: number"');
    const keys = ledgerKeys(m.panel());
    expect(keys.indexOf("c5")).toBe(keys.length - 1);
    press(byKey(m.panel(), "insp-prev"));
    expect(texts(byKey(m.panel(), "inspector")).slice(0, 2)).toEqual([
      "UTILISATEUR",
      "Merci, corrige les deux erreurs.",
    ]);
    expect(byKey(m.panel(), "insp-next").props.disabled).toBe(false);
    press(byKey(m.panel(), "insp-close"));
    expect(byKey(m.panel(), "inspector")).toBeUndefined();
  });

  it("shows the error first in the inspector of a failed call", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "rec-c2"));
    const t = texts(byKey(m.panel(), "inspector"));
    expect(t.indexOf("Erreur")).toBeLessThan(t.indexOf("Entrée"));
    expect(t).toContain("tsc: 2 errors");
  });

  it("filters the ledger and the overview", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "filter-errors"));
    expect(ledgerKeys(m.panel())).toEqual(["c2"]);
    expect(findAll(m.panel(), (n) => String(n.props.key).startsWith("ov-"))).toHaveLength(1);
    expect(byKey(m.panel(), "turn-2")).toBeUndefined();
    press(byKey(m.panel(), "filter-agents"));
    expect(ledgerKeys(m.panel())).toEqual(["c3", "sub:ses_child"]);
    press(byKey(m.panel(), "filter-tools"));
    expect(ledgerKeys(m.panel())).toEqual(["c1", "c2", "c3", "sub:ses_child", "c4", "c5"]);
    expect(byKey(m.panel(), "filter-tools").props.selected).toBe(true);
  });

  it("folds one turn, all turns, and unfolds when the overview selects into it", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "turn-1"));
    expect(ledgerKeys(m.panel())).toEqual(["user:1800000020000:11", "c5"]);
    press(byKey(m.panel(), "fold-turns"));
    expect(ledgerKeys(m.panel())).toEqual([]);
    expect(texts(byKey(m.panel(), "fold-turns"))).toEqual(["⊞ Tours"]);
    press(byKey(m.panel(), "ov-c2"));
    expect(ledgerKeys(m.panel())).toContain("c2");
    expect(byKey(m.panel(), "inspector")).toBeDefined();
  });

  it("sizes overview blocks equally or by recorded duration", async () => {
    const m = await mounted();
    const blocks = () => findAll(m.panel(), (n) => String(n.props.key).startsWith("ov-"));
    const equal = blocks().map((b) => b.props.w as number);
    expect(new Set(equal.map((w) => w.toFixed(6))).size).toBe(1);
    press(byKey(m.panel(), "duration-mode"));
    const real = Object.fromEntries(
      blocks().map((b) => [String(b.props.key).slice(3), b.props.w as number]),
    );
    expect(real.c2).toBeGreaterThan(real.c1 * 10);
    expect(
      blocks().reduce((a, b) => a + (b.props.w as number), 0) + blocks().length - 1,
    ).toBeCloseTo(408, 6);
  });

  it("labels every interactive element for assistive technologies", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "rec-c2"));
    const interactive = findAll(m.panel(), (n) => typeof n.props.onPress === "function");
    for (const n of interactive)
      expect(n.props.label ?? n.props.text, String(n.props.key)).toBeTruthy();
    for (const n of findAll(m.panel(), (n) => n.props.role === "button"))
      expect(n.props.focusable, String(n.props.key)).toBe(true);
    const tiny = findAll(m.panel(), (n) => n.t === "text" && (n.props.size as number) < 10);
    expect(tiny).toEqual([]);
  });

  it("polls every 2 s while running and every 15 s once idle", async () => {
    const running = await mounted({ rpc: server(false) });
    expect(texts(running.panel())).toContain("En cours");
    running.advance(1_999);
    running.panel();
    await running.flush();
    expect(running.calls).toHaveLength(1);
    running.advance(1);
    running.panel();
    await running.flush();
    expect(running.calls).toHaveLength(2);
    const idle = await mounted();
    idle.advance(14_999);
    idle.panel();
    await idle.flush();
    expect(idle.calls).toHaveLength(1);
  });

  it("explains an empty trajectory and an unavailable server plugin", async () => {
    const empty = await mounted({
      rpc: async () => ({ ok: true, json: { output: { trace: null, now: 1 } } }),
    });
    expect(texts(empty.panel())).toContain(
      "La trajectoire apparaît dès la prochaine action de l’IA dans cette session.",
    );
    const down = await mounted({ rpc: async () => ({ ok: false }) });
    expect(texts(down.panel()).join(" ")).toContain("Le plugin serveur ne répond pas");
  });

  for (const theme of ["dark", "light"] as const)
    for (const width of [440, 340])
      it(`matches the ${theme} ${width} px snapshot`, async () => {
        const m = await mounted({ theme });
        press(byKey(m.panel({ width }), "rec-c2"));
        await expect(serialize(m.panel({ width }))).toMatchFileSnapshot(
          `__snapshots__/panel-${theme}-${width}.txt`,
        );
      });
});
