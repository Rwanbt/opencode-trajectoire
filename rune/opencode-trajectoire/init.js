// Native Rune window plugin. The server plugin records the trajectory; this file only draws it.
const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const palette = require("./palette");
const line = Object.freeze({ size: 13, weight: "regular", lineHeight: 16, tracking: -0.04 });
const sub = Object.freeze({ size: 12, weight: "regular", lineHeight: 16, tracking: -0.02 });
const micro = { size: 11, lineHeight: 14, tracking: 0.02, tabular: true };
const RPC = "erwan.opencode-trajectoire";
const CATEGORY = {
  files: "Fichiers",
  shell: "Shell",
  agents: "Sous-agents",
  codemode: "Code Mode",
  skills: "Skills",
  mcp: "MCP",
  media: "Web",
  reasoning: "Réflexion",
  chat: "Messages",
  reserve: "Attente",
  compaction: "Compaction",
  cm_catalog: "Autres",
};
const plural = (n, word) => `${n} ${word}${n > 1 ? "s" : ""}`;
const KIND = {
  tool: "Outil",
  reasoning: "Réflexion",
  text: "Réponse",
  permission: "Permission",
  skill: "Skill",
  shell: "Shell",
  subagent: "Sous-agent",
  compaction: "Compaction",
  retry: "Nouvel essai",
};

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

function statusColor(status) {
  return status === "error"
    ? "status-danger"
    : status === "waiting"
      ? "status-warning"
      : status === "running"
        ? "accent"
        : "text-faint";
}

function track(width, height, segments) {
  return ui.row(
    { w: width, h: height, radius: 1.5, fill: "surface-2", shrink: false, gap: 0 },
    segments.map((s) =>
      ui.box({
        w: Math.max(0, s.w),
        h: height,
        radius: s.fill ? 1.5 : 0,
        fill: s.fill || undefined,
      }),
    ),
  );
}

// Langfuse-like waterfall: the bar sits where the span ran within the whole trajectory.
function gantt(span, t0, total, now, width, tint) {
  const end = span.end ?? now;
  const left = Math.max(0, Math.min(width - 2, ((span.start - t0) / total) * width));
  const len = Math.max(2, Math.min(width - left, ((end - span.start) / total) * width));
  return track(width, 3, [{ w: left }, { w: len, fill: tint }]);
}

