// Native Rune window plugin: a navigable trajectory of the agent.
// Visual language: the native Context tab of OpenCode Rune (tab.js, tab_charts.js,
// tab_ledger.js, tab_shared.js) — same typography, cards, rails, ledger rows and dimming.
// Behaviour: DeepSeek Harness's trajectory (turn ledger, three-lane timeline, inspector).
// The server plugin records events; this file only draws them.
const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const palette = require("./palette");

// Typography and dividers from Context's tab_shared.js.
const LINE = Object.freeze({ size: 13, weight: "regular", lineHeight: 16, tracking: -0.04 });
const LINE_MED = Object.freeze({ size: 13, weight: "medium", lineHeight: 16, tracking: -0.04 });
const SUB = Object.freeze({ size: 12, weight: "regular", lineHeight: 16, tracking: -0.02 });
const MICRO = Object.freeze({ size: 11, weight: "regular", lineHeight: 14, tracking: 0.02 });
const AXIS = Object.freeze({ size: 10, tabular: true });
const DIVIDER = Object.freeze({ w: "full", h: 0.5, fill: "border-weak" });
const DIVIDER_STRONG = Object.freeze({ w: "full", h: 0.5, fill: "border-base" });
const CARD = Object.freeze({
  w: "full",
  radius: 6,
  fill: "bg-base",
  border: "border-base",
  borderWidth: 0.5,
  pad: 0.5,
});
const TRAY = Object.freeze({
  w: "full",
  px: 10,
  pt: 8,
  pb: 5,
  gap: 4,
  radius: 6,
  fill: "surface-1",
  border: "border-weak",
  borderWidth: 0.5,
});
const CORNER = 5.5;
const DIM_SEL = 0.54;

const RPC = "erwan.opencode-trajectoire";
const POLL_MS = 1500;
const INSPECT_LINES = 12;

// Canonical Desktop icons, as in Context's CAT_ICON.
const CAT_ICON = {
  shell: "console",
  agents: "branch-out",
  codemode: "code",
  files: "file-document",
  chat: "speech-bubble",
  reasoning: "brain",
  skills: "graduation-cap",
  cm_catalog: "bullet-list",
  mcp: "mcp",
  media: "globe",
  compaction: "archive",
  reserve: "lock",
};
const KIND_ICON = {
  user: "comment",
  reasoning: "brain",
  text: "speech-bubble",
  permission: "lock",
  subagent: "branch-out",
  compaction: "archive",
  retry: "warning",
};
const KIND = {
  user: "Demande",
  step: "Requête",
  reasoning: "Réflexion",
  text: "Réponse",
  tool: "Outil",
  permission: "Permission",
  skill: "Skill",
  shell: "Shell",
  subagent: "Sous-agent",
  compaction: "Compaction",
  retry: "Nouvel essai",
};
const DONE = { running: "En cours", ok: "Terminé", error: "Terminé avec erreurs" };
const STATUS = { running: "En cours", waiting: "En attente", ok: "Réussi", error: "Erreur" };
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
const LANES = [
  { id: "input", label: "Entrée", kinds: ["user", "permission", "skill", "compaction", "retry"] },
  { id: "model", label: "Modèle", kinds: ["step"] },
  { id: "tools", label: "Outils", kinds: ["tool", "shell", "subagent"] },
];

const plural = (n, word) => `${n} ${word}${n > 1 ? "s" : ""}`;
const compact = (arr) => arr.filter(Boolean);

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

const pct = (r) =>
  r <= 0
    ? "0%"
    : r < 0.001
      ? "<0.1%"
      : r < 0.1
        ? `${(r * 100).toFixed(1)}%`
        : `${Math.round(r * 100)}%`;
const isInstant = (s) => s.end !== undefined && s.end === s.start;
const dur = (s, now) => (s.end ?? now) - s.start;
const title = (s) =>
  s.kind === "tool" || s.kind === "skill" || s.kind === "subagent" ? s.name : s.detail || s.name;
const iconOf = (s) => KIND_ICON[s.kind] || CAT_ICON[s.category] || "bullet-list";

function rText(text, w, props) {
  return ui.row({ w, justify: "end", align: "center", shrink: false }, [ui.text(text, props)]);
}

function inlineDot() {
  return ui.box({ w: 2, h: 2, center: true, shrink: false }, [
    ui.box({ w: 2, h: 2, radius: 1, fill: "icon-weak" }),
  ]);
}

const hGap = (w) => ui.box({ w, h: 1, shrink: false });

// Context's modeBtn: quiet 11 px toggles in section headers.
function modeBtn(key, label, active, onPress, help, disabled = false) {
  return ui.row(
    {
      key,
      role: "button",
      focusable: true,
      h: 18,
      minW: 18,
      px: 4,
      align: "center",
      justify: "center",
      radius: 3,
      cursor: disabled ? "default" : "pointer",
      hover: disabled ? undefined : "surface-hover",
      hoverTransition: 0.14,
      label: help || label,
      help: help || label,
      selected: active,
      disabled,
      onPress: disabled ? undefined : onPress,
    },
    [
      ui.text(label, {
        size: 11,
        weight: active ? "medium" : "regular",
        lineHeight: 14,
        color: active ? "text-muted" : "text-faint",
        opacity: disabled ? 0.35 : active ? 0.92 : 0.6,
        noWrap: true,
      }),
    ],
  );
}

