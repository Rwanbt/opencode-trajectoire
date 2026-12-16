import { describe, expect, it } from "vitest";
import { TrajectoryStore, view } from "../src/trajectory.js";
import { PARENT, replay, scenario, T0 } from "./fixtures/scenario.js";
import { findAll, mount, type Node, serialize, texts } from "./rune/harness.js";

function server(finished = true) {
  const store = new TrajectoryStore();
  replay(store, scenario({ finished }));
  const version = store.get(PARENT)?.updatedAt ?? 0;
  return async (method: string, input: unknown) => {
    if (method === "detail") {
      const { sessionID, spanId } = input as { sessionID: string; spanId: string };
      const detail = store.fullDetail(sessionID, spanId);
      return {
        ok: true,
        json: { output: { detail: detail && { ...detail, output: "ligne 1\nligne 2 complète" } } },
      };
    }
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
    expect(texts(button)).toEqual(["warning", "Trace 5"]);
    expect(button.props.label).toBe("Trajectoire : 3 étapes, 5 outils, 21 s, 1 erreur");
    press(button);
    expect(m.toggles).toEqual([["main", { sessionId: PARENT, pane: "side" }]]);
  });
});

describe("Rune trajectory panel", () => {
  it("shows a status in words, not only colour", async () => {
    const t = texts((await mounted()).panel());
    expect(t.slice(0, 4)).toEqual(["warning", "21 s", "Terminé avec erreurs", "11 actions"]);
    expect(t).toContain("build · claude-opus · 75 k lus · 1.8 k générés · $0.083");
  });

  it("groups the ledger by turn with the user prompt as heading", async () => {
    const p = (await mounted()).panel();
    expect(texts(byKey(p, "turn-1"))).toEqual([
      "chevron-down",
      "Tour 1",
      "Le build casse, trouve pourquoi et corrige.",
      "1 erreur",
      "9 actions · 11 s",
    ]);
    expect(texts(byKey(p, "turn-2"))).toEqual([
      "chevron-down",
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
    expect(t).toEqual(expect.arrayContaining(["Requête #1", "Requête #2", "Requête #3"]));
    expect(t.indexOf("Requête #1")).toBeLessThan(t.indexOf("Requête #2"));
    const bash = byKey(p, "rec-c2");
    expect(texts(bash)).toEqual(["console", "bash", "pnpm build", "4.0 s", "erreur"]);
    expect(bash.props.label).toBe("Outil bash, pnpm build, Erreur, 4.0 s");
    expect(byKey(p, "rec-sub:ses_child").children.at(-1)?.props.pl).toBe(28);
  });

  it("expands a subagent to show its own records", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "rec-sub:ses_child"));
    const keys = ledgerKeys(m.panel());
    expect(keys.slice(keys.indexOf("sub:ses_child"), keys.indexOf("sub:ses_child") + 2)).toEqual([
      "sub:ses_child",
      "k1c1",
    ]);
    expect(byKey(m.panel(), "rec-k1c1").children.at(-1)?.props.pl).toBe(44);
  });

  it("opens an inspector under the selected record with input, output and navigation", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "rec-c5"));
    const inspector = byKey(m.panel(), "inspector");
    const t = texts(inspector);
    expect(t[0]).toBe("Outil · 11 / 11");
    expect(t).toEqual(
      expect.arrayContaining([
        "Statut",
        "Réussi",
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
    expect(texts(byKey(m.panel(), "inspector"))[0]).toBe("Demande · 10 / 11");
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
    expect(texts(byKey(m.panel(), "fold-turns"))).toEqual(["Déplier"]);
    press(byKey(m.panel(), "fr-c2"));
    expect(ledgerKeys(m.panel())).toContain("c2");
    expect(texts(byKey(m.panel(), "inspector"))[0]).toMatch(/^Outil · /);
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
    expect(byKey(m.panel(), "fr-c2").children[0].props.fill).toBe("status-danger");
    expect(byKey(m.panel(), "fr-c2").props.label).toBe("Outil bash · 4.0 s · Erreur");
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
    const [wait, gen] = step.children[0].children.map((c) => c.props.w as number);
    expect(wait / (wait + gen)).toBeCloseTo(100 / 7_000, 2);
    expect(step.props.help).toContain("1er token après 100 ms");
  });

  it("isolates a turn from its band and restores all turns", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "band-2"));
    expect(ledgerKeys(m.panel())).toEqual(["user:1800000020000:11", "c5"]);
    // The band also frames its turn: turn 1 leaves the window.
    expect(findAll(m.panel(), (n) => n.props.key === "fr-c1")).toHaveLength(0);
    expect(byKey(m.panel(), "fr-c5").props.w as number).toBeGreaterThan(40);
    press(byKey(m.panel(), "band-2"));
    expect(byKey(m.panel(), "fr-c1")).toBeDefined();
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

