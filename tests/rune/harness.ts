/**
 * Loads the Rune window plugin outside Rune with deterministic fakes: a fixed clock, a scripted
 * RPC server, fixed theme tokens and a "ui" module that returns plain nodes. Renders can then be
 * asserted, serialized to text snapshots, or turned into HTML for pixel screenshots.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

export type Node = { t: string; text?: string; props: Record<string, unknown>; children: Node[] };

const pluginDir = join(import.meta.dirname, "..", "..", "rune", "opencode-trajectoire");

function node(t: string, args: unknown[]): Node {
  if (t === "icon") {
    const [name, style, opts] = args as [string, object?, object?];
    return { t, text: String(name), props: { ...style, ...opts }, children: [] };
  }
  if (t === "text") {
    const [text, style, opts] = args as [string, object?, object?];
    return { t, text: String(text), props: { ...style, ...opts }, children: [] };
  }
  const props = Object.assign(
    {},
    ...args.filter((a) => a && !Array.isArray(a) && typeof a === "object"),
  );
  const children = (args.find(Array.isArray) as Node[] | undefined) ?? [];
  return { t, props, children: children.filter(Boolean) };
}

export const ui = new Proxy({} as Record<string, (...args: unknown[]) => Node>, {
  get:
    (_target, name: string) =>
    (...args: unknown[]) =>
      node(name, args),
});

export const THEMES: Record<"dark" | "light", Record<string, string>> = {
  dark: {
    "bg-base": "#161616ff",
    "surface-1": "#1e1e1eff",
    "surface-2": "#262626ff",
    "surface-3": "#303030ff",
    "surface-hover": "#2a2a2aff",
    "surface-press": "#333333ff",
    "border-weak": "#2a2a2aff",
    "border-base": "#3a3a3aff",
    "text-chrome": "#ececebff",
    "text-muted": "#a3a3a0ff",
    "text-faint": "#6f6f6cff",
    "icon-base": "#8a8a87ff",
    "icon-weak": "#5f5f5cff",
    "surface-inverse": "#ecececff",
    accent: "#fab283ff",
    "status-warning": "#e5c07bff",
    "status-danger": "#e06c75ff",
    "status-success": "#7fd88fff",
    "status-info": "#56b6c2ff",
    "avatar-blue": "#5c9cf5ff",
    "avatar-cyan": "#56b6c2ff",
    "avatar-purple": "#9d7cd8ff",
    "avatar-pink": "#e478b4ff",
    "avatar-orange": "#f5a742ff",
    "avatar-yellow": "#e5c07bff",
  },
  light: {
    "bg-base": "#ffffffff",
    "surface-1": "#f6f6f5ff",
    "surface-2": "#eeeeedff",
    "surface-3": "#e4e4e2ff",
    "surface-hover": "#f0f0efff",
    "surface-press": "#e6e6e5ff",
    "border-weak": "#ececebff",
    "border-base": "#d9d9d7ff",
    "text-chrome": "#1a1a1aff",
    "text-muted": "#5c5c5aff",
    "text-faint": "#8f8f8cff",
    "icon-base": "#7a7a77ff",
    accent: "#d9762fff",
    "status-warning": "#b7791fff",
    "status-danger": "#c53030ff",
    "status-success": "#2f855aff",
    "status-info": "#2b8a9eff",
    "avatar-blue": "#3b6fd4ff",
    "avatar-cyan": "#2b8a9eff",
    "avatar-purple": "#7a54c2ff",
    "avatar-pink": "#c2458aff",
    "avatar-orange": "#d9762fff",
    "avatar-yellow": "#b7791fff",
  },
};

export type Session = { id: string; serverId: string; directory: string; cost?: number };

export function mount(options: {
  theme?: "dark" | "light";
  now: number;
  session?: Session;
  rpc: (method: string, input: unknown) => Promise<{ ok: boolean; json?: unknown }>;
}) {
  const session = options.session ?? { id: "ses_parent", serverId: "local", directory: "/repo" };
  const tokens = THEMES[options.theme ?? "dark"];
  const deferred: Array<() => Promise<void>> = [];
  const calls: Array<{ method: string; input: unknown }> = [];
  const toggles: unknown[] = [];
  const copied: string[] = [];
  let openDialog: { id: string; data?: Record<string, unknown> } | undefined;
  const dialogs: Record<string, { render: (v: unknown, p: object) => Node | undefined }> = {};
  let clock = options.now;
  let fires = 0;
  const slots: Record<string, { render: (v: unknown, p: object) => Node | undefined }> = {};
  const panels: Record<
    string,
    {
      render: (v: unknown, p: object) => Node | undefined;
      label: (v: unknown, p: object) => Node;
      title: string;
    }
  > = {};

  const services: Record<string, unknown> = {
    Server: {
      RpcAsync: async (_id: string, method: string, input: unknown) => {
        calls.push({ method, input });
        return options.rpc(method, input);
      },
    },
    Sessions: {
      Routed: () => session,
      Get: (id: string) => (id === session.id ? session : undefined),
    },
    Layout: { TogglePanel: (...args: unknown[]) => toggles.push(args) },
    System: { Now: () => clock, CopyText: (text: string) => void copied.push(text) },
    Dialog: {
      Open: (id: string, data?: Record<string, unknown>) => {
        openDialog = { id, data };
      },
      Close: () => {
        openDialog = undefined;
      },
      IsOpen: (id: string) => openDialog?.id === id,
    },
    Images: { FromRgba: () => "img:blank" },
    I18n: { Number: (n: number) => `$${n.toFixed(3)}` },
    Theme: {
      Current: () => ({ id: options.theme ?? "dark" }),
      IsDark: () => (options.theme ?? "dark") === "dark",
      Resolve: (name: string) => tokens[name] ?? "#808080ff",
    },
  };
  const ctx = {
    GetService: (name: string) => services[name],
    CreateSignal: () => ({ Version: () => {}, Fire: () => void fires++ }),
    Disposing: { Connect: () => {} },
    AddSlot: (slot: { id: string }) => {
      slots[slot.id] = slot as never;
    },
    AddPanel: (panel: { id: string }) => {
      panels[panel.id] = panel as never;
    },
    AddDialog: (spec: { id: string }) => {
      dialogs[spec.id] = spec as never;
    },
  };
  const task = {
    defer: (fn: () => Promise<void>) => void deferred.push(fn),
    spawn: () => {},
    wait: () => new Promise(() => {}),
  };
  const req = createRequire(join(pluginDir, "init.js"));
  const modules: Record<string, unknown> = {
    "@opencode/plugin": { defineWindow: (fn: (c: typeof ctx) => void) => fn },
    "@opencode/ui": ui,
  };
  const load = (file: string) => {
    const module = { exports: {} as unknown };
    const source = readFileSync(join(pluginDir, file), "utf8");
    new Function("require", "module", "exports", "task", source)(
      (id: string) => modules[id] ?? (id === "./palette" ? load("palette.js") : req(id)),
      module,
      module.exports,
      task,
    );
    return module.exports;
  };
  (load("init.js") as (c: typeof ctx) => void)(ctx);

  return {
    calls,
    toggles,
    copied,
    get openDialog() {
      return openDialog;
    },
    /** Renders the open dialog, as Rune would. */
    dialog: () =>
      openDialog ? dialogs[openDialog.id].render(null, { data: openDialog.data }) : undefined,
    get fires() {
      return fires;
    },
    advance(ms: number) {
      clock += ms;
    },
    /** Runs pending RPC reads, as Rune's scheduler would. */
    async flush() {
      while (deferred.length) await deferred.shift()?.();
    },
    header: (props: object = {}) => slots.meter.render(null, { sessionId: session.id, ...props }),
    panel: (props: object = {}) =>
      panels.main.render(null, { sessionId: session.id, width: 440, ...props }),
    label: () => panels.main.label(null, { sessionId: session.id }),
  };
}