function sectionHeader(left, right, props, stacked = false) {
  // Narrow panels put the controls on their own line instead of letting them overflow.
  if (stacked && right)
    return ui.col({ w: "full", gap: 2, ...props }, [
      ui.row({ w: "full", h: 20, align: "center" }, [left]),
      ui.row({ w: "full", justify: "end", minW: 0 }, [right]),
    ]);
  return ui.row(
    { w: "full", h: 20, align: "center", justify: "between", gap: 8, ...props },
    right ? [left, right] : [left],
  );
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
    zoom: 1,
    pan: 0,
    hover: undefined,
    tab: undefined,
    wrap: true,
  };
  // Full inputs and outputs fetched on demand, by "session\nspan".
  const details = new Map();
  const dialog = ctx.GetService("Dialog");
  // A transparent pixel: the frieze's pointer layer is a surface, the only node that hears
  // the wheel, trackpad pinches and raw pointer moves.
  let blankImage;
  const blank = () => {
    if (blankImage === undefined) {
      try {
        blankImage = ctx.GetService("Images")?.FromRgba(new Uint8Array(4), 1, 1) ?? null;
      } catch {
        blankImage = null;
      }
    }
    return blankImage;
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
        entry.loaded = true;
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

  function fullDetail(s, sessionId, span) {
    if (!span.truncated) return { state: "ready", data: span };
    const key = `${sessionId}\n${span.id}`;
    let entry = details.get(key);
    if (!entry) {
      entry = { state: "loading", data: span };
      details.set(key, entry);
      task.defer(async () => {
        try {
          const response = await server.RpcAsync(
            RPC,
            "detail",
            { sessionID: sessionId, spanId: span.id },
            { server: s.serverId, directory: s.directory, timeout: 15 },
          );
          const data = response.json?.output?.detail;
          if (!response.ok || !data) throw new Error("detail");
          entry.data = { ...span, ...data };
          entry.state = "ready";
        } catch {
          entry.state = "failed";
        }
        if (!disposed) fire();
      });
    }
    return entry;
  }

  function openDetail(id) {
    view.selected = id;
    view.tab = undefined;
    dialog?.Open("detail", { id });
    fire();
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

  const statusOf = (trace) =>
    !trace
      ? undefined
      : trace.status === "running"
        ? "running"
        : trace.totals.errors || trace.status === "error"
          ? "error"
          : "ok";

  // Ordered records the user can navigate, after the active filter; subagent records follow
  // their parent call so Previous/Next walks the tree in reading order.
  function records(trace) {
    const filter = FILTERS.find((f) => f.id === view.filter) || FILTERS[0];
    const kids = new Map((trace.children || []).map((c) => [c.sessionId, c]));
    const out = [];
    for (const span of trace.spans) {
      if (span.kind === "step" || span.parentSpanId) continue;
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
    }
    for (const span of trace.spans)
      if (
        span.kind === "subagent" &&
        span.parentSpanId &&
        !trace.spans.some((x) => x.id === span.parentSpanId) &&
        filter.test(span)
      )
        out.push({ span, depth: 0, turn: span.turn });
    return out;
  }

  // ---------------------------------------------------------------- header button
  ctx.AddSlot({
    id: "meter",
    at: "session.header",
    order: 12,
    render: (_v, props) => {
      const s = sessions.Routed();
      if (!s || props.active === false || (props.sessionId && props.sessionId !== s.id)) return;
      const { trace, duration } = state(s);
      const st = statusOf(trace);
      const label = trace
        ? `Trajectoire : ${plural(trace.totals.steps, "étape")}, ${plural(trace.totals.tools, "outil")}, ${ms(duration)}${trace.totals.errors ? `, ${plural(trace.totals.errors, "erreur")}` : ""}`
        : "Trajectoire de l’IA";
      const lead =
        st === "running"
          ? ui.loader({ size: 14 })
          : ui.icon(st === "error" ? "warning" : "timeline", {
              size: 14,
              color: st === "error" ? "status-danger" : "icon-weak",
            });
      const children = [lead];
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

  // ---------------------------------------------------------------- 1. header + rail
  function header(trace, entry, pal, duration, s, width = 400) {
    const st = statusOf(trace);
    const lead =
      st === "running"
        ? ui.loader({ size: 16 })
        : ui.icon(st === "error" ? "warning" : "check", {
            size: 16,
            color: st === "error" ? "status-danger" : "icon-base",
          });
    const actions = trace.spans.filter((x) => x.kind !== "step").length;
    const headTop = ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.row(
        {
          align: "center",
          gap: 0,
          shrink: true,
          minW: 0,
          label: `${STATUS[st]}, ${ms(duration)}, ${plural(actions, "action")}`,
          help: STATUS[st],
        },
        compact([
          lead,
          hGap(7),
          ui.text(ms(duration), {
            size: 16,
            weight: "medium",
            lineHeight: 20,
            tracking: -0.04,
            tabular: true,
            color: "text-chrome",
            noWrap: true,
          }),
          hGap(7),
          inlineDot(),
          hGap(7),
          ui.text(DONE[st], {
            ...LINE_MED,
            color: st === "error" ? "status-danger" : "text-chrome",
            truncate: true,
            shrink: true,
            minW: 0,
          }),
          width >= 320 && hGap(7),
          width >= 320 && inlineDot(),
          width >= 320 && hGap(7),
          width >= 320 &&
            ui.text(plural(actions, "action"), {
              ...LINE,
              tabular: true,
              color: "text-muted",
              truncate: true,
              shrink: true,
              minW: 0,
            }),
        ]),
      ),
      ui.row(
        {
          key: "trajectoire-read",
          role: "button",
          focusable: true,
          h: 24,
          px: 7,
          center: true,
          radius: 4,
          hover: "surface-hover",
          hoverTransition: 0.18,
          label: "Actualiser la trajectoire",
          help: "Actualiser la trajectoire",
          onPress: () => {
            read(s, true);
            fire();
          },
        },
        [
          ui.text(entry.busy ? "Lecture…" : "Actualiser", {
            size: 11,
            color: "text-faint",
            noWrap: true,
          }),
        ],
      ),
    ]);
    // Rail: where the time went, by category, like Context's share bar.
    const by = new Map();
    for (const x of trace.spans) {
      if (x.kind === "step" || x.kind === "text" || x.parentSpanId) continue;
      by.set(x.category, (by.get(x.category) || 0) + Math.max(1, dur(x, Date.now())));
    }
    const segs = [...by.entries()].sort((a, b) => b[1] - a[1]);
    const total = segs.reduce((a, b) => a + b[1], 0) || 1;
    const rail = ui.frame(
      {
        key: "u-rail",
        w: "full",
        h: 8,
        shrink: false,
        help: segs.map(([c, v]) => `${palette.cat(pal, c).short} ${pct(v / total)}`).join(" · "),
      },
      [
        ui.box({ pin: { left: 0, right: 0, top: 2 }, h: 4, radius: 1.5, fill: "surface-2" }),
        ui.row(
          { pin: { left: 0, right: 0, top: 2 }, h: 4, gap: 1, align: "center" },
          segs.map(([c, v]) =>
            ui.box({
              key: `rs-${c}`,
              grow: v,
              h: 4,
              radius: 1,
              fill: palette.cat(pal, c).dotHex,
              opacity: 0.92,
            }),
          ),
        ),
      ],
    );
    const tk = trace.totals.tokens;
    const meta = ui.text(
      compact([
        trace.agent,
        trace.model,
        `${count(tk.input + tk.cacheRead + tk.cacheWrite)} lus`,
        `${count(tk.output + tk.reasoning)} générés`,
        trace.totals.cost > 0
          ? ctx.GetService("I18n").Number(trace.totals.cost, { style: "currency" })
          : undefined,
      ]).join(" · "),
      { ...MICRO, tabular: true, color: "text-faint", truncate: true, shrink: true, minW: 0 },
    );
    return ui.col({ key: "u-head", w: "full", gap: 8 }, [headTop, rail, meta]);
  }

  // ---------------------------------------------------------------- 2. timeline tray
  // DeepSeek Harness's overview in Context's tray: three named lanes, bars at their real
  // start and duration, idle pauses compressed, turn bands above, a 10 px axis below.
  // The plot is a window over the whole session: zoom narrows it, pan moves it.
  const LABEL_W = 44;
  const BAR_H = 6;
  const HIT_H = 10;
  const ZOOM_MAX = 64;

  function friseRecords(trace) {
    const filter = FILTERS.find((x) => x.id === view.filter) || FILTERS[0];
    return trace.spans
      .filter((x) => LANES.some((l) => l.kinds.includes(x.kind)))
      .filter((x) => x.kind === "step" || view.filter === "all" || filter.test(x))
      .sort((a, b) => a.start - b.start);
  }

  function projection(spans, now, width) {
    const IDLE_MS = 2000;
    const GAP_PX = 6;
    if (view.equal) {
      const slot = width / Math.max(1, spans.length);
      const index = new Map(spans.map((x, i) => [x.id, i]));
      return {
        x: (x) => (index.get(x.id) ?? 0) * slot,
        w: () => Math.max(2, Math.min(slot - 1, 8 * view.zoom)),
        t: (px) => Math.min(spans.length, Math.max(0, Math.floor(px / slot))),
        busy: [],
      };
    }
    const busy = [];
    for (const x of spans) {
      const e = Math.max(x.start + 1, x.end ?? now);
      const last = busy[busy.length - 1];
      if (last && x.start <= last.end + IDLE_MS) last.end = Math.max(last.end, e);
      else busy.push({ start: x.start, end: e });
    }
    const gaps = Math.max(0, busy.length - 1) * GAP_PX;
    const total = busy.reduce((sum, r) => sum + (r.end - r.start), 0) || 1;
    const scale = Math.max(0, width - gaps) / total;
    const at = (t) => {
      let pos = 0;
      for (const r of busy) {
        if (t <= r.end) return pos + Math.max(0, t - r.start) * scale;
        pos += (r.end - r.start) * scale + GAP_PX;
      }
      return Math.min(width, pos - GAP_PX);
    };
    // Inverse of at(): the session time under a plot position, for the axis.
    const t = (px) => {
      let pos = 0;
      for (const r of busy) {
        const w = (r.end - r.start) * scale;
        if (px <= pos + w) return r.start + Math.max(0, px - pos) / scale;
        pos += w + GAP_PX;
        if (px < pos) return r.end;
      }
      return busy.length ? busy[busy.length - 1].end : 0;
    };
    return {
      x: (x) => at(x.start),
      w: (x) => Math.max(2, at(Math.max(x.start + 1, x.end ?? now)) - at(x.start)),
      t,
      busy,
    };
  }

  function laneRows(items, width) {
    // Parallel records go to extra sub-rows; bars widened to 2 px may touch without overlapping.
    const rows = [];
    for (const it of items) {
      let row = rows.find((r) => r.cursor <= it.x + 3);
      if (!row) {
        row = { cursor: 0, cells: [], hits: [] };
        rows.push(row);
      }
      const x = Math.max(it.x, row.cursor);
      if (x >= width) continue;
      if (x > row.cursor) row.cells.push(ui.box({ w: x - row.cursor, h: HIT_H }));
      const w = Math.max(1, Math.min(it.w - (x - it.x), width - x));
      row.cells.push(it.node(w));
      row.hits.push({ x, w, span: it.span });
      row.cursor = x + w;
    }
    return rows.length ? rows : [{ cells: [], hits: [] }];
  }

  const clampPan = (pan, zoom) => Math.min(Math.max(0, 1 - 1 / zoom), Math.max(0, pan));

  // Zooms around a point of the window (0 = left edge, 1 = right edge), keeping it in place.
  function zoomTo(zoom, anchor = 0.5) {
    const next = Math.min(ZOOM_MAX, Math.max(1, zoom));
    const at = view.pan + anchor / view.zoom;
    view.pan = clampPan(at - anchor / next, next);
    view.zoom = next;
    fire();
  }

  function panBy(windows) {
    view.pan = clampPan(view.pan + windows / view.zoom, view.zoom);
    fire();
  }

  // Shows a span of the session (fractions of the whole plot), with a little margin.
  function frame(x0, x1) {
    const span = Math.max(1 / ZOOM_MAX, (x1 - x0) * 1.1);
    view.zoom = Math.min(ZOOM_MAX, Math.max(1, 1 / span));
    view.pan = clampPan((x0 + x1) / 2 - 0.5 / view.zoom, view.zoom);
  }

  function fitAll() {
    view.zoom = 1;
    view.pan = 0;
    fire();
  }

  function select(trace, sp) {
    view.selected =
      sp.kind === "step" ? (trace.spans.find((x) => x.stepId === sp.id)?.id ?? sp.id) : sp.id;
    view.folded.delete(sp.turn);
    fire();
  }

  function hover(id) {
    return (ev) => {
      const entered = ev?.entered !== false;
      if (entered && view.hover !== id) view.hover = id;
      else if (!entered && view.hover === id) view.hover = undefined;
      else return;
      fire();
    };
  }

  function frise(trace, pal, width, now, list) {
    const spans = friseRecords(trace);
    if (!spans.length) return [];
    // The tray's padding and hairline border, then the lane labels.
    const plotW = Math.max(40, Math.floor(width - 22 - LABEL_W - 6));
    const fullW = plotW * view.zoom;
    const proj = projection(spans, now, fullW);
    view.pan = clampPan(view.pan, view.zoom);
    const offset = view.pan * fullW;
    // A selection made elsewhere (ledger, keyboard) is brought into the window.
    const target = spans.find((x) => x.id === view.selected);
    if (target && view.selected !== view.shown && view.zoom > 1) {
      const x0 = proj.x(target) - offset;
      const x1 = x0 + proj.w(target);
      if (x1 < 0 || x0 > plotW)
        view.pan = clampPan((proj.x(target) - plotW / 2) / fullW, view.zoom);
    }
    view.shown = view.selected;
    const off = view.pan * fullW;
    const inWindow = (x) => proj.x(x) + proj.w(x) >= off && proj.x(x) <= off + plotW;
    const focus = view.focusTurn;
    const sel = view.selected;
    const hov = view.hover;
    const color = (x) => {
      if (x.status === "error") return "status-danger";
      if (x.kind === "step") return palette.cat(pal, "agents").dotHex;
      if (x.kind === "user") return palette.cat(pal, "chat").dotHex;
      if (x.kind === "permission") return palette.cat(pal, "reserve").dotHex;
      return palette.cat(pal, x.category).dotHex;
    };
    const linked = (x, id) =>
      id !== undefined &&
      (id === x.id ||
        (x.kind === "step" && trace.spans.some((y) => y.id === id && y.stepId === x.id)));
    const bar = (x) => (w) => {
      const isSel = linked(x, sel);
      const isHov = linked(x, hov);
      const dim =
        !isHov &&
        ((focus !== undefined && x.turn !== focus) ||
          (hov !== undefined && !isHov) ||
          (hov === undefined && sel !== undefined && !isSel));
      const label = `${KIND[x.kind]} ${title(x)} · ${isInstant(x) ? "instantané" : ms(dur(x, now))} · ${STATUS[x.status]}`;
      const fill = isSel ? "surface-inverse" : color(x);
      const visual =
        x.kind === "step" && x.firstToken && !isSel
          ? (() => {
              // A model request shows its wait for the first token lighter, like DeepSeek's TTFT split.
              const ttft = Math.min(
                w - 1,
                Math.max(1, (w * (x.firstToken - x.start)) / Math.max(1, dur(x, now))),
              );
              return ui.row({ w, h: BAR_H }, [
                ui.box({ w: ttft, h: BAR_H, radius: 1, fill, opacity: 0.4 }),
                ui.box({ w: Math.max(1, w - ttft), h: BAR_H, radius: 1, fill }),
              ]);
            })()
          : ui.box({ w, h: BAR_H, radius: 1, fill });
      return ui.row(
        {
          key: `fr-${x.id}`,
          role: "button",
          focusable: true,
          w,
          h: HIT_H,
          align: "center",
          cursor: "pointer",
          opacity: dim ? 0.28 : isHov || isSel ? 1 : 0.88,
          outline: isHov && !isSel ? "text-chrome" : undefined,
          outlineWidth: 1,
          radius: 1,
          label,
          help: `${label}\n+${ms(x.start - trace.start)}${x.firstToken ? ` · 1er token après ${ms(x.firstToken - x.start)}` : ""}\nClic : inspecter · Entrée : détail complet`,
          onHover: hover(x.id),
          onPress: () => select(trace, x),
        },
        [visual],
      );
    };
    // Where each bar sits in the plot, for the pointer layer's hit tests.
    const hits = [];
    let laneTop = 0;
    const lanes = LANES.map((lane) => {
      const items = spans
        .filter((x) => lane.kinds.includes(x.kind) && inWindow(x))
        .map((x) => {
          const x0 = proj.x(x) - off;
          return { x: Math.max(0, x0), w: proj.w(x) + Math.min(0, x0), node: bar(x), span: x };
        });
      const rows = laneRows(items, plotW);
      rows.forEach((r, i) => {
        for (const h of r.hits) hits.push({ ...h, y: laneTop + 2 + i * HIT_H });
      });
      laneTop += Math.max(HIT_H + 4, rows.length * HIT_H + 4);
      return ui.row({ w: "full", gap: 6, align: "start" }, [
        ui.row({ w: LABEL_W, h: HIT_H + 4, align: "center", justify: "end", shrink: false }, [
          ui.text(lane.label, { ...AXIS, color: "text-faint", noWrap: true }),
        ]),
        ui.col(
          { w: plotW, gap: 0, pt: 2, pb: 2, shrink: false },
          rows.map((r) => ui.row({ w: plotW, h: HIT_H, gap: 0, align: "center" }, r.cells)),
        ),
      ]);
    });
    const bands = [];
    let cursor = 0;
    for (const turn of trace.turns) {
      const own = spans.filter((x) => x.turn === turn.n);
      if (!own.length) continue;
      const a0 = Math.min(...own.map(proj.x)) - off;
      const a1 = Math.max(...own.map((x) => proj.x(x) + proj.w(x))) - off;
      if (a1 < 0 || a0 > plotW) continue;
      const x0 = Math.max(0, a0);
      const x1 = Math.min(plotW, a1);
      if (x0 > cursor) bands.push(ui.box({ w: x0 - cursor, h: 16 }));
      const w = Math.min(plotW - Math.max(x0, cursor), Math.max(14, x1 - Math.max(x0, cursor)));
      if (w <= 0) continue;
      const active = focus === turn.n;
      bands.push(
        ui.row(
          {
            key: `band-${turn.n}`,
            role: "button",
            focusable: true,
            w,
            h: 16,
            px: 4,
            radius: 3,
            align: "center",
            cursor: "pointer",
            fill: active ? "surface-3" : "surface-2",
            hover: "surface-hover",
            hoverTransition: 0.14,
            label: active
              ? `Tour ${turn.n} isolé ; revenir à toute la session`
              : `Isoler et cadrer le tour ${turn.n}`,
            help: `${turn.prompt || `Tour ${turn.n}`}\n${active ? "Clic : revenir à toute la session" : "Clic : isoler et cadrer ce tour"}`,
            selected: active,
            onPress: () => {
              if (active) {
                view.focusTurn = undefined;
                view.zoom = 1;
                view.pan = 0;
              } else {
                view.focusTurn = turn.n;
                view.folded.delete(turn.n);
                frame((a0 + off) / fullW, (a1 + off) / fullW);
              }
              fire();
            },
          },
          [
            ui.text(w > 40 ? `Tour ${turn.n}` : `T${turn.n}`, {
              ...AXIS,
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
    const axisAt = (px) =>
      view.equal
        ? `#${Math.round(proj.t(px)) + 1}`
        : px <= 0
          ? "0 s"
          : ms(proj.t(px) - trace.start);
    const zoomed = view.zoom > 1;
    const hdr = sectionHeader(
      ui.text("Frise", { ...SUB, color: "text-muted" }),
      ui.row({ gap: 2, align: "center", wrap: true, justify: "end", shrink: true, minW: 0 }, [
        modeBtn(
          "zoom-out",
          "−",
          false,
          () => zoomTo(view.zoom / 2),
          "Dézoomer (flèche bas)",
          !zoomed,
        ),
        ui.row({ w: 30, justify: "center", shrink: false }, [
          ui.text(`×${view.zoom < 10 ? Math.round(view.zoom * 10) / 10 : Math.round(view.zoom)}`, {
            ...AXIS,
            color: zoomed ? "text-muted" : "text-faint",
            noWrap: true,
          }),
        ]),
        modeBtn(
          "zoom-in",
          "+",
          false,
          () => zoomTo(view.zoom * 2),
          "Zoomer (flèche haut)",
          view.zoom >= ZOOM_MAX,
        ),
        modeBtn(
          "zoom-fit",
          "Ajuster",
          false,
          () => {
            view.focusTurn = undefined;
            fitAll();
          },
          "Voir toute la session (Début)",
          !zoomed && view.focusTurn === undefined,
        ),
        ui.box({ w: 6, shrink: false }),
        modeBtn(
          "mode-time",
          "Temps",
          !view.equal,
          () => {
            view.equal = false;
            fire();
          },
          "Frise en temps réel, pauses compressées",
        ),
        modeBtn(
          "duration-mode",
          "Séquence",
          view.equal,
          () => {
            view.equal = !view.equal;
            fire();
          },
          "Frise en séquence, une colonne par action",
        ),
      ]),
      undefined,
      width < 340,
    );
    // Overview of the whole session with the visible window, draggable when zoomed.
    const overview = zoomed
      ? ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ w: LABEL_W, shrink: false }),
          ui.frame(
            {
              key: "frise-overview",
              role: "slider",
              focusable: true,
              w: plotW,
              h: 8,
              shrink: false,
              cursor: "grab",
              label: `Position de la fenêtre : ${Math.round(view.pan * 100)} %`,
              help: "Glisser pour parcourir la session",
              onDrag: (ev) => {
                if (typeof ev?.fx !== "number") return;
                view.pan = clampPan(ev.fx - 0.5 / view.zoom, view.zoom);
                fire();
              },
            },
            [
              ui.box({ pin: { left: 0, right: 0, top: 3 }, h: 2, radius: 1, fill: "surface-3" }),
              ui.box({
                key: "frise-window",
                pin: { left: Math.round(view.pan * plotW), top: 0 },
                w: Math.max(6, plotW / view.zoom),
                h: 8,
                radius: 2,
                fill: "text-faint",
                opacity: 0.55,
              }),
            ],
          ),
        ])
      : null;
    const PLOT_X = LABEL_W + 6;
    const hovered = view.hover && trace.spans.find((x) => x.id === view.hover);
    const anchorAt = (x) => Math.min(1, Math.max(0, (x - PLOT_X) / plotW));
    // The bar under a point, with a little slack around thin ones.
    const hitAt = (x, y) => {
      const px = x - PLOT_X;
      let best;
      let bestD = 5;
      for (const h of hits) {
        if (y < h.y - 1 || y > h.y + HIT_H + 1) continue;
        const d = px < h.x ? h.x - px : px > h.x + h.w ? px - h.x - h.w : 0;
        if (d < bestD) {
          best = h.span;
          bestD = d;
        }
      }
      return best;
    };
    const panPx = (px) => {
      view.pan = clampPan(view.pan + px / fullW, view.zoom);
      fire();
    };
    // Wheel, trackpad and pinch: Ctrl or Cmd (a trackpad pinch arrives that way) zooms at the
    // pointer, a horizontal swipe or Shift + wheel pans, a plain wheel pans once zoomed in.
    const onWheel = (ev) => {
      if (!ev) return;
      const dx = Number(ev.dx) || 0;
      const dy = Number(ev.dy) || 0;
      if (ev.ctrl || ev.mod || ev.meta) {
        if (!dy) return;
        const k = ev.precise ? 0.01 : 0.004;
        zoomTo(view.zoom * Math.exp(-dy * k), anchorAt(ev.x ?? PLOT_X + plotW / 2));
      } else if (ev.shift) panPx(dx || dy);
      else if (Math.abs(dx) > Math.abs(dy)) panPx(dx);
      else if (view.zoom > 1 && dy) panPx(dy);
    };
    // Mouse, pen and touch: drag pans, a tap selects, a double tap opens the detail of a bar
    // or zooms in on empty space (Shift: zooms out).
    const onDown = (ev) => {
      view.press = { x: ev?.x ?? 0, pan: view.pan, moved: false };
    };
    const onMove = (ev) => {
      if (!ev) return;
      const p = view.press;
      if (p && ev.buttons === 0) view.press = undefined;
      else if (p) {
        const dx = ev.x - p.x;
        if (!p.moved && Math.abs(dx) < 4) return;
        p.moved = true;
        if (view.zoom <= 1) return;
        view.drag = true;
        view.pan = clampPan(p.pan - dx / fullW, view.zoom);
        fire();
        return;
      }
      const id = hitAt(ev.x, ev.y)?.id;
      if (id !== view.hover) {
        view.hover = id;
        fire();
      }
    };
    const onUp = (ev) => {
      const p = view.press;
      view.press = undefined;
      view.drag = undefined;
      if (!p || p.moved || !ev) {
        fire();
        return;
      }
      const hit = hitAt(ev.x, ev.y);
      const at = system.Now();
      const last = view.tap;
      const double = last && at - last.at < 400 && Math.abs(last.x - ev.x) < 8;
      view.tap = double ? undefined : { at, x: ev.x };
      if (double && hit) openDetail(hit.id);
      else if (double) zoomTo(ev.shift ? view.zoom / 2 : view.zoom * 2, anchorAt(ev.x));
      else if (hit) select(trace, hit);
      else fire();
    };
    function pointerLayer() {
      const image = blank();
      if (!image) return null;
      return ui.surface({
        key: "frise-pointer",
        image,
        fit: "fill",
        pin: { left: 0, right: 0, top: 0, bottom: 0 },
        cursor: view.drag ? "grabbing" : view.hover ? "pointer" : zoomed ? "grab" : "default",
        label: "Zone de la frise",
        help: "Ctrl + molette ou pincer : zoomer · Maj + molette, balayer ou glisser : défiler · double-clic : zoomer ici",
        onScroll: onWheel,
        onPointerDown: onDown,
        onPointerMove: onMove,
        onPointerUp: onUp,
      });
    }
    const keys = (ev) => {
      const name = ev?.keyName;
      const i = list.findIndex((r) => r.span.id === view.selected);
      if (name === "+" || name === "=") zoomTo(view.zoom * 2, anchorOf(spans, proj, off, plotW));
      else if (name === "-") zoomTo(view.zoom / 2, anchorOf(spans, proj, off, plotW));
      else if (name === "0") {
        view.focusTurn = undefined;
        fitAll();
      } else if (name === "ArrowUp") zoomTo(view.zoom * 2, anchorOf(spans, proj, off, plotW));
      else if (name === "ArrowDown") zoomTo(view.zoom / 2, anchorOf(spans, proj, off, plotW));
      else if (name === "shift+ArrowLeft") panBy(-0.25);
      else if (name === "shift+ArrowRight") panBy(0.25);
      else if (name === "ArrowLeft" && list.length) select(trace, list[Math.max(0, i - 1)].span);
      else if (name === "ArrowRight" && list.length)
        select(trace, list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)].span);
      else if (name === "Home") {
        view.focusTurn = undefined;
        fitAll();
      } else if (name === "End" && list.length) select(trace, list[list.length - 1].span);
      else if (name === "Enter" && view.selected) openDetail(view.selected);
      else if (name === "Escape") {
        view.selected = undefined;
        view.focusTurn = undefined;
        fire();
      }
    };
    const card = ui.frame(
      {
        key: "frise",
        ...TRAY,
        role: "group",
        focusable: true,
        label:
          "Frise chronologique de la session. Flèches gauche et droite : action précédente ou suivante ; haut et bas : zoom ; Maj + flèches : défiler ; Début : tout voir ; Entrée : détail complet.",
        keys: [
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
          "shift+ArrowLeft",
          "shift+ArrowRight",
          "+",
          "=",
          "-",
          "0",
          "Home",
          "End",
          "Enter",
          "Escape",
        ],
        onKey: keys,
      },
      compact([
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.row({ w: LABEL_W, justify: "end", shrink: false }, [
            ui.text("Tours", { ...AXIS, color: "text-faint" }),
          ]),
          ui.row({ w: plotW, h: 16, gap: 0, align: "center", shrink: false }, bands),
        ]),
        ui.frame(
          {
            key: "frise-plot",
            w: "full",
            onHover: (ev) => {
              if (ev?.entered === false && (view.hover || view.press)) {
                view.hover = undefined;
                view.press = undefined;
                view.drag = undefined;
                fire();
              }
            },
          },
          compact([ui.col({ w: "full", gap: 0 }, lanes), pointerLayer()]),
        ),
        overview,
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ w: LABEL_W, shrink: false }),
          ui.row({ w: plotW, gap: 6, align: "center", shrink: false }, [
            ui.text(axisAt(off), { ...AXIS, tabular: true, color: "text-faint", noWrap: true }),
            ui.text(
              hovered
                ? `${title(hovered)} · ${isInstant(hovered) ? "instantané" : ms(dur(hovered, now))} · +${ms(hovered.start - trace.start)}`
                : view.equal
                  ? "ordre des actions"
                  : zoomed
                    ? "glisser ou Maj + molette pour défiler"
                    : proj.busy.length > 1
                      ? "pauses compressées"
                      : "",
              {
                ...AXIS,
                color: hovered
                  ? hovered.status === "error"
                    ? "status-danger"
                    : "text-chrome"
                  : "text-faint",
                textAlign: "center",
                truncate: true,
                shrink: true,
                minW: 0,
                grow: 1,
              },
            ),
            ui.text(axisAt(off + plotW), {
              ...AXIS,
              tabular: true,
              color: "text-muted",
              noWrap: true,
            }),
          ]),
        ]),
      ]),
    );
    return [ui.col({ key: "sec-time", w: "full", gap: 4 }, [hdr, card])];
  }

  // Zoom keeps the selection, or the hovered record, where it is on screen.
  function anchorOf(spans, proj, off, plotW) {
    const id = view.hover ?? view.selected;
    const x = spans.find((s) => s.id === id || s.stepId === id);
    if (!x) return 0.5;
    const at = (proj.x(x) + proj.w(x) / 2 - off) / plotW;
    return at >= 0 && at <= 1 ? at : 0.5;
  }

  // ---------------------------------------------------------------- 3. ledger
  function drillField(label, value, color) {
    return ui.row({ w: "full", gap: 8, align: "start" }, [
      ui.box({ w: 64, shrink: false }, [ui.text(label, { ...MICRO, color: "text-faint" })]),
      ui.text(value, { ...SUB, color: color || "text-chrome", shrink: true, minW: 0, wrap: true }),
    ]);
  }

  function drillBlock(id, label, text, color) {
    const open = view.full.has(id);
    const all = String(text || "").split("\n");
    const shown = all.slice(0, open ? 400 : INSPECT_LINES);
    const hidden = Math.max(0, all.length - shown.length);
    return ui.col(
      { w: "full", gap: 4 },
      compact([
        ui.text(label, { ...MICRO, color: "text-faint" }),
        ui.col(
          {
            w: "full",
            radius: 4,
            fill: "bg-base",
            border: "border-weak",
            borderWidth: 0.5,
            px: 8,
            py: 6,
          },
          shown.map((l) =>
            ui.text(l || " ", { ...SUB, color: color || "text-chrome", wrap: true }),
          ),
        ),
        (hidden > 0 || open) &&
          ui.row(
            {
              key: `more-${id}`,
              role: "button",
              focusable: true,
              cursor: "pointer",
              h: 24,
              align: "center",
              hover: "surface-hover",
              hoverTransition: 0.14,
              label: open ? "Réduire" : `Afficher ${plural(hidden, "ligne")} de plus`,
              onPress: () => {
                if (open) view.full.delete(id);
                else view.full.add(id);
                fire();
              },
            },
            [
              ui.text(open ? "Réduire" : `Afficher ${plural(hidden, "ligne")} de plus`, {
                ...MICRO,
                tabular: true,
                color: "text-faint",
              }),
            ],
          ),
      ]),
    );
  }

  // Context's drilldown: the selected row opens a surface-1 panel right under it.
  function inspector(list, trace, now, width = 400) {
    const index = list.findIndex((r) => r.span.id === view.selected);
    if (index < 0) return null;
    const { span, child } = list[index];
    const go = (i) => () => {
      view.selected = list[i].span.id;
      view.folded.delete(list[i].turn);
      fire();
    };
    const nav = (key, text, enabled, onPress, label) =>
      ui.row(
        {
          key,
          role: "button",
          focusable: true,
          h: 22,
          px: 6,
          radius: 3,
          align: "center",
          hover: enabled ? "surface-hover" : undefined,
          hoverTransition: 0.14,
          cursor: enabled ? "pointer" : "default",
          disabled: !enabled,
          label,
          onPress: enabled ? onPress : undefined,
        },
        [
          ui.text(text, {
            ...MICRO,
            color: enabled ? "text-muted" : "text-faint",
            opacity: enabled ? 1 : 0.5,
            noWrap: true,
          }),
        ],
      );
    const meta = compact([
      drillField(
        "Statut",
        STATUS[span.status],
        span.status === "error" ? "status-danger" : undefined,
      ),
      drillField("Tour", String(span.turn)),
      drillField("Début", `+${ms(span.start - trace.start)}`),
      drillField("Durée", isInstant(span) ? "instantané" : ms(dur(span, now))),
      child &&
        drillField(
          "Sous-agent",
          (trace.children.find((c) => c.sessionId === child) || {}).agent || child,
        ),
      span.tokens &&
        drillField(
          "Tokens",
          `${count(span.tokens.input + span.tokens.cacheRead)} lus · ${count(span.tokens.output)} générés`,
        ),
      span.cost
        ? drillField("Coût", ctx.GetService("I18n").Number(span.cost, { style: "currency" }))
        : null,
    ]);
    const blocks = compact([
      span.error && drillBlock(`${span.id}:err`, "Erreur", span.error, "status-danger"),
      span.input && drillBlock(`${span.id}:in`, "Entrée", span.input),
      span.output && drillBlock(`${span.id}:out`, "Sortie", span.output),
      !span.input &&
        !span.output &&
        !span.error &&
        span.detail &&
        drillBlock(`${span.id}:d`, "Détail", span.detail),
    ]);
    return ui.col(
      {
        key: "inspector",
        w: "full",
        pl: width < 300 ? 14 : 33,
        pr: 12,
        pt: 6,
        pb: 10,
        gap: 8,
        fill: "surface-1",
        label: `Inspecteur : ${title(span)}`,
      },
      [
        ui.row({ w: "full", align: "center", gap: 4 }, [
          ui.text(`${KIND[span.kind]} · ${index + 1} / ${list.length}`, {
            ...MICRO,
            tabular: true,
            color: "text-faint",
            truncate: true,
            shrink: true,
            minW: 0,
            grow: 1,
          }),
          nav(
            "insp-close",
            "Fermer",
            true,
            () => {
              view.selected = undefined;
              fire();
            },
            "Fermer l’inspecteur (Échap)",
          ),
        ]),
        ui.row({ w: "full", align: "center", gap: 2, wrap: true }, [
          nav("insp-prev", "Précédent", index > 0, go(index - 1), "Enregistrement précédent (←)"),
          nav(
            "insp-next",
            "Suivant",
            index < list.length - 1,
            go(index + 1),
            "Enregistrement suivant (→)",
          ),
          ui.spacer(),
          nav(
            "insp-open",
            "Détail complet",
            true,
            () => openDetail(span.id),
            "Ouvrir le détail complet (Entrée)",
          ),
        ]),
        ui.col({ w: "full", gap: 3 }, meta),
        ...blocks,
      ],
    );
  }

  function ledgerRow(r, trace, pal, now, first, last, turnDur, width = 400) {
    const { span, depth } = r;
    const sel = view.selected;
    const isSel = sel === span.id;
    const dimmed = sel !== undefined && !isSel;
    const alpha = dimmed ? DIM_SEL : 1;
    const isAgent = span.kind === "subagent";
    const child =
      isAgent && (trace.children || []).find((c) => c.sessionId === span.childSessionId);
    const open = isAgent && view.openAgents.has(span.id);
    const st = palette.cat(pal, span.category);
    const error = span.status === "error";
    const name = title(span);
    const hint = span.kind === "tool" || span.kind === "skill" || isAgent ? span.detail : undefined;
    const time =
      span.status === "waiting"
        ? "attente"
        : span.status === "running"
          ? "…"
          : isInstant(span)
            ? ""
            : ms(dur(span, now));
    const share = isInstant(span) ? "" : pct(dur(span, now) / Math.max(1, turnDur));
    const corners =
      first && last
        ? [CORNER, CORNER, CORNER, CORNER]
        : first
          ? [CORNER, CORNER, 0, 0]
          : last && !isSel
            ? [0, 0, CORNER, CORNER]
            : undefined;
    const label = `${KIND[span.kind]} ${name}${hint ? `, ${hint}` : ""}, ${STATUS[span.status]}${time ? `, ${time}` : ""}`;
    return ui.frame(
      {
        key: `rec-${span.id}`,
        role: "button",
        focusable: true,
        w: "full",
        h: 28,
        corners,
        fill: isSel ? "surface-1" : view.hover === span.id ? "surface-hover" : undefined,
        hover: "surface-hover",
        press: "surface-press",
        cursor: "pointer",
        onHover: hover(span.id),
        hoverTransition: 0.18,
        selected: isSel,
        label,
        help: isAgent
          ? open
            ? "Replier les actions du sous-agent"
            : "Déplier les actions du sous-agent"
          : `${KIND[span.kind]} · ${STATUS[span.status]} — clic : inspecter · Entrée : détail complet`,
        keys: ["Enter"],
        onKey: () => openDetail(span.id),
        onPress: () => {
          if (isAgent && child) {
            if (open) view.openAgents.delete(span.id);
            else view.openAgents.add(span.id);
          }
          view.selected = isSel && !isAgent ? undefined : span.id;
          fire();
        },
      },
      compact([
        !first && ui.box({ pin: { left: 0, right: 0, top: 0 }, h: 0.5, fill: "border-weak" }),
        ui.row(
          {
            pin: { left: 0, right: 0, top: 0, bottom: 0 },
            pl: 12 + depth * 16,
            pr: 12,
            gap: 8,
            align: "center",
          },
          compact([
            isAgent
              ? ui.icon(open ? "chevron-down" : "chevron-right", {
                  size: 13,
                  color: "icon-weak",
                  opacity: alpha,
                })
              : null,
            ui.icon(iconOf(span), {
              size: 13,
              color: error ? "status-danger" : isSel ? "text-chrome" : st.iconHex,
              opacity: alpha,
            }),
            ui.text(name, {
              ...(isSel ? LINE_MED : LINE),
              color: "text-chrome",
              opacity: alpha,
              truncate: true,
              // A short tool name stays whole next to a long hint; a long one gives way.
              shrink: !hint || name.length > 14,
              minW: hint ? Math.min(90, name.length * 7) : 0,
              grow: hint ? 0 : 1,
            }),
            hint
              ? ui.text(hint, {
                  size: 11,
                  lineHeight: 16,
                  tracking: -0.02,
                  color: "text-faint",
                  opacity: 0.72 * alpha,
                  truncate: true,
                  shrink: true,
                  minW: 0,
                  grow: 1,
                })
              : null,
            rText(time, 52, {
              ...LINE_MED,
              tabular: true,
              color: error ? "status-danger" : "text-chrome",
              opacity: alpha,
              noWrap: true,
            }),
            width >= 300 &&
              rText(error ? "erreur" : share, 36, {
                ...MICRO,
                tabular: true,
                color: error ? "status-danger" : "text-faint",
                opacity: alpha,
                noWrap: true,
              }),
          ]),
        ),
      ]),
    );
  }

  function requestRow(step, index, now) {
    const t = step.tokens;
    const bits = compact([
      step.name,
      t && `${count(t.input + t.cacheRead + t.cacheWrite)} lus`,
      t && `${count(t.output + t.reasoning)} générés`,
      step.firstToken && `1er token ${ms(step.firstToken - step.start)}`,
    ]);
    return ui.row(
      {
        w: "full",
        h: 22,
        pl: 12,
        pr: 12,
        gap: 8,
        align: "center",
        fill: "surface-1",
        help: bits.join(" · "),
      },
      [
        ui.text(`Requête #${index}`, { ...MICRO, color: "text-muted", noWrap: true }),
        ui.text(bits.join(" · "), {
          ...MICRO,
          tabular: true,
          color: "text-faint",
          truncate: true,
          shrink: true,
          minW: 0,
          grow: 1,
        }),
        rText(step.status === "running" ? "…" : ms(dur(step, now)), 52, {
          ...MICRO,
          tabular: true,
          color: step.status === "error" ? "status-danger" : "text-faint",
          noWrap: true,
        }),
        ui.box({ w: 36, shrink: false }),
      ],
    );
  }

  function ledger(list, trace, pal, now, width) {
    const out = [];
    const steps = trace.spans.filter((x) => x.kind === "step");
    const turnFilters = ui.row({ gap: 2, wrap: true, justify: "end", shrink: true, minW: 0 }, [
      ...FILTERS.map((f) =>
        modeBtn(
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
      modeBtn(
        "fold-turns",
        trace.turns.length > 0 && trace.turns.every((t) => view.folded.has(t.n))
          ? "Déplier"
          : "Replier",
        false,
        () => {
          const all = trace.turns.every((t) => view.folded.has(t.n));
          if (all) view.folded.clear();
          else for (const t of trace.turns) view.folded.add(t.n);
          fire();
        },
        "Replier ou déplier tous les tours",
      ),
    ]);
    out.push(
      sectionHeader(
        ui.text("Chronologie", { ...SUB, color: "text-muted" }),
        turnFilters,
        undefined,
        width < 380,
      ),
    );
    for (const turn of trace.turns) {
      if (view.focusTurn !== undefined && turn.n !== view.focusTurn) continue;
      const rows = list.filter((r) => r.turn === turn.n);
      const all = trace.spans.filter((x) => x.turn === turn.n && x.kind !== "step");
      if (!rows.length && view.filter !== "all") continue;
      const folded = view.folded.has(turn.n);
      const errors = all.filter((x) => x.status === "error").length;
      const end = turn.end ?? (trace.status === "running" ? now : (trace.end ?? now));
      const turnDur = end - turn.start;
      const hdr = ui.row(
        {
          key: `turn-${turn.n}`,
          role: "button",
          focusable: true,
          w: "full",
          h: 20,
          gap: 6,
          align: "center",
          radius: 3,
          cursor: "pointer",
          hover: "surface-hover",
          hoverTransition: 0.18,
          label: `Tour ${turn.n}, ${plural(all.length, "action")}${errors ? `, ${plural(errors, "erreur")}` : ""}, ${folded ? "replié" : "déplié"}`,
          help: turn.prompt || (folded ? "Déplier le tour" : "Replier le tour"),
          onPress: () => {
            if (folded) view.folded.delete(turn.n);
            else view.folded.add(turn.n);
            fire();
          },
        },
        compact([
          ui.icon(folded ? "chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }),
          ui.text(`Tour ${turn.n}`, { ...SUB, color: "text-muted", noWrap: true }),
          turn.prompt &&
            ui.text(turn.prompt, {
              ...SUB,
              color: "text-faint",
              truncate: true,
              shrink: true,
              minW: 0,
              grow: 1,
            }),
          !turn.prompt && ui.spacer(),
          errors > 0 &&
            ui.text(plural(errors, "erreur"), { ...MICRO, color: "status-danger", noWrap: true }),
          ui.text(`${plural(all.length, "action")} · ${ms(turnDur)}`, {
            ...MICRO,
            tabular: true,
            color: "text-faint",
            noWrap: true,
          }),
        ]),
      );
      if (folded) {
        out.push(ui.col({ key: `sec-turn-${turn.n}`, w: "full", gap: 4 }, [hdr]));
        continue;
      }
      const items = [];
      let lastStep;
      rows.forEach((r, i) => {
        const step = r.depth === 0 && r.span.stepId && steps.find((x) => x.id === r.span.stepId);
        if (step && step !== lastStep) {
          lastStep = step;
          if (items.length) items.push(ui.box(DIVIDER_STRONG));
          items.push(requestRow(step, steps.indexOf(step) + 1, now));
        }
        const firstRow = items.length === 0;
        const lastRow = i === rows.length - 1;
        items.push(ledgerRow(r, trace, pal, now, firstRow, lastRow, turnDur, width));
        if (view.selected === r.span.id) {
          const insp = inspector(list, trace, now, width);
          if (insp) items.push(insp);
        }
      });
      if (!items.length)
        items.push(
          ui.row({ w: "full", h: 28, px: 12, align: "center" }, [
            ui.text("Aucune action pour ce filtre", { ...SUB, color: "text-faint" }),
          ]),
        );
      out.push(
        ui.col({ key: `sec-turn-${turn.n}`, w: "full", gap: 4 }, [hdr, ui.col(CARD, items)]),
      );
    }
    if (trace.dropped)
      out.push(
        ui.text(`${plural(trace.dropped, "action ancienne")} non conservée(s)`, {
          ...MICRO,
          color: "text-faint",
        }),
      );
    return out;
  }

  // Context's statusCard, for loading, empty and error states.
  function statusCard(key, children) {
    return ui.col(
      {
        key,
        w: "full",
        py: 32,
        px: 16,
        center: true,
        gap: 4,
        radius: 6,
        fill: "bg-base",
        border: "border-base",
        borderWidth: 0.5,
      },
      children,
    );
  }

  // ---------------------------------------------------------------- 4. full detail dialog
  const TABS = [
    { id: "input", label: "Entrée" },
    { id: "output", label: "Sortie" },
    { id: "error", label: "Erreur" },
  ];

  function detailBody(text, tab) {
    const lines = String(text).split("\n");
    return ui.col(
      {
        key: `dlg-text-${tab}`,
        w: "full",
        grow: 1,
        minH: 0,
        radius: 4,
        fill: "bg-base",
        border: "border-weak",
        borderWidth: 0.5,
        scrollY: true,
        scrollX: !view.wrap,
      },
      [
        ui.col(
          { w: view.wrap ? "full" : undefined, px: 10, py: 8, gap: 0 },
          lines.map((l, i) =>
            ui.row({ key: `l${i}`, gap: 8, align: "start" }, [
              rText(String(i + 1), 34, {
                ...MICRO,
                mono: true,
                tabular: true,
                color: "text-faint",
                noWrap: true,
              }),
              ui.text(l || " ", {
                ...SUB,
                mono: true,
                selectable: true,
                wrap: view.wrap,
                noWrap: !view.wrap,
                color: tab === "error" ? "status-danger" : "text-chrome",
                grow: 1,
                shrink: true,
                minW: 0,
              }),
            ]),
          ),
        ),
      ],
    );
  }

  ctx.AddDialog({
    id: "detail",
    title: "Détail de l’action",
    size: "large",
    onDismiss: () => fire(),
    render: (_v, props) => {
      const s = sessions.Routed();
      if (!s) return ui.text("Aucune session", { ...SUB, color: "text-faint" });
      const { trace, now } = state(s);
      const list = trace ? records(trace) : [];
      const id = view.selected ?? props?.data?.id;
      const index = list.findIndex((r) => r.span.id === id);
      if (index < 0)
        return ui.col({ w: "full", p: 16 }, [
          ui.text("Cette action n’est plus disponible.", { ...SUB, color: "text-faint" }),
        ]);
      const span = list[index].span;
      const entry = fullDetail(s, s.id, span);
      const data = entry.data;
      const tabs = TABS.filter((t) => data[t.id]);
      const tab = tabs.find((t) => t.id === view.tab)?.id ?? (data.error ? "error" : tabs[0]?.id);
      const text = tab ? data[tab] : span.detail || "";
      const go = (i) => {
        if (i < 0 || i >= list.length) return;
        view.selected = list[i].span.id;
        view.folded.delete(list[i].turn);
        fire();
      };
      const cycle = (d) => {
        if (tabs.length < 2) return;
        const i = tabs.findIndex((t) => t.id === tab);
        view.tab = tabs[(i + d + tabs.length) % tabs.length].id;
        fire();
      };
      const lines = String(text).split("\n").length;
      return ui.frame(
        {
          key: "dlg-detail",
          w: "full",
          h: "full",
          focusable: true,
          keys: ["ArrowLeft", "ArrowRight", "Tab", "shift+Tab", "w", "ctrl+c"],
          onKey: (ev) => {
            const k = ev?.keyName;
            if (k === "ArrowLeft") go(index - 1);
            else if (k === "ArrowRight") go(index + 1);
            else if (k === "Tab") cycle(1);
            else if (k === "shift+Tab") cycle(-1);
            else if (k === "w") {
              view.wrap = !view.wrap;
              fire();
            } else if (k === "ctrl+c") system.CopyText(String(text));
          },
        },
        [
          ui.col(
            { w: "full", h: "full", p: 16, gap: 10 },
            compact([
              ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.icon(iconOf(span), {
                  size: 14,
                  color: span.status === "error" ? "status-danger" : "icon-weak",
                }),
                ui.text(title(span), {
                  ...LINE_MED,
                  color: "text-chrome",
                  truncate: true,
                  shrink: true,
                  minW: 0,
                  grow: 1,
                }),
                ui.text(`${index + 1} / ${list.length}`, {
                  ...MICRO,
                  tabular: true,
                  color: "text-faint",
                  noWrap: true,
                }),
                modeBtn(
                  "dlg-prev",
                  "◀",
                  false,
                  () => go(index - 1),
                  "Action précédente (←)",
                  index === 0,
                ),
                modeBtn(
                  "dlg-next",
                  "▶",
                  false,
                  () => go(index + 1),
                  "Action suivante (→)",
                  index === list.length - 1,
                ),
              ]),
              ui.text(
                compact([
                  KIND[span.kind],
                  STATUS[span.status],
                  `tour ${span.turn}`,
                  `+${ms(span.start - trace.start)}`,
                  isInstant(span) ? "instantané" : ms(dur(span, now)),
                  span.detail && span.detail !== title(span) ? span.detail : null,
                ]).join(" · "),
                { ...MICRO, color: "text-faint", truncate: true },
              ),
              ui.row({ w: "full", gap: 2, align: "center" }, [
                ...tabs.map((t) =>
                  modeBtn(
                    `dlg-tab-${t.id}`,
                    t.label,
                    t.id === tab,
                    () => {
                      view.tab = t.id;
                      fire();
                    },
                    `Afficher : ${t.label} (Tab)`,
                  ),
                ),
                ui.spacer(),
                ui.text(
                  entry.state === "loading"
                    ? "Chargement du texte complet…"
                    : entry.state === "failed"
                      ? "Texte complet indisponible : aperçu tronqué"
                      : plural(lines, "ligne"),
                  {
                    ...MICRO,
                    tabular: true,
                    color: entry.state === "failed" ? "status-warning" : "text-faint",
                    noWrap: true,
                  },
                ),
                modeBtn(
                  "dlg-wrap",
                  "Retour à la ligne",
                  view.wrap,
                  () => {
                    view.wrap = !view.wrap;
                    fire();
                  },
                  "Retour à la ligne automatique (W)",
                ),
                modeBtn(
                  "dlg-copy",
                  "Copier",
                  false,
                  () => system.CopyText(String(text)),
                  "Copier le texte (Ctrl+C)",
                  !text,
                ),
              ]),
              text
                ? detailBody(text, tab)
                : ui.text("Aucun contenu enregistré pour cette action.", {
                    ...SUB,
                    color: "text-faint",
                  }),
            ]),
          ),
        ],
      );
    },
  });

  ctx.AddPanel({
    id: "main",
    title: "Trajectoire",
    icon: "status",
    description: "Chronologie navigable des actions de l’IA",
    mobile: { title: "Trajectoire", order: 42, kind: "menu", icon: "status" },
    label: () =>
      ui.text("Trajectoire", {
        ...LINE,
        color: "text-muted",
        truncate: true,
        shrink: true,
        minW: 0,
      }),
    render: (_v, props) => {
      const s = sessions.Get(props.sessionId);
      if (!s || s.id !== sessions.Routed()?.id) return;
      const { entry, trace, now, duration } = state(s);
      const pal = palette.resolve(ctx.GetService("Theme"));
      const width = props.width || 440;
      const padX = width < 380 ? 14 : 20;
      const innerW = Math.max(210, Math.floor(width - padX * 2));
      const body = [];
      if (!trace) {
        if (entry.failed)
          body.push(
            statusCard("u-error", [
              ui.text("Trajectoire indisponible", { ...LINE_MED, color: "text-chrome" }),
              ui.text(
                "Le plugin serveur ne répond pas. Vérifiez qu’il figure dans « plugins » de la config OpenCode, puis rechargez le service OpenCode.",
                { ...MICRO, color: "text-faint", wrap: true, textAlign: "center" },
              ),
              ui.row(
                {
                  key: "trajectoire-read",
                  role: "button",
                  focusable: true,
                  h: 24,
                  px: 10,
                  center: true,
                  radius: 4,
                  fill: "surface-2",
                  hover: "surface-hover",
                  label: "Réessayer",
                  onPress: () => {
                    read(s, true);
                    fire();
                  },
                },
                [ui.text("Réessayer", { ...MICRO, color: "text-chrome" })],
              ),
            ]),
          );
        else if (entry.busy || (entry.version === undefined && !entry.loaded))
          body.push(
            statusCard("u-loading", [
              ui.text("Lecture de la trajectoire…", { ...SUB, color: "text-muted" }),
            ]),
          );
        else
          body.push(
            statusCard("u-empty", [
              ui.text("Aucune action pour l’instant", { ...LINE_MED, color: "text-chrome" }),
              ui.text(
                "La trajectoire apparaît dès la prochaine action de l’IA dans cette session.",
                { ...SUB, color: "text-muted", wrap: true, textAlign: "center" },
              ),
            ]),
          );
      } else {
        const list = records(trace);
        body.push(header(trace, entry, pal, duration, s, innerW));
        if (entry.failed)
          body.push(
            ui.row(
              {
                w: "full",
                minW: 0,
                px: 10,
                py: 6,
                gap: 8,
                align: "center",
                radius: 6,
                fill: "surface-1",
                border: "border-base",
                borderWidth: 0.5,
              },
              [
                ui.text("Actualisation impossible : affichage de la dernière trajectoire reçue.", {
                  ...MICRO,
                  color: "status-warning",
                  wrap: true,
                  grow: 1,
                  shrink: true,
                  minW: 0,
                }),
              ],
            ),
          );
        body.push(...frise(trace, pal, innerW, now, list));
        body.push(...ledger(list, trace, pal, now, innerW));
      }
      return ui.col(
        { key: "trajectoire-tab", w: "full", h: "full", pt: props.placement === "mobile" ? 0 : 6 },
        [
          ui.col({ key: "trajectoire-scroll", w: "full", grow: 1, minH: 0, scrollY: true }, [
            ui.col(
              { key: "trajectoire-content", w: "full", px: padX, pt: 10, pb: 18, gap: 9 },
              body,
            ),
          ]),
        ],
      );
    },
  });
});