describe("Frieze zoom and navigation", () => {
  const key = (m: Awaited<ReturnType<typeof mounted>>, name: string) =>
    (byKey(m.panel(), "frise").props.onKey as (e: object) => void)({ keyName: name });

  it("zooms in and out, keeps the window within the session and fits back", async () => {
    const m = await mounted();
    expect(byKey(m.panel(), "zoom-out").props.disabled).toBe(true);
    const before = byKey(m.panel(), "fr-c2").props.w as number;
    press(byKey(m.panel(), "zoom-in"));
    press(byKey(m.panel(), "zoom-in"));
    expect(texts(byKey(m.panel(), "frise"))).toContain("glisser ou Maj + molette pour défiler");
    expect(byKey(m.panel(), "frise-overview")).toBeDefined();
    const zoomed = findAll(m.panel(), (n) => n.props.key === "fr-c2")[0];
    if (zoomed) expect(zoomed.props.w as number).toBeGreaterThan(before);
    while (!byKey(m.panel(), "zoom-in").props.disabled) press(byKey(m.panel(), "zoom-in"));
    expect(byKey(m.panel(), "zoom-in").props.disabled).toBe(true);
    expect(texts(byKey(m.panel(), "sec-time"))).toContain("×64");
    press(byKey(m.panel(), "zoom-fit"));
    expect(byKey(m.panel(), "frise-overview")).toBeUndefined();
    expect(texts(byKey(m.panel(), "sec-time"))).toContain("×1");
  });

  it("pans by dragging the overview, clamped to the session", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "zoom-in"));
    const drag = (k: string, e: object) =>
      (byKey(m.panel(), k).props.onDrag as (e: object) => void)(e);
    const track = byKey(m.panel(), "frise-overview").props.w as number;
    drag("frise-overview", { fx: 2 });
    expect(byKey(m.panel(), "frise-window").props.pin).toMatchObject({
      left: Math.round(0.5 * track),
    });
    drag("frise-overview", { fx: -3 });
    expect(byKey(m.panel(), "frise-window").props.pin).toMatchObject({ left: 0 });
  });

  it("drives selection, zoom and detail from the keyboard", async () => {
    const m = await mounted();
    key(m, "ArrowRight");
    expect(byKey(m.panel(), "inspector")).toBeDefined();
    const first = ledgerKeys(m.panel()).find((k) => byKey(m.panel(), `rec-${k}`).props.selected);
    key(m, "ArrowRight");
    const second = ledgerKeys(m.panel()).find((k) => byKey(m.panel(), `rec-${k}`).props.selected);
    expect(second).not.toBe(first);
    key(m, "ArrowUp");
    expect(texts(byKey(m.panel(), "sec-time"))).toContain("×2");
    key(m, "ArrowDown");
    expect(texts(byKey(m.panel(), "sec-time"))).toContain("×1");
    key(m, "Enter");
    expect(m.openDialog).toEqual({ id: "detail", data: { id: second } });
    key(m, "Escape");
    expect(byKey(m.panel(), "inspector")).toBeUndefined();
  });

  it("links hover between the ledger and the frieze", async () => {
    const m = await mounted();
    (byKey(m.panel(), "rec-c2").props.onHover as (e: object) => void)({ entered: true });
    expect(byKey(m.panel(), "fr-c2").props.outline).toBe("text-chrome");
    expect(byKey(m.panel(), "fr-c1").props.opacity).toBeLessThan(0.5);
    expect(byKey(m.panel(), "rec-c2").props.fill).toBe("surface-hover");
    (byKey(m.panel(), "fr-c2").props.onHover as (e: object) => void)({ entered: false });
    expect(byKey(m.panel(), "fr-c2").props.outline).toBeUndefined();
    expect(byKey(m.panel(), "fr-c1").props.opacity).toBeGreaterThan(0.5);
  });
});

