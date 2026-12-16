// Native Rune window plugin: a navigable trajectory of the agent, in the spirit of the
// DeepSeek Harness trajectory view (turn ledger, overview strip, record inspector).
// The server plugin records events; this file only draws them.
const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const palette = require("./palette");
const body = Object.freeze({ size: 13, weight: "regular", lineHeight: 18, tracking: -0.04 });
const strong = Object.freeze({ size: 13, weight: "medium", lineHeight: 18, tracking: -0.04 });
const sub = Object.freeze({ size: 12, weight: "regular", lineHeight: 16, tracking: -0.02 });
const micro = Object.freeze({ size: 11, lineHeight: 14, tracking: 0.02, tabular: true });
const badge = Object.freeze({ size: 10, weight: "medium", lineHeight: 14, tracking: 0.6 });
const RPC = "erwan.opencode-trajectoire";
const ROLE = 92;
const INSPECT_LINES = 12;
const POLL_MS = 1500;

// Every record says what it is in words, never by colour alone.
const ROLES = {
  user: "UTILISATEUR",
  step: "REQUÊTE",
  reasoning: "RÉFLEXION",
  text: "RÉPONSE",
  tool: "OUTIL",
  permission: "PERMISSION",
  skill: "SKILL",
  shell: "SHELL",
  subagent: "SOUS-AGENT",
  compaction: "COMPACTION",
  retry: "NOUVEL ESSAI",
};
const STATUS = {
  running: { glyph: "◌", word: "En cours", color: "accent" },
  waiting: { glyph: "⏸", word: "En attente", color: "status-warning" },
  ok: { glyph: "✓", word: "Réussi", color: "text-faint" },
  error: { glyph: "✕", word: "Erreur", color: "status-danger" },
};
const FILTERS = [
  { id: "all", label: "Tout", test: () => true },
  { id: "tools", label: "Outils", test: (s) => s.kind === "tool" || s.kind === "shell" },
  { id: "errors", label: "Erreurs", test: (s) => s.status === "error" },
  {
    id: "agents",
    label: "Sous-agents",
    test: (s) => s.kind === "subagent" || s.category === "agents",
  },
];

const plural = (n, word) => `${n} ${word}${n > 1 ? "s" : ""}`;

