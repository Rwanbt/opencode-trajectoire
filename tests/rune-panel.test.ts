import { describe, expect, it } from "vitest";
import { TrajectoryStore, view } from "../src/trajectory.js";
import { PARENT, replay, scenario, T0 } from "./fixtures/scenario.js";
import { findAll, mount, type Node, serialize, texts } from "./rune/harness.js";

function server(finished = true) {
  const store = new TrajectoryStore();
  replay(store, scenario({ finished }));
  const version = store.get(PARENT)?.updatedAt ?? 0;
  return async (_method: string, input: unknown) => {
    const { sessionID, since } = input as { sessionID: string; since?: number };
    if (since !== undefined && since >= version)
      return {
        ok: true,
        json: { output: { trace: null, now: T0 + 30_000, version, unchanged: true } },
      };
    return {
      ok: true,
      json: {
        output: JSON.parse(
          JSON.stringify({ trace: view(store, sessionID), now: T0 + 30_000, version }),
        ),
      },
    };
  };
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

  it("filters the ledger and the frieze", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "filter-errors"));
    expect(ledgerKeys(m.panel())).toEqual(["c2"]);
    expect(byKey(m.panel(), "fr-c2")).toBeDefined();
    expect(byKey(m.panel(), "fr-c1")).toBeUndefined();
    expect(byKey(m.panel(), "turn-2")).toBeUndefined();
    press(byKey(m.panel(), "filter-agents"));
    expect(ledgerKeys(m.panel())).toEqual(["c3", "sub:ses_child"]);
    press(byKey(m.panel(), "filter-tools"));
    expect(ledgerKeys(m.panel())).toEqual(["c1", "c2", "c3", "sub:ses_child", "c4", "c5"]);
    expect(byKey(m.panel(), "filter-tools").props.selected).toBe(true);
  });

  it("folds turns, and unfolds the turn of a bar clicked in the frieze", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "turn-1"));
    expect(ledgerKeys(m.panel())).toEqual(["user:1800000020000:11", "c5"]);
    press(byKey(m.panel(), "fold-turns"));
    expect(ledgerKeys(m.panel())).toEqual([]);
    expect(texts(byKey(m.panel(), "fold-turns"))).toEqual(["⊞ Tours"]);
    press(byKey(m.panel(), "fr-c2"));
    expect(ledgerKeys(m.panel())).toContain("c2");
    expect(texts(byKey(m.panel(), "inspector")).slice(0, 2)).toEqual(["OUTIL", "bash"]);
  });

  it("draws the frieze as three named lanes with bars at their real time", async () => {
    const m = await mounted();
    const frise = byKey(m.panel(), "frise");
    expect(texts(frise).slice(0, 2)).toEqual(["Tours", "Tour 1"]);
    expect(texts(frise)).toEqual(
      expect.arrayContaining(["Entrée", "Modèle", "Outils", "0 s", "pauses compressées", "21 s"]),
    );
    const w = (key: string) => byKey(m.panel(), key).props.w as number;
    expect(w("fr-c2") / w("fr-c1")).toBeCloseTo(4_000 / 200, 0);
    expect(byKey(m.panel(), "fr-c2").props.fill).toBe("#e06c75ff");
    expect(byKey(m.panel(), "fr-c2").props.label).toBe("OUTIL bash · 4.0 s · Erreur");
  });

  it("compresses the idle pause between turns", async () => {
    const m = await mounted();
    const band1 = byKey(m.panel(), "band-1");
    const band2 = byKey(m.panel(), "band-2");
    // Turn 2 starts 8.9 s after turn 1 ends; uncompressed it would sit ~40% further right.
    expect(band2.props.w as number).toBeGreaterThan(14);
    expect((band1.props.w as number) + (band2.props.w as number)).toBeGreaterThan(300);
  });

  it("splits a model request into wait and generation, like DeepSeek's TTFT", async () => {
    const step = byKey((await mounted()).panel(), "fr-step:m1:1800000000200");
    expect(step.t).toBe("row");
    const [wait, gen] = step.children.map((c) => c.props.w as number);
    expect(wait / (wait + gen)).toBeCloseTo(100 / 7_000, 2);
    expect(step.props.help).toContain("1er token après 100 ms");
  });

  it("isolates a turn from its band and restores all turns", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "band-2"));
    expect(ledgerKeys(m.panel())).toEqual(["user:1800000020000:11", "c5"]);
    expect(byKey(m.panel(), "fr-c1").props.fill).not.toBe(byKey(m.panel(), "fr-c5").props.fill);
    press(byKey(m.panel(), "band-2"));
    expect(ledgerKeys(m.panel())).toHaveLength(11);
  });

  it("switches the frieze to a sequence of equal columns", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "duration-mode"));
    expect(byKey(m.panel(), "fr-c2").props.w).toBe(byKey(m.panel(), "fr-c1").props.w);
    expect(texts(byKey(m.panel(), "frise"))).toContain("ordre des actions");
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

  it("updates by itself: a cheap read every 1.5 s, sending only what changed", async () => {
    const m = await mounted();
    expect(m.calls).toEqual([{ method: "trace", input: { sessionID: PARENT } }]);
    m.advance(1_499);
    m.panel();
    await m.flush();
    expect(m.calls).toHaveLength(1);
    m.advance(1);
    m.panel();
    await m.flush();
    expect(m.calls[1].input).toEqual({ sessionID: PARENT, since: T0 + 21_100 });
    // "unchanged" keeps the trajectory on screen.
    expect(ledgerKeys(m.panel())).toHaveLength(11);
  });

  it("shows new records as soon as the server has them", async () => {
    const store = new TrajectoryStore();
    replay(store, scenario({ finished: false }));
    const m = await mounted({
      rpc: async (_m, input) => ({
        ok: true,
        json: {
          output: JSON.parse(
            JSON.stringify({
              trace: view(store, (input as { sessionID: string }).sessionID),
              now: T0 + 9_500,
              version: store.get(PARENT)?.updatedAt,
            }),
          ),
        },
      }),
    });
    expect(ledgerKeys(m.panel())).not.toContain("text:m2:0");
    replay(
      store,
      scenario().filter((e) => (e.created ?? 0) > T0 + 9_400 && (e.created ?? 0) <= T0 + 11_100),
    );
    m.advance(1_500);
    m.panel();
    await m.flush();
    expect(ledgerKeys(m.panel())).toContain("text:m2:0");
    expect(texts(m.panel())).toContain("Terminé avec erreurs");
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