describe("Frieze pointer, wheel and touch", () => {
  type Ev = Record<string, unknown>;
  const layer = (m: Awaited<ReturnType<typeof mounted>>) => byKey(m.panel(), "frise-pointer");
  const call = (m: Awaited<ReturnType<typeof mounted>>, handler: string, ev: Ev) =>
    (layer(m).props[handler] as (e: Ev) => void)(ev);
  const zoomText = (m: Awaited<ReturnType<typeof mounted>>) =>
    texts(byKey(m.panel(), "sec-time")).find((x) => x.startsWith("×"));
  const pan = (m: Awaited<ReturnType<typeof mounted>>) =>
    (byKey(m.panel(), "frise-window")?.props.pin as { left: number } | undefined)?.left;
  const center = (m: Awaited<ReturnType<typeof mounted>>, key: string) => {
    // A bar's position inside the pointer layer, from the rendered widths.
    const plot = byKey(m.panel(), "frise-plot");
    let y = 0;
    for (const lane of plot.children[0].children) {
      const rows = lane.children[1].children;
      for (const [i, row] of rows.entries()) {
        let x = 50;
        for (const cell of row.children) {
          if (cell.props.key === key)
            return { x: x + (cell.props.w as number) / 2, y: y + 2 + i * 10 + 5 };
          x += cell.props.w as number;
        }
      }
      y += Math.max(14, rows.length * 10 + 4);
    }
    throw new Error(`no ${key}`);
  };

  it("is a transparent surface over the plot", async () => {
    const m = await mounted();
    expect(layer(m).t).toBe("surface");
    expect(layer(m).props).toMatchObject({
      image: "img:blank",
      pin: { left: 0, right: 0, top: 0, bottom: 0 },
    });
  });

  it("zooms with Ctrl + wheel and trackpad pinch, anchored at the pointer", async () => {
    const m = await mounted();
    call(m, "onScroll", { dy: -120, ctrl: true, x: 60 });
    expect(zoomText(m)).not.toBe("×1");
    expect(pan(m) as number).toBeLessThan(20);
    for (let i = 0; i < 20; i++) call(m, "onScroll", { dy: -10, precise: true, mod: true, x: 400 });
    expect(pan(m) as number).toBeGreaterThan(100);
    for (let i = 0; i < 80; i++) call(m, "onScroll", { dy: 40, ctrl: true, x: 200 });
    expect(zoomText(m)).toBe("×1");
  });

  it("pans with a horizontal swipe, Shift + wheel, or a plain wheel once zoomed", async () => {
    const m = await mounted();
    call(m, "onScroll", { dy: 100, x: 200 });
    expect(zoomText(m)).toBe("×1");
    press(byKey(m.panel(), "zoom-in"));
    press(byKey(m.panel(), "zoom-in"));
    call(m, "onScroll", { dx: 80, dy: 2, precise: true });
    const a = pan(m) as number;
    expect(a).toBeGreaterThan(0);
    call(m, "onScroll", { dy: 80, shift: true });
    const b = pan(m) as number;
    expect(b).toBeGreaterThan(a);
    call(m, "onScroll", { dy: -80 });
    expect(pan(m) as number).toBeLessThan(b);
  });

  it("drags to pan with a mouse, pen or finger, and taps to select", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "zoom-in"));
    press(byKey(m.panel(), "zoom-in"));
    call(m, "onPointerDown", { x: 200, y: 20, buttons: 1 });
    call(m, "onPointerMove", { x: 120, y: 20, buttons: 1 });
    expect(layer(m).props.cursor).toBe("grabbing");
    call(m, "onPointerUp", { x: 120, y: 20 });
    expect(pan(m) as number).toBeGreaterThan(0);
    expect(byKey(m.panel(), "inspector")).toBeUndefined();
    press(byKey(m.panel(), "zoom-fit"));
    const c2 = center(m, "fr-c2");
    call(m, "onPointerDown", { ...c2, buttons: 1 });
    call(m, "onPointerUp", c2);
    expect(byKey(m.panel(), "rec-c2").props.selected).toBe(true);
  });

  it("highlights the bar under the pointer and reads it out under the plot", async () => {
    const m = await mounted();
    call(m, "onPointerMove", { ...center(m, "fr-c2"), buttons: 0 });
    expect(byKey(m.panel(), "fr-c2").props.outline).toBe("text-chrome");
    expect(layer(m).props.cursor).toBe("pointer");
    expect(texts(byKey(m.panel(), "frise"))).toContain("bash · 4.0 s · +3.1 s");
    (byKey(m.panel(), "frise-plot").props.onHover as (e: Ev) => void)({ entered: false });
    expect(byKey(m.panel(), "fr-c2").props.outline).toBeUndefined();
  });

  it("double-click zooms in on empty space, Shift zooms out, and opens a bar's detail", async () => {
    const m = await mounted();
    const tap = (ev: Ev) => {
      call(m, "onPointerDown", { ...ev, buttons: 1 });
      call(m, "onPointerUp", ev);
    };
    tap({ x: 10, y: 5 });
    tap({ x: 10, y: 5 });
    expect(zoomText(m)).toBe("×2");
    m.advance(1000);
    tap({ x: 10, y: 5, shift: true });
    tap({ x: 10, y: 5, shift: true });
    expect(zoomText(m)).toBe("×1");
    m.advance(1000);
    const c2 = center(m, "fr-c2");
    tap(c2);
    tap(c2);
    expect(m.openDialog).toEqual({ id: "detail", data: { id: "c2" } });
  });

  it("zooms with + and - and fits with 0 from the keyboard", async () => {
    const m = await mounted();
    const key = (k: string) =>
      (byKey(m.panel(), "frise").props.onKey as (e: Ev) => void)({ keyName: k });
    key("+");
    key("=");
    expect(zoomText(m)).toBe("×4");
    key("-");
    expect(zoomText(m)).toBe("×2");
    key("0");
    expect(zoomText(m)).toBe("×1");
  });
});