/** Every text in render order. */
export function texts(n: Node | undefined): string[] {
  if (!n) return [];
  return [...(n.text !== undefined ? [n.text] : []), ...n.children.flatMap(texts)];
}

/** Finds nodes depth-first. */
export function findAll(n: Node | undefined, test: (n: Node) => boolean): Node[] {
  if (!n) return [];
  return [...(test(n) ? [n] : []), ...n.children.flatMap((c) => findAll(c, test))];
}

/** A stable, readable dump of the tree for file snapshots. */
export function serialize(n: Node | undefined, depth = 0): string {
  if (!n) return "∅";
  const pad = "  ".repeat(depth);
  const keep = Object.entries(n.props)
    .filter(([, v]) => v !== undefined && typeof v !== "object")
    .map(([k, v]) => (typeof v === "function" ? k : `${k}=${JSON.stringify(v)}`))
    .join(" ");
  const head =
    pad +
    n.t +
    (n.text !== undefined ? ` ${JSON.stringify(n.text)}` : "") +
    (keep ? ` {${keep}}` : "");
  return [head, ...n.children.map((c) => serialize(c, depth + 1))].join("\n");
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Approximates Rune's layout with flexbox so the panel can be screenshotted. */
export function toHtml(root: Node | undefined, theme: "dark" | "light", width: number): string {
  const tokens = THEMES[theme];
  const color = (v: unknown) => {
    if (typeof v !== "string") return undefined;
    const hex = v.startsWith("#") ? v : tokens[v];
    return hex ? `#${hex.slice(1, 7)}` : undefined;
  };
  const size = (v: unknown) =>
    v === "full" ? "100%" : typeof v === "number" ? `${v}px` : undefined;
  const render = (n: Node): string => {
    const p = n.props;
    const css: string[] = [];
    const set = (k: string, v: string | undefined) => v !== undefined && css.push(`${k}:${v}`);
    if (n.t === "spacer") return '<div style="flex:1 1 0"></div>';
    if (n.t === "text") {
      set("color", color(p.color));
      set("font-size", size(p.size));
      set("line-height", size(p.lineHeight));
      set("font-weight", p.weight === "medium" ? "500" : "400");
      set("letter-spacing", typeof p.tracking === "number" ? `${p.tracking}px` : undefined);
      if (p.tabular) css.push("font-variant-numeric:tabular-nums");
      if (p.truncate || p.noWrap) css.push("white-space:pre");
      else css.push("white-space:pre-wrap;overflow-wrap:anywhere");
      if (p.truncate) css.push("overflow:hidden;text-overflow:ellipsis");
      if (p.shrink) css.push("flex-shrink:1");
      else css.push("flex-shrink:0");
      if (p.minW === 0) css.push("min-width:0");
      if (typeof p.opacity === "number") css.push(`opacity:${p.opacity}`);
      if (p.grow) css.push(`flex-grow:${p.grow}`);
      return `<span style="${css.join(";")}">${esc(n.text ?? "")}</span>`;
    }
    if (n.t === "button")
      return (
        '<span style="font-size:12px;padding:2px 8px;border-radius:6px;color:' +
        color("text-muted") +
        '">' +
        esc(String(p.text)) +
        "</span>"
      );
    if (n.t === "icon") {
      const z = typeof p.size === "number" ? p.size : 14;
      return `<span style="flex-shrink:0;width:${z}px;height:${z}px;border-radius:3px;background:${color(p.color) ?? color("icon-base")};opacity:${(typeof p.opacity === "number" ? p.opacity : 1) * 0.8}"></span>`;
    }
    if (n.t === "loader" || n.t === "progressCircle")
      return (
        '<span style="width:16px;height:16px;border-radius:50%;border:2px solid ' +
        color("icon-base") +
        '"></span>'
      );
    css.push(
      "display:flex",
      "box-sizing:border-box",
      `flex-direction:${n.t === "col" ? "column" : "row"}`,
    );
    set("width", size(p.w));
    set("height", size(p.h));
    set("min-height", size(p.minH));
    set("gap", size(p.gap));
    set("border-radius", size(p.radius));
    set("background", color(p.fill));
    set("padding", size(p.pad));
    if (typeof p.px === "number") css.push(`padding-left:${p.px}px;padding-right:${p.px}px`);
    set("padding-top", size(p.pt));
    set("padding-right", size(p.pr));
    set("padding-bottom", size(p.pb));
    if (p.border)
      css.push(`border:${Math.max(1, Number(p.borderWidth ?? 1))}px solid ${color(p.border)}`);
    if (p.align) css.push(`align-items:${p.align === "center" ? "center" : `flex-${p.align}`}`);
    if (p.justify)
      css.push(`justify-content:${p.justify === "between" ? "space-between" : p.justify}`);
    if (p.wrap) css.push("flex-wrap:wrap");
    if (typeof p.grow === "number") css.push(`flex-grow:${p.grow}`);
    if (p.shrink === false || typeof p.w === "number") css.push("flex-shrink:0");
    if (p.minW === 0) css.push("min-width:0");
    if (n.t === "row" && p.gap === undefined) css.push("gap:0");
    if (typeof p.py === "number") css.push(`padding-top:${p.py}px;padding-bottom:${p.py}px`);
    set("padding-left", size(p.pl));
    if (p.center) css.push("align-items:center;justify-content:center");
    if (typeof p.opacity === "number") css.push(`opacity:${p.opacity}`);
    if (n.t === "frame") css.push("position:relative;display:block");
    const pin = p.pin as Record<string, number> | undefined;
    if (pin) {
      css.push("position:absolute");
      for (const k of ["left", "right", "top", "bottom"])
        if (typeof pin[k] === "number") css.push(`${k}:${pin[k]}px`);
    }
    if (Array.isArray(p.corners))
      css.push(`border-radius:${(p.corners as number[]).map((c) => c + "px").join(" ")}`);
    return `<div style="${css.join(";")}">${n.children.map(render).join("")}</div>`;
  };
  return (
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:' +
    color("bg-base") +
    ';font-family:\'DejaVu Sans\',sans-serif"><div id="root" style="width:' +
    width +
    'px">' +
    (root ? render(root) : "") +
    "</div></body>"
  );
}
