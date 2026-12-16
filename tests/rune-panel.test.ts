import { describe, expect, it } from "vitest";
import { TrajectoryStore, view } from "../src/trajectory.js";
import { PARENT, scenario, T0 } from "./fixtures/scenario.js";
import { findAll, mount, type Node, serialize, texts } from "./rune/harness.js";

function server(finished = true) {
  const store = new TrajectoryStore();
  for (const event of scenario({ finished })) store.apply(event);
  return async (_method: string, input: unknown) => ({
    ok: true,
    json: {
      output: { trace: view(store, (input as { sessionID: string }).sessionID), now: T0 + 12_000 },
    },
  });
}

async function mounted(options: Partial<Parameters<typeof mount>[0]> = {}) {
  const m = mount({ now: 5_000_000, rpc: server(), ...options });
  m.panel();
  await m.flush();
  return m;
}

const press = (n: Node | undefined) => (n?.props.onPress as () => void)();

describe("Rune header button", () => {
  it("shows the tool count and opens the side panel", async () => {
    const m = await mounted();
    const header = m.header();
    expect(texts(header)).toEqual(["Trace 4"]);
    const button = findAll(header, (n) => n.props.role === "button")[0];
    expect(button.props.label).toBe("2 étapes · 4 outils · 11 s");
    expect(button.props.help).toContain("1 erreur(s)");
    expect(findAll(header, (n) => n.props.w === 7)[0].props.fill).toBe("status-danger");
    press(button);
    expect(m.toggles).toEqual([["main", { sessionId: PARENT, pane: "side" }]]);
  });

  it("hides the label in compact headers", async () => {
    const m = await mounted();
    expect(texts(m.header({ compact: true }))).toEqual([]);
  });
});

describe("Rune panel", () => {
  it("summarizes the trajectory", async () => {
    const m = await mounted();
    const t = texts(m.panel());
    expect(t.slice(0, 5)).toEqual(["11 s", "·", "build · claude-opus", "Étapes", "2"]);
    expect(t).toEqual(
      expect.arrayContaining(["Outils", "4", "Erreurs", "1", "Tokens", "28 k", "Coût", "$0.073"]),
    );
    expect(t).toEqual(
      expect.arrayContaining([
        "Étape 2 · 15 k tokens",
        "Étape 1 · 13 k tokens",
        "Sous-agents",
        "explore",
      ]),
    );
  });

  it("lists the newest step first, with the failing tool in red", async () => {
    const m = await mounted();
    const t = texts(m.panel());
    expect(t.indexOf("Étape 2 · 15 k tokens")).toBeLessThan(t.indexOf("Étape 1 · 13 k tokens"));
    const bash = findAll(m.panel(), (n) => n.props.key === "span-c2")[0];
    expect(texts(bash)).toEqual(["bash", "pnpm build", "4.0 s"]);
    expect(bash.children[0].props.fill).toBe("status-danger");
  });

  it("places waterfall bars by start time and duration", async () => {
    const m = await mounted();
    const bash = findAll(m.panel(), (n) => n.props.key === "span-c2")[0];
    const bar = bash.children.find((c) => c.t === "row" && c.props.h === 3)!;
    // The trajectory spans 0..11 100 ms on a 72 px track; bash ran 3 100..7 100 ms.
    expect(bar.props.w).toBe(72);
    expect(bar.children[0].props.w).toBeCloseTo((3_100 / 11_100) * 72, 6);
    expect(bar.children[1].props.w).toBeCloseTo((4_000 / 11_100) * 72, 6);
  });

  it("labels the time split in French, without a duration on instant events", async () => {
    const m = await mounted();
    const t = texts(m.panel());
    expect(t).toEqual(
      expect.arrayContaining(["Shell 39 %", "Sous-agents 32 %", "Réflexion 12 %", "Attente 9 %"]),
    );
    expect(
      texts(findAll(m.panel(), (n) => String(n.props.key).startsWith("span-text:"))[0]),
    ).toEqual(["Réponse", "Le build échoue sur deux erreurs de type.", ""]);
    expect(t).toContain("pnpm build · once");
    expect(t).toContain("1 outil · 1.5 s");
  });

  it("expands a row to show its error and collapses it again", async () => {
    const m = await mounted();
    press(findAll(m.panel(), (n) => n.props.key === "span-c2")[0]);
    expect(texts(m.panel())).toContain("tsc: 2 errors");
    press(findAll(m.panel(), (n) => n.props.key === "span-c2")[0]);
    expect(texts(m.panel())).not.toContain("tsc: 2 errors");
  });

  it("uses a narrower track under 330 px", async () => {
    const m = await mounted();
    const bash = findAll(m.panel({ width: 340 }), (n) => n.props.key === "span-c2")[0];
    expect(bash.children.find((c) => c.props.h === 3)?.props.w).toBe(40);
  });

  it("polls every 2 s while running and every 15 s once idle", async () => {
    const running = await mounted({ rpc: server(false) });
    expect(texts(running.panel())).toContain("En cours · claude-opus");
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
    idle.advance(1);
    idle.panel();
    await idle.flush();
    expect(idle.calls).toHaveLength(2);
  });

  it("refreshes on demand", async () => {
    const m = await mounted();
    press(findAll(m.panel(), (n) => n.props.key === "trajectoire-read")[0]);
    await m.flush();
    expect(m.calls.map((c) => c.input)).toEqual([{ sessionID: PARENT }, { sessionID: PARENT }]);
  });

  it("explains an empty trajectory and an unavailable RPC", async () => {
    const empty = await mounted({
      rpc: async () => ({ ok: true, json: { output: { trace: null, now: 1 } } }),
    });
    expect(texts(empty.panel())).toContain(
      "La trajectoire apparaît dès la prochaine action de l’IA.",
    );
    const down = await mounted({ rpc: async () => ({ ok: false }) });
    expect(texts(down.panel())).toContain(
      "RPC indisponible : vérifiez que le plugin serveur est installé.",
    );
    expect(texts(down.header())).toEqual(["Trace —"]);
  });

  it("renders nothing for a session that is not routed", async () => {
    const m = await mounted();
    expect(m.panel({ sessionId: "other" })).toBeUndefined();
  });

  for (const theme of ["dark", "light"] as const)
    for (const width of [440, 340])
      it(`matches the ${theme} ${width} px snapshot`, async () => {
        const m = await mounted({ theme });
        await expect(serialize(m.panel({ width }))).toMatchFileSnapshot(
          `__snapshots__/panel-${theme}-${width}.txt`,
        );
      });
});