describe("Full detail dialog", () => {
  it("opens from the inspector, browses records and tabs, copies and wraps", async () => {
    const m = await mounted();
    press(byKey(m.panel(), "rec-c2"));
    press(byKey(m.panel(), "insp-open"));
    expect(m.openDialog?.id).toBe("detail");
    let d = m.dialog();
    expect(texts(d)).toContain("bash");
    expect(byKey(d, "dlg-tab-error").props.selected).toBe(true);
    press(byKey(d, "dlg-tab-input"));
    d = m.dialog();
    expect(byKey(d, "dlg-tab-input").props.selected).toBe(true);
    press(byKey(d, "dlg-copy"));
    expect(m.copied).toHaveLength(1);
    press(byKey(d, "dlg-wrap"));
    expect(byKey(m.dialog(), "dlg-wrap").props.selected).toBe(false);
    const pos = texts(m.dialog()).find((t) => / \/ /.test(t));
    press(byKey(m.dialog(), "dlg-next"));
    expect(texts(m.dialog()).find((t) => / \/ /.test(t))).not.toBe(pos);
    (byKey(m.dialog(), "dlg-detail").props.onKey as (e: object) => void)({ keyName: "ArrowLeft" });
    expect(texts(m.dialog()).find((t) => / \/ /.test(t))).toBe(pos);
  });

  it("fetches the full text of a truncated record on demand", async () => {
    const base = server();
    const rpc = async (method: string, input: unknown) => {
      const res = await base(method, input);
      const trace = (
        res.json.output as { trace?: { spans: Array<{ id: string; truncated?: boolean }> } }
      ).trace;
      for (const span of trace?.spans ?? []) if (span.id === "c2") span.truncated = true;
      return res;
    };
    const m = await mounted({ rpc });
    press(byKey(m.panel(), "rec-c2"));
    press(byKey(m.panel(), "insp-open"));
    expect(texts(m.dialog())).toContain("Chargement du texte complet…");
    await m.flush();
    expect(m.calls.filter((c) => c.method === "detail")).toEqual([
      { method: "detail", input: { sessionID: PARENT, spanId: "c2" } },
    ]);
    press(byKey(m.dialog(), "dlg-tab-output"));
    expect(texts(m.dialog())).toEqual(
      expect.arrayContaining(["ligne 1", "ligne 2 complète", "2 lignes"]),
    );
    m.dialog();
    await m.flush();
    expect(m.calls.filter((c) => c.method === "detail")).toHaveLength(1);
  });
});