function ms(value) {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return `${Math.round(value)} ms`;
  const s = value / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${Math.round(s % 60)} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function count(n) {
  if (!Number.isFinite(n)) return "0";
  if (n < 1000) return String(n);
  return n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)} k` : `${(n / 1e6).toFixed(1)} M`;
}

const tokenSum = (t) => (t ? t.input + t.output + t.reasoning : 0);
const isInstant = (s) => s.end !== undefined && s.end === s.start;
const title = (s) =>
  s.kind === "tool" || s.kind === "skill" || s.kind === "subagent" ? s.name : s.detail || s.name;

function lines(text, max) {
  const all = String(text || "").split("\n");
  return { shown: all.slice(0, max), hidden: Math.max(0, all.length - max) };
}

module.exports = plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server");
  const sessions = ctx.GetService("Sessions");
  const layout = ctx.GetService("Layout");
  const system = ctx.GetService("System");
  const changed = ctx.CreateSignal();
  const view = {
    filter: "all",
    equal: false,
    focusTurn: undefined,
    selected: undefined,
    folded: new Set(),
    openAgents: new Set(),
    full: new Set(),
  };
  let disposed = false;
  let cache;
  ctx.Disposing.Connect(() => {
    disposed = true;
    cache = undefined;
  });
  const fire = () => changed.Fire();

  // The panel follows the session by itself: a cheap read every POLL_MS returns
  // "unchanged" unless the server recorded something new since the last version.
  function read(s, force = false) {
    changed.Version();
    const key = `${s.serverId}\n${s.directory}\n${s.id}`;
    if (!cache || cache.key !== key) cache = { key, next: 0 };
    const entry = cache;
    if (entry.busy || (!force && system.Now() < entry.next)) return entry;
    entry.busy = true;
    task.defer(async () => {
      if (disposed || entry !== cache) return;
      try {
        const input = { sessionID: s.id };
        if (entry.data && entry.version !== undefined && !force) input.since = entry.version;
        const response = await server.RpcAsync(RPC, "trace", input, {
          server: s.serverId,
          directory: s.directory,
          timeout: 8,
        });
        const data = response.json?.output;
        if (!response.ok || !data || !Number.isFinite(data.now)) throw new Error("trace");
        if (!data.unchanged) entry.data = data.trace;
        entry.version = data.version;
        entry.offset = data.now - system.Now();
        entry.failed = false;
      } catch {
        entry.failed = true;
      }
      entry.busy = false;
      entry.next = system.Now() + POLL_MS;
      if (!disposed && entry === cache) fire();
    });
    return entry;
  }

  task.spawn(async () => {
    while (!disposed) {
      await task.wait(POLL_MS / 1000);
      if (!disposed && cache) fire();
    }
  });

  function state(s) {
    const entry = read(s);
    const trace = entry.data;
    const now = system.Now() + (entry.offset || 0);
    const end = trace ? (trace.status === "running" ? now : (trace.end ?? trace.updatedAt)) : 0;
    return { entry, trace, now, duration: trace ? end - trace.start : 0 };
  }

  // Ordered records the user can navigate, after the active filter; subagent records follow
  // their parent call so Previous/Next walks the tree in reading order.
  function records(trace) {
    const filter = FILTERS.find((f) => f.id === view.filter) || FILTERS[0];
    const kids = new Map((trace.children || []).map((c) => [c.sessionId, c]));
    const out = [];
    for (const span of trace.spans) {
      if (span.kind === "step") continue;
      if (span.parentSpanId) continue;
      const nested = trace.spans.filter((x) => x.parentSpanId === span.id);
      const own = filter.test(span) || nested.some(filter.test);
      if (own) out.push({ span, depth: 0, turn: span.turn });
      for (const agent of nested) {
        if (!filter.test(agent) && !filter.test(span)) continue;
        out.push({ span: agent, depth: 1, turn: span.turn });
        const child = kids.get(agent.childSessionId);
        if (child && view.openAgents.has(agent.id))
          for (const c of child.spans)
            if (c.kind !== "step" && (filter.id === "all" || filter.test(c)))
              out.push({ span: c, depth: 2, turn: span.turn, child: child.sessionId });
      }
      if (span.kind === "subagent" && !own) continue;
    }
    for (const span of trace.spans)
      if (
        span.kind === "subagent" &&
        span.parentSpanId &&
        !trace.spans.some((x) => x.id === span.parentSpanId)
      )
        if (filter.test(span)) out.push({ span, depth: 0, turn: span.turn });
    return out;
  }

  ctx.AddSlot({
    id: "meter",
    at: "session.header",
    order: 12,
    render: (_v, props) => {
      const s = sessions.Routed();
      if (!s || props.active === false || (props.sessionId && props.sessionId !== s.id)) return;
      const { trace, duration } = state(s);
      const status = trace
        ? trace.totals.errors
          ? "error"
          : trace.status === "running"
            ? "running"
            : "ok"
        : undefined;
      const label = trace
        ? `Trajectoire : ${plural(trace.totals.steps, "étape")}, ${plural(trace.totals.tools, "outil")}, ${ms(duration)}${trace.totals.errors ? `, ${plural(trace.totals.errors, "erreur")}` : ""}`
        : "Trajectoire de l’IA";
      const children = [
        ui.text(status ? STATUS[status].glyph : "◌", micro, {
          color: status ? STATUS[status].color : "text-faint",
        }),
      ];
      if (!props.compact)
        children.push(
          ui.text(`Trace ${trace ? trace.totals.tools : "—"}`, {
            size: 12,
            tabular: true,
            color: "text-muted",
          }),
        );
      return ui.row({ align: "center" }, [
        ui.row(
          {
            key: `trajectoire-meter-${s.id}`,
            role: "button",
            focusable: true,
            h: 28,
            gap: 6,
            px: 8,
            radius: 6,
            align: "center",
            hover: "surface-hover",
            press: "surface-press",
            label,
            help: label,
            onPress: () => layout.TogglePanel("main", { sessionId: s.id, pane: "side" }),
          },
          children,
        ),
      ]);
    },
  });

  function chip(key, text, active, onPress, label) {
    return ui.row(
      {
        key,
        role: "button",
        focusable: true,
        h: 26,
        px: 9,
        radius: 6,
        align: "center",
        fill: active ? "surface-3" : undefined,
        border: active ? "border-base" : "border-weak",
        borderWidth: 0.5,
        hover: "surface-hover",
        press: "surface-press",
        label: label || text,
        help: label || text,
        selected: active,
        onPress,
      },
      [ui.text(text, sub, { color: active ? "text-chrome" : "text-muted", noWrap: true })],
    );
  }

  function toolbar(trace) {
    const allFolded = trace.turns.length > 0 && trace.turns.every((t) => view.folded.has(t.n));
    return ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
      ...FILTERS.map((f) =>
        chip(
          `filter-${f.id}`,
          f.label,
          view.filter === f.id,
          () => {
            view.filter = f.id;
            view.selected = undefined;
            fire();
          },
          `Afficher : ${f.label}`,
        ),
      ),
      ui.spacer(),
      chip(
        "fold-turns",
        allFolded ? "⊞ Tours" : "⊟ Tours",
        false,
        () => {
          if (allFolded) view.folded.clear();
          else for (const t of trace.turns) view.folded.add(t.n);
          fire();
        },
        allFolded ? "Déplier tous les tours" : "Replier tous les tours",
      ),
      chip(
        "duration-mode",
        view.equal ? "≡ Séquence" : "◷ Chronologie",
        false,
        () => {
          view.equal = !view.equal;
          fire();
        },
        view.equal
          ? "Frise en séquence, une colonne par action ; passer en chronologie réelle"
          : "Frise en chronologie réelle ; passer en séquence",
      ),
    ]);
  }

  function tone(pal, span) {
    return span.status === "error" ? "status-danger" : palette.cat(pal, span.category).dotHex;
  }

  // Timeline frieze modelled on DeepSeek Harness's overview (a Chrome Network-style plot):
  // three named lanes (input, model, tools), one bar per record at its real start and
  // duration, long idle pauses compressed, turn bands above, a time axis below.
  // Bars are buttons: a click opens the record; a turn band focuses that turn.
  const LANES = [
    { id: "input", label: "Entrée", kinds: ["user", "permission", "skill", "compaction", "retry"] },
    { id: "model", label: "Modèle", kinds: ["step"] },
    { id: "tools", label: "Outils", kinds: ["tool", "shell", "subagent"] },
  ];
  const LABEL_W = 48;
  const BAR_H = 8;
  const LANE_H = 14;

  function friseRecords(trace) {
    const filter = FILTERS.find((x) => x.id === view.filter) || FILTERS[0];
    return trace.spans
      .filter((sp) => LANES.some((l) => l.kinds.includes(sp.kind)))
      .filter((sp) => sp.kind === "step" || view.filter === "all" || filter.test(sp))
      .sort((x, y) => x.start - y.start);
  }

  // Maps times to x. Pauses longer than IDLE_MS between busy periods shrink to GAP_PX,
  // so a session left idle for an hour does not crush its records into a line.
  function projection(spans, now, width) {
    const IDLE_MS = 2000;
    const GAP_PX = 6;
    if (view.equal) {
      const slot = width / Math.max(1, spans.length);
      const index = new Map(spans.map((sp, i) => [sp.id, i]));
      return {
        x: (sp) => (index.get(sp.id) ?? 0) * slot,
        w: () => Math.max(2, Math.min(slot - 1, 10)),
        at: null,
      };
    }
    const busy = [];
    for (const sp of spans) {
      const e = Math.max(sp.start + 1, sp.end ?? now);
      const last = busy[busy.length - 1];
      if (last && sp.start <= last.end + IDLE_MS) last.end = Math.max(last.end, e);
      else busy.push({ start: sp.start, end: e });
    }
    const gaps = Math.max(0, busy.length - 1) * GAP_PX;
    const total = busy.reduce((sum, r) => sum + (r.end - r.start), 0) || 1;
    const scale = Math.max(0, width - gaps) / total;
    const at = (t) => {
      let x = 0;
      for (const r of busy) {
        if (t <= r.end) return x + Math.max(0, t - r.start) * scale;
        x += (r.end - r.start) * scale + GAP_PX;
      }
      return Math.min(width, x - GAP_PX);
    };
    return {
      x: (sp) => at(sp.start),
      w: (sp) => Math.max(2, at(Math.max(sp.start + 1, sp.end ?? now)) - at(sp.start)),
      at,
      busy,
    };
  }

  function laneRows(items, width) {
    // Overlapping records (parallel calls) go to extra sub-rows instead of hiding each other.
    const rows = [];
    for (const it of items) {
      // Bars widened to the 2 px minimum may touch their neighbour; that is not an overlap.
      let row = rows.find((r) => r.cursor <= it.x + 3);
      if (!row) {
        row = { cursor: 0, cells: [] };
        rows.push(row);
      }
      const x = Math.max(it.x, row.cursor);
      if (x > row.cursor) row.cells.push(ui.box({ w: x - row.cursor, h: BAR_H }));
      const w = Math.max(1, Math.min(it.w - (x - it.x), width - x));
      if (w <= 0 || x >= width) continue;
      row.cells.push(it.node(w));
      row.cursor = x + w;
    }
    return rows.length ? rows : [{ cells: [] }];
  }

  function frise(trace, pal, width, now) {
    const spans = friseRecords(trace);
    if (!spans.length) return [];
    const plotW = Math.max(40, width - LABEL_W - 6);
    const proj = projection(spans, now, plotW);
    const focus = view.focusTurn;
    const color = (sp) => {
      if (sp.status === "error") return palette.hex(pal.danger);
      if (sp.kind === "step") return palette.cat(pal, "agents").dotHex;
      if (sp.kind === "user") return palette.hex(pal.accent);
      if (sp.kind === "permission") return palette.hex(pal.warning);
      return palette.cat(pal, sp.category).dotHex;
    };
    const dim = (hex) => palette.hex(palette.mix(pal.layer1, parse(hex), 0.28));
    const bar = (sp) => (w) => {
      const selected = view.selected === sp.id;
      const faded = focus !== undefined && sp.turn !== focus;
      const fill = faded ? dim(color(sp)) : color(sp);
      const dur = isInstant(sp) ? "instantané" : ms((sp.end ?? now) - sp.start);
      const label = `${ROLES[sp.kind] || sp.kind} ${title(sp)} · ${dur} · ${STATUS[sp.status].word}`;
      const props = {
        key: `fr-${sp.id}`,
        role: "button",
        focusable: true,
        w,
        h: BAR_H,
        radius: 1.5,
        fill,
        border: selected ? "text-chrome" : undefined,
        borderWidth: selected ? 1 : 0,
        label,
        help: `${label}\n+${ms(sp.start - trace.start)}${sp.firstToken ? ` · 1er token après ${ms(sp.firstToken - sp.start)}` : ""}`,
        onPress: () => select(trace, sp),
      };
      // A model request shows its wait before the first token lighter, like DeepSeek's TTFT split.
      if (sp.kind === "step" && sp.firstToken && !faded) {
        const ttft = Math.min(
          w - 1,
          Math.max(1, (w * (sp.firstToken - sp.start)) / Math.max(1, (sp.end ?? now) - sp.start)),
        );
        return ui.row(props, [
          ui.box({ w: ttft, h: BAR_H, fill: dim(fill) }),
          ui.box({ w: Math.max(1, w - ttft), h: BAR_H, fill }),
        ]);
      }
      return ui.box(props);
    };
    const lanes = LANES.map((lane) => {
      const items = spans
        .filter((sp) => lane.kinds.includes(sp.kind))
        .map((sp) => ({ x: proj.x(sp), w: proj.w(sp), node: bar(sp) }));
      const rows = laneRows(items, plotW);
      return ui.row({ w: "full", gap: 6, align: "start" }, [
        ui.row({ w: LABEL_W, h: LANE_H, align: "center", justify: "end", shrink: false }, [
          ui.text(lane.label, micro, { color: "text-muted", noWrap: true }),
        ]),
        ui.col(
          { w: plotW, gap: 2, pt: 3, pb: 3, shrink: false },
          rows.map((r) => ui.row({ w: plotW, h: BAR_H, gap: 0 }, r.cells)),
        ),
      ]);
    });
    // Turn bands: where each turn sits on the plot, clickable to focus it.
    const bands = [];
    let cursor = 0;
    for (const turn of trace.turns) {
      const own = spans.filter((sp) => sp.turn === turn.n);
      if (!own.length) continue;
      const x0 = Math.min(...own.map(proj.x));
      const x1 = Math.max(...own.map((sp) => proj.x(sp) + proj.w(sp)));
      if (x0 > cursor) bands.push(ui.box({ w: x0 - cursor, h: 18 }));
      const w = Math.max(14, x1 - Math.max(x0, cursor));
      const active = focus === turn.n;
      bands.push(
        ui.row(
          {
            key: `band-${turn.n}`,
            role: "button",
            focusable: true,
            w,
            h: 18,
            px: 4,
            radius: 3,
            align: "center",
            fill: active ? "surface-3" : "surface-2",
            border: active ? "text-muted" : "border-weak",
            borderWidth: 0.5,
            hover: "surface-hover",
            label: active
              ? `Tour ${turn.n} isolé ; afficher tous les tours`
              : `Isoler le tour ${turn.n}`,
            help: turn.prompt || `Tour ${turn.n}`,
            selected: active,
            onPress: () => {
              view.focusTurn = active ? undefined : turn.n;
              view.folded.delete(turn.n);
              fire();
            },
          },
          [
            ui.text(w > 40 ? `Tour ${turn.n}` : `T${turn.n}`, micro, {
              color: active ? "text-chrome" : "text-muted",
              noWrap: true,
              truncate: true,
              shrink: true,
              minW: 0,
            }),
          ],
        ),
      );
      cursor = Math.max(x0, cursor) + w;
    }
    const last = Math.max(...spans.map((sp) => sp.end ?? now));
    const axis = ui.row({ w: "full", gap: 6, align: "center" }, [
      ui.box({ w: LABEL_W, shrink: false }),
      ui.row({ w: plotW, justify: "between", align: "center", shrink: false }, [
        ui.text("0 s", micro, { color: "text-faint" }),
        ui.text(
          view.equal ? "ordre des actions" : proj.busy.length > 1 ? "pauses compressées" : "",
          micro,
          { color: "text-faint" },
        ),
        ui.text(ms(last - trace.start), micro, { color: "text-faint" }),
      ]),
    ]);
    return [
      ui.col(
        {
          key: "frise",
          w: "full",
          gap: 2,
          radius: 6,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 0.5,
          pt: 6,
          pb: 6,
          pr: 6,
          label: "Frise chronologique de la session",
        },
        [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.row({ w: LABEL_W, justify: "end", shrink: false }, [
              ui.text("Tours", micro, { color: "text-faint" }),
            ]),
            ui.row({ w: plotW, h: 18, gap: 0, align: "center", shrink: false }, bands),
          ]),
          ...lanes,
          axis,
        ],
      ),
    ];
  }

  function parse(hex) {
    const h = hex.slice(1);
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: 255,
    };
  }

  function select(trace, sp) {
    view.selected =
      sp.kind === "step" ? (trace.spans.find((x) => x.stepId === sp.id)?.id ?? sp.id) : sp.id;
    view.folded.delete(sp.turn);
    fire();
  }

  function field(label, value, color) {
    return ui.row({ w: "full", gap: 8, align: "start" }, [
      ui.box({ w: 72, shrink: false }, [ui.text(label, micro, { color: "text-faint" })]),
      ui.text(value, sub, { color: color || "text-chrome", shrink: true, minW: 0 }),
    ]);
  }

  function block(id, label, text, color) {
    const open = view.full.has(id);
    const { shown, hidden } = lines(text, open ? 400 : INSPECT_LINES);
    const rows = [
      ui.text(label, micro, { color: "text-faint" }),
      ui.col(
        {
          w: "full",
          radius: 6,
          fill: "bg-base",
          border: "border-weak",
          borderWidth: 0.5,
          px: 10,
          pt: 8,
          pb: 8,
          gap: 0,
        },
        shown.map((l) => ui.text(l || " ", sub, { color: color || "text-chrome" })),
      ),
    ];
    if (hidden || open)
      rows.push(
        chip(
          `more-${id}`,
          open ? "Réduire" : `Afficher ${plural(hidden, "ligne")} de plus`,
          false,
          () => {
            if (open) view.full.delete(id);
            else view.full.add(id);
            fire();
          },
        ),
      );
    return ui.col({ w: "full", gap: 4 }, rows);
  }

  function inspector(list, trace, pal, now) {
    const index = list.findIndex((r) => r.span.id === view.selected);
    if (index < 0) return [];
    const { span, child } = list[index];
    const st = STATUS[span.status];
    const go = (i) => () => {
      view.selected = list[i].span.id;
      view.folded.delete(list[i].turn);
      fire();
    };
    const head = ui.row({ w: "full", gap: 8, align: "center" }, [
      ui.box({ w: 8, h: 8, radius: 4, fill: tone(pal, span) }),
      ui.text(ROLES[span.kind] || span.kind, badge, { color: "text-muted", noWrap: true }),
      ui.text(title(span), strong, { color: "text-chrome", truncate: true, shrink: true, minW: 0 }),
      ui.spacer(),
      ui.button({
        key: "insp-prev",
        text: "◀",
        variant: "ghost-muted",
        size: "small",
        disabled: index === 0,
        label: "Enregistrement précédent",
        onPress: index > 0 ? go(index - 1) : undefined,
      }),
      ui.text(`${index + 1} / ${list.length}`, micro, { color: "text-faint", noWrap: true }),
      ui.button({
        key: "insp-next",
        text: "▶",
        variant: "ghost-muted",
        size: "small",
        disabled: index === list.length - 1,
        label: "Enregistrement suivant",
        onPress: index < list.length - 1 ? go(index + 1) : undefined,
      }),
      ui.button({
        key: "insp-close",
        text: "✕",
        variant: "ghost-muted",
        size: "small",
        label: "Fermer l’inspecteur",
        onPress: () => {
          view.selected = undefined;
          fire();
        },
      }),
    ]);
    const meta = [
      field(
        "Statut",
        `${st.glyph} ${st.word}`,
        st.color === "text-faint" ? "text-chrome" : st.color,
      ),
      field("Tour", String(span.turn)),
      field("Début", `+${ms(span.start - trace.start)}`),
      field("Durée", isInstant(span) ? "instantané" : ms((span.end ?? now) - span.start)),
    ];
    if (child)
      meta.push(
        field("Sous-agent", trace.children.find((c) => c.sessionId === child)?.agent || child),
      );
    if (span.tokens)
      meta.push(
        field(
          "Tokens",
          `${count(span.tokens.input)} entrée · ${count(span.tokens.output)} sortie · ${count(span.tokens.cacheRead)} cache`,
        ),
      );
    if (span.cost)
      meta.push(field("Coût", ctx.GetService("I18n").Number(span.cost, { style: "currency" })));
    const parts = [head, ui.col({ w: "full", gap: 3 }, meta)];
    if (span.error) parts.push(block(`${span.id}:err`, "Erreur", span.error, "status-danger"));
    if (span.input) parts.push(block(`${span.id}:in`, "Entrée", span.input));
    if (span.output) parts.push(block(`${span.id}:out`, "Sortie", span.output));
    if (!span.input && !span.output && !span.error && span.detail)
      parts.push(block(`${span.id}:d`, "Détail", span.detail));
    return [
      ui.col(
        {
          key: "inspector",
          w: "full",
          radius: 8,
          fill: "surface-1",
          border: "border-base",
          borderWidth: 0.5,
          px: 12,
          pt: 10,
          pb: 12,
          gap: 10,
          label: `Inspecteur : ${title(span)}`,
        },
        parts,
      ),
    ];
  }

  function recordRow(r, trace, pal, now) {
    const { span, depth } = r;
    const st = STATUS[span.status];
    const selected = view.selected === span.id;
    const role = ROLES[span.kind] || span.kind.toUpperCase();
    const isAgent = span.kind === "subagent";
    const child =
      isAgent && (trace.children || []).find((c) => c.sessionId === span.childSessionId);
    const open = isAgent && view.openAgents.has(span.id);
    const main =
      span.kind === "tool" || span.kind === "skill" || isAgent
        ? span.name
        : span.detail || span.name;
    const second =
      span.kind === "tool" || span.kind === "skill"
        ? span.detail
        : isAgent
          ? span.detail
          : undefined;
    const dur =
      span.status === "waiting"
        ? "attente"
        : isInstant(span)
          ? ""
          : ms((span.end ?? now) - span.start);
    const cells = [
      ui.box({ w: depth * 14, shrink: false }),
      ui.row({ w: ROLE, gap: 6, align: "center", shrink: false }, [
        ui.box({ w: 6, h: 6, radius: 3, fill: tone(pal, span) }),
        ui.text(role, badge, {
          color: "text-muted",
          noWrap: true,
          truncate: true,
          shrink: true,
          minW: 0,
        }),
      ]),
      ui.col(
        { grow: 1, minW: 0, gap: 1 },
        [
          ui.row(
            { w: "full", gap: 6, align: "center" },
            [
              isAgent ? ui.text(open ? "▾" : "▸", sub, { color: "text-muted" }) : undefined,
              // Prompts and replies wrap so they read in full; call names stay on one line.
              ui.text(main, span.kind === "tool" || isAgent ? strong : body, {
                color: "text-chrome",
                truncate: span.kind !== "user" && span.kind !== "text",
                shrink: true,
                minW: 0,
              }),
            ].filter(Boolean),
          ),
          second
            ? ui.text(second, sub, { color: "text-muted", truncate: true, shrink: true, minW: 0 })
            : undefined,
          span.error
            ? ui.text(span.error, sub, {
                color: "status-danger",
                truncate: true,
                shrink: true,
                minW: 0,
              })
            : undefined,
          child
            ? ui.text(
                `${plural(child.totals.tools, "outil")} · ${count(tokenSum(child.totals.tokens))} tokens`,
                micro,
                { color: "text-faint" },
              )
            : undefined,
        ].filter(Boolean),
      ),
      ui.row({ w: 74, gap: 5, align: "center", justify: "end", shrink: false }, [
        ui.text(dur, micro, {
          color: span.status === "error" ? "status-danger" : "text-faint",
          noWrap: true,
        }),
        ui.text(st.glyph, sub, { color: st.color, noWrap: true }),
      ]),
    ];
    return ui.row(
      {
        key: `rec-${span.id}`,
        role: "button",
        focusable: true,
        w: "full",
        minH: 36,
        px: 10,
        pt: 7,
        pb: 7,
        gap: 8,
        align: "start",
        fill: selected ? "surface-2" : undefined,
        hover: "surface-hover",
        press: "surface-press",
        selected,
        label: `${role} ${main}${second ? `, ${second}` : ""}, ${st.word}${dur ? `, ${dur}` : ""}`,
        help: isAgent
          ? open
            ? "Replier les actions du sous-agent"
            : "Déplier les actions du sous-agent"
          : "Inspecter",
        onPress: () => {
          if (isAgent && child) {
            if (open) view.openAgents.delete(span.id);
            else view.openAgents.add(span.id);
          }
          view.selected = span.id;
          fire();
        },
      },
      cells,
    );
  }

  function stepSeparator(step, index, now) {
    // Context read vs tokens generated, like a request's usage in DeepSeek's ledger.
    const tokens = step.tokens
      ? ` · ${count(step.tokens.input + step.tokens.cacheRead + step.tokens.cacheWrite)} lus · ${count(step.tokens.output + step.tokens.reasoning)} générés`
      : "";
    const ttft = step.firstToken ? ` · 1er token ${ms(step.firstToken - step.start)}` : "";
    const time = step.status === "running" ? "en cours" : ms((step.end ?? now) - step.start);
    return ui.row({ w: "full", h: 22, px: 10, gap: 8, align: "center", fill: "bg-base" }, [
      ui.box({ w: ROLE, shrink: false }, [
        ui.text(`REQUÊTE #${index}`, badge, { color: "text-faint", noWrap: true }),
      ]),
      ui.text(`${step.name}${tokens}${ttft}`, micro, {
        color: "text-faint",
        truncate: true,
        shrink: true,
        minW: 0,
      }),
      ui.spacer(),
      ui.text(time, micro, {
        color: step.status === "error" ? "status-danger" : "text-faint",
        noWrap: true,
      }),
    ]);
  }

  function ledger(list, trace, pal, now) {
    const out = [];
    const steps = trace.spans.filter((s) => s.kind === "step");
    for (const turn of trace.turns) {
      if (view.focusTurn !== undefined && turn.n !== view.focusTurn) continue;
      const rows = list.filter((r) => r.turn === turn.n);
      const all = trace.spans.filter((s) => s.turn === turn.n && s.kind !== "step");
      if (!rows.length && view.filter !== "all") continue;
      const folded = view.folded.has(turn.n);
      const errors = all.filter((s) => s.status === "error").length;
      const end = turn.end ?? (trace.status === "running" ? now : (trace.end ?? now));
      out.push(
        ui.row(
          {
            key: `turn-${turn.n}`,
            role: "button",
            focusable: true,
            w: "full",
            h: 30,
            gap: 8,
            align: "center",
            hover: "surface-hover",
            press: "surface-press",
            radius: 6,
            label: `Tour ${turn.n}, ${plural(all.length, "action")}${errors ? `, ${plural(errors, "erreur")}` : ""}, ${folded ? "replié" : "déplié"}`,
            help: folded ? "Déplier le tour" : "Replier le tour",
            onPress: () => {
              if (folded) view.folded.delete(turn.n);
              else view.folded.add(turn.n);
              fire();
            },
          },
          [
            ui.text(folded ? "▸" : "▾", sub, { color: "text-muted" }),
            ui.text(`Tour ${turn.n}`, strong, { color: "text-chrome", noWrap: true }),
            ui.text(turn.prompt || "", sub, {
              color: "text-muted",
              truncate: true,
              shrink: true,
              minW: 0,
            }),
            ui.spacer(),
            errors
              ? ui.text(`✕ ${errors}`, micro, { color: "status-danger", noWrap: true })
              : undefined,
            ui.text(`${plural(all.length, "action")} · ${ms(end - turn.start)}`, micro, {
              color: "text-faint",
              noWrap: true,
            }),
          ].filter(Boolean),
        ),
      );
      if (folded) continue;
      const items = [];
      let lastStep;
      for (const r of rows) {
        const step = r.depth === 0 && r.span.stepId && steps.find((s) => s.id === r.span.stepId);
        if (step && step !== lastStep) {
          lastStep = step;
          if (items.length) items.push(ui.box({ w: "full", h: 0.5, fill: "border-weak" }));
          items.push(stepSeparator(step, steps.indexOf(step) + 1, now));
        }
        if (items.length) items.push(ui.box({ w: "full", h: 0.5, fill: "border-weak" }));
        items.push(recordRow(r, trace, pal, now));
        if (view.selected === r.span.id)
          items.push(ui.col({ w: "full", px: 6, pb: 6 }, inspector(list, trace, pal, now)));
      }
      if (!items.length)
        items.push(
          ui.row({ w: "full", h: 32, px: 10, align: "center" }, [
            ui.text("Aucune action pour ce filtre", sub, { color: "text-faint" }),
          ]),
        );
      out.push(
        ui.col(
          { w: "full", radius: 6, border: "border-base", borderWidth: 0.5, pad: 0.5, gap: 0 },
          items,
        ),
      );
    }
    return out;
  }

  ctx.AddPanel({
    id: "main",
    title: "Trajectoire",
    icon: "status",
    description: "Chronologie navigable des actions de l’IA",
    mobile: { title: "Trajectoire", order: 42, kind: "menu", icon: "status" },
    label: () =>
      ui.text("Trajectoire", body, { color: "text-muted", truncate: true, shrink: true, minW: 0 }),
    render: (_v, props) => {
      const s = sessions.Get(props.sessionId);
      if (!s || s.id !== sessions.Routed()?.id) return;
      const { entry, trace, now, duration } = state(s);
      const pal = palette.resolve(ctx.GetService("Theme"));
      const pad = props.width < 380 ? 12 : 16;
      const width = Math.max(1, (props.width || 440) - 2 * pad);
      const status = !trace
        ? undefined
        : trace.status === "running"
          ? "running"
          : trace.totals.errors || trace.status === "error"
            ? "error"
            : "ok";
      const top = [
        ui.row({ w: "full", align: "center", gap: 8 }, [
          ui.text(status ? STATUS[status].glyph : "◌", strong, {
            color: status ? STATUS[status].color : "text-faint",
          }),
          ui.text(trace ? ms(duration) : "—", {
            size: 16,
            weight: "medium",
            lineHeight: 20,
            tracking: -0.04,
            tabular: true,
            color: "text-chrome",
          }),
          ui.text(
            trace
              ? trace.status === "running"
                ? "En cours"
                : status === "error"
                  ? "Terminé avec erreurs"
                  : "Terminé"
              : "Aucune action enregistrée",
            body,
            { color: "text-muted", truncate: true, shrink: true, minW: 0 },
          ),
          ui.spacer(),
          ui.button({
            key: "trajectoire-read",
            text: entry.busy ? "Lecture…" : "Actualiser",
            variant: "ghost-muted",
            size: "small",
            onPress: () => {
              read(s, true);
              fire();
            },
          }),
        ]),
      ];
      if (!trace) {
        top.push(
          ui.text(
            entry.failed
              ? "Le plugin serveur ne répond pas. Vérifiez qu’il figure dans « plugins » de la config OpenCode, puis redémarrez OpenCode."
              : "La trajectoire apparaît dès la prochaine action de l’IA dans cette session.",
            sub,
            { color: entry.failed ? "status-warning" : "text-muted" },
          ),
        );
        return ui.col({ w: "full", h: "full", px: pad, pt: 12, gap: 10 }, top);
      }
      const tk = trace.totals.tokens;
      top.push(
        ui.text(
          [
            trace.agent,
            trace.model,
            plural(trace.turns.length, "tour"),
            plural(trace.totals.tools, "outil"),
            trace.totals.errors ? plural(trace.totals.errors, "erreur") : undefined,
            `${count(tk.input + tk.output + tk.reasoning)} tokens`,
            trace.totals.cost > 0
              ? ctx.GetService("I18n").Number(trace.totals.cost, { style: "currency" })
              : undefined,
          ]
            .filter(Boolean)
            .join(" · "),
          sub,
          { color: "text-muted" },
        ),
      );
      top.push(toolbar(trace));
      const list = records(trace);
      top.push(...frise(trace, pal, width, now));
      const rows = ledger(list, trace, pal, now);
      if (trace.dropped)
        rows.unshift(
          ui.text(`${plural(trace.dropped, "action ancienne")} non conservée(s)`, micro, {
            color: "text-faint",
          }),
        );
      return ui.col({ w: "full", h: "full", pt: props.placement === "mobile" ? 0 : 6 }, [
        ui.col({ w: "full", px: pad, pt: 10, pb: 10, gap: 10, shrink: false }, top),
        ui.box({ w: "full", h: 0.5, fill: "border-weak" }),
        ui.col({ w: "full", grow: 1, minH: 0, scrollY: true }, [
          ui.col({ w: "full", px: pad, pt: 10, pb: 18, gap: 8 }, rows),
        ]),
      ]);
    },
  });
});