module.exports = plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server");
  const sessions = ctx.GetService("Sessions");
  const layout = ctx.GetService("Layout");
  const system = ctx.GetService("System");
  const changed = ctx.CreateSignal();
  const open = new Set();
  let disposed = false;
  let cache;
  ctx.Disposing.Connect(() => {
    disposed = true;
    cache = undefined;
  });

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
        const response = await server.RpcAsync(
          RPC,
          "trace",
          { sessionID: s.id },
          { server: s.serverId, directory: s.directory, timeout: 8 },
        );
        const data = response.json?.output;
        if (!response.ok || !data || !Number.isFinite(data.now)) throw new Error("trace");
        entry.data = data.trace;
        entry.offset = data.now - system.Now();
        entry.failed = false;
      } catch {
        entry.failed = true;
      }
      entry.busy = false;
      entry.next = system.Now() + (entry.data?.status === "running" ? 2000 : 15000);
      if (!disposed && entry === cache) changed.Fire();
    });
    return entry;
  }

  task.spawn(async () => {
    while (!disposed) {
      await task.wait(2);
      if (!disposed && cache) changed.Fire();
    }
  });

  function state(s) {
    const entry = read(s);
    const trace = entry.data;
    const now = system.Now() + (entry.offset || 0);
    const duration = trace
      ? (trace.status === "running" ? now : (trace.end ?? trace.updatedAt)) - trace.start
      : 0;
    return { entry, trace, now, duration };
  }

  ctx.AddSlot({
    id: "meter",
    at: "session.header",
    order: 12,
    render: (_view, props) => {
      const s = sessions.Routed();
      if (!s || props.active === false || (props.sessionId && props.sessionId !== s.id)) return;
      const { trace, duration } = state(s);
      const running = trace?.status === "running";
      const errors = trace?.totals.errors || 0;
      const title = trace
        ? `${plural(trace.totals.steps, "étape")} · ${plural(trace.totals.tools, "outil")} · ${ms(duration)}`
        : "Trajectoire de l’IA";
      const children = [
        ui.box({
          w: 7,
          h: 7,
          radius: 3.5,
          fill: errors ? "status-danger" : running ? "accent" : "icon-base",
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
            label: title,
            help: title + (errors ? ` · ${errors} erreur(s)` : ""),
            onPress: () => layout.TogglePanel("main", { sessionId: s.id, pane: "side" }),
          },
          children,
        ),
      ]);
    },
  });

  function stat(label, value, tone) {
    return ui.col({ grow: 1, minW: 0, gap: 2 }, [
      ui.text(label, micro, { color: "text-faint", truncate: true }),
      ui.text(value, sub, { color: tone || "text-chrome", tabular: true, noWrap: true }),
    ]);
  }

  function spanRow(span, ctxs) {
    const { pal, t0, total, now, bar } = ctxs;
    const tone = palette.cat(pal, span.category);
    const dur = (span.end ?? now) - span.start;
    const expanded = open.has(span.id);
    const label = span.kind === "tool" ? span.name : KIND[span.kind] || span.name;
    const row = ui.row(
      {
        key: `span-${span.id}`,
        w: "full",
        h: 30,
        px: 12,
        gap: 8,
        align: "center",
        role: "button",
        hover: "surface-hover",
        help: (span.detail || label) + (span.error ? ` · ${span.error}` : ""),
        onPress: () => {
          if (open.has(span.id)) open.delete(span.id);
          else open.add(span.id);
          changed.Fire();
        },
      },
      [
        ui.box({
          w: 6,
          h: 6,
          radius: 3,
          fill: span.status === "error" ? "status-danger" : tone.dotHex,
        }),
        ui.text(label, line, { color: "text-chrome", noWrap: true }),
        ui.text(span.detail || "", micro, {
          color: "text-faint",
          truncate: true,
          shrink: true,
          minW: 0,
        }),
        ui.spacer(),
        gantt(span, t0, total, now, bar, span.status === "error" ? "status-danger" : tone.dotHex),
        ui.row({ w: 48, justify: "end", shrink: false }, [
          ui.text(
            span.status === "waiting" ? "attente" : span.end === span.start ? "" : ms(dur),
            micro,
            { color: statusColor(span.status), noWrap: true },
          ),
        ]),
      ],
    );
    if (!expanded) return [row];
    const lines = [];
    if (span.detail) lines.push(ui.text(span.detail, micro, { color: "text-muted" }));
    if (span.error) lines.push(ui.text(span.error, micro, { color: "status-danger" }));
    if (span.tokens)
      lines.push(
        ui.text(
          count(span.tokens.input) +
            " entrée · " +
            count(span.tokens.output) +
            " sortie · " +
            count(span.tokens.cacheRead) +
            " cache",
          micro,
          { color: "text-faint" },
        ),
      );
    return [row, ui.col({ w: "full", px: 26, pb: 8, gap: 3 }, lines)];
  }

  function composition(trace, pal, width, now) {
    const by = new Map();
    for (const span of trace.spans) {
      if (span.kind === "step" || span.kind === "text") continue;
      const d = Math.max(1, (span.end ?? now) - span.start);
      by.set(span.category, (by.get(span.category) || 0) + d);
    }
    const sum = [...by.values()].reduce((a, b) => a + b, 0);
    if (!sum) return [];
    const parts = [...by.entries()].sort((a, b) => b[1] - a[1]);
    const bar = ui.row(
      { w: width, h: 6, radius: 3, gap: 1 },
      parts.map(([cat, d]) =>
        ui.box({
          w: Math.max(2, (width * d) / sum - 1),
          h: 6,
          radius: 1.5,
          fill: palette.cat(pal, cat).dotHex,
        }),
      ),
    );
    const legend = ui.row(
      { w: "full", gap: 10, wrap: true },
      parts.slice(0, 6).map(([cat, d]) =>
        ui.row({ gap: 5, align: "center" }, [
          ui.box({ w: 6, h: 6, radius: 3, fill: palette.cat(pal, cat).dotHex }),
          ui.text(
            `${CATEGORY[cat] || palette.cat(pal, cat).short} ${Math.round((100 * d) / sum)} %`,
            micro,
            {
              color: "text-muted",
            },
          ),
        ]),
      ),
    );
    return [bar, legend];
  }

  ctx.AddPanel({
    id: "main",
    title: "Trajectoire",
    icon: "status",
    description: "Étapes, outils et coûts de l’IA",
    mobile: { title: "Trajectoire", order: 42, kind: "menu", icon: "status" },
    label: () =>
      ui.text("Trajectoire", line, { color: "text-muted", truncate: true, shrink: true, minW: 0 }),
    render: (_view, props) => {
      const s = sessions.Get(props.sessionId);
      if (!s || s.id !== sessions.Routed()?.id) return;
      const { entry, trace, now, duration } = state(s);
      const pal = palette.resolve(ctx.GetService("Theme"));
      const pad = props.width < 380 ? 14 : 20;
      const width = Math.max(1, (props.width || 440) - 2 * pad);
      const body = [
        ui.row({ w: "full", align: "center", gap: 7 }, [
          ui.box({
            w: 8,
            h: 8,
            radius: 4,
            fill: !trace
              ? "icon-base"
              : trace.status === "error"
                ? "status-danger"
                : trace.status === "running"
                  ? "accent"
                  : "status-success",
          }),
          ui.text(trace ? ms(duration) : "—", {
            size: 16,
            weight: "medium",
            lineHeight: 20,
            tracking: -0.04,
            tabular: true,
            color: "text-chrome",
          }),
          ui.text("·", line, { color: "text-faint" }),
          ui.text(
            trace
              ? (trace.status === "running" ? "En cours" : trace.agent || "Session") +
                  (trace.model ? ` · ${trace.model}` : "")
              : "Aucune action enregistrée",
            line,
            {
              color: "text-muted",
              truncate: true,
              shrink: true,
            },
          ),
          ui.spacer(),
          ui.button({
            key: "trajectoire-read",
            text: entry.busy ? "Lecture…" : "Actualiser",
            variant: "ghost-muted",
            size: "small",
            onPress: () => {
              read(s, true);
              changed.Fire();
            },
          }),
        ]),
      ];
      if (!trace) {
        body.push(
          ui.text(
            entry.failed
              ? "RPC indisponible : vérifiez que le plugin serveur est installé."
              : "La trajectoire apparaît dès la prochaine action de l’IA.",
            micro,
            { color: entry.failed ? "status-warning" : "text-faint" },
          ),
        );
      } else {
        const tk = trace.totals.tokens;
        body.push(
          ui.row({ w: "full", gap: 8, pt: 2 }, [
            stat("Étapes", String(trace.totals.steps)),
            stat("Outils", String(trace.totals.tools)),
            stat(
              "Erreurs",
              String(trace.totals.errors),
              trace.totals.errors ? "status-danger" : undefined,
            ),
            stat("Tokens", count(tk.input + tk.output + tk.reasoning)),
            stat(
              "Coût",
              trace.totals.cost > 0
                ? ctx.GetService("I18n").Number(trace.totals.cost, { style: "currency" })
                : "—",
            ),
          ]),
        );
        body.push(...composition(trace, pal, width, now));
        const total = Math.max(
          1,
          (trace.status === "running" ? now : (trace.end ?? trace.updatedAt)) - trace.start,
        );
        const env = { pal, t0: trace.start, total, now, bar: width < 330 ? 40 : 72 };
        // Group spans under the model step that produced them, like a Langfuse trace tree.
        const groups = [];
        let current = { step: null, spans: [] };
        for (const span of trace.spans) {
          if (span.kind === "step") {
            if (current.step || current.spans.length) groups.push(current);
            current = { step: span, spans: [] };
          } else current.spans.push(span);
        }
        if (current.step || current.spans.length) groups.push(current);
        body.push(
          ui.row({ w: "full", justify: "between", align: "center", pt: 4 }, [
            ui.text("Chronologie", sub, { color: "text-muted" }),
            ui.text(
              trace.dropped
                ? `${trace.dropped} anciennes actions masquées`
                : `${trace.spans.length} actions`,
              micro,
              { color: "text-faint" },
            ),
          ]),
        );
        groups.reverse().forEach((g, i) => {
          const n = groups.length - i;
          const step = g.step;
          const head = step
            ? "Étape " +
              n +
              (step.tokens ? ` · ${count(step.tokens.input + step.tokens.output)} tokens` : "")
            : "Hors étape";
          const rows = [];
          for (const span of g.spans) {
            if (rows.length) rows.push(ui.box({ w: "full", h: 0.5, fill: "border-weak" }));
            rows.push(...spanRow(span, env));
          }
          body.push(
            ui.col({ w: "full", gap: 4 }, [
              ui.row({ w: "full", h: 20, pr: 12.5, align: "center", gap: 8 }, [
                ui.text(head, sub, {
                  color: step?.status === "error" ? "status-danger" : "text-muted",
                  truncate: true,
                  shrink: true,
                }),
                ui.spacer(),
                step
                  ? gantt(step, env.t0, total, now, env.bar, palette.cat(pal, "chat").dotHex)
                  : ui.spacer(),
                ui.row({ w: 48, justify: "end", shrink: false }, [
                  ui.text(
                    step
                      ? step.status === "running"
                        ? "en cours"
                        : ms((step.end ?? now) - step.start)
                      : "",
                    micro,
                    { color: "text-faint", noWrap: true },
                  ),
                ]),
              ]),
              rows.length
                ? ui.col(
                    {
                      w: "full",
                      radius: 6,
                      fill: "bg-base",
                      border: "border-base",
                      borderWidth: 0.5,
                      pad: 0.5,
                    },
                    rows,
                  )
                : ui.text(step?.detail ? `Fin : ${step.detail}` : "Génération de texte", micro, {
                    color: "text-faint",
                  }),
            ]),
          );
        });
        if (trace.children?.length) {
          body.push(ui.text("Sous-agents", sub, { color: "text-muted" }));
          body.push(
            ui.col(
              { w: "full", radius: 6, border: "border-base", borderWidth: 0.5, pad: 0.5 },
              trace.children.map((c) =>
                ui.row({ w: "full", h: 28, px: 12, gap: 8, align: "center" }, [
                  ui.box({ w: 6, h: 6, radius: 3, fill: palette.cat(pal, "agents").dotHex }),
                  ui.text(c.agent || "agent", line, { color: "text-chrome", noWrap: true }),
                  ui.text(c.title || "", micro, {
                    color: "text-faint",
                    truncate: true,
                    shrink: true,
                    minW: 0,
                  }),
                  ui.spacer(),
                  ui.text(
                    `${plural(c.totals.tools, "outil")} · ${ms((c.end ?? now) - c.start)}`,
                    micro,
                    {
                      color: statusColor(c.status === "idle" ? "ok" : c.status),
                    },
                  ),
                ]),
              ),
            ),
          );
        }
      }
      return ui.col({ w: "full", h: "full", pt: props.placement === "mobile" ? 0 : 6 }, [
        ui.col({ w: "full", grow: 1, minH: 0, scrollY: true }, [
          ui.col({ w: "full", px: pad, pt: 10, pb: 18, gap: 9 }, body),
        ]),
      ]);
    },
  });
});
