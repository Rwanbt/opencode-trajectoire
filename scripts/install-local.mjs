// Installs from this checkout: copies the Rune panel into the Rune profile and registers the
// built server plugin in OpenCode's global config. Run "pnpm build" first.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { profile: { type: "string" }, config: { type: "string" } },
});
const env = process.env;
const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist").replaceAll("\\", "/");
if (!existsSync(join(dist, "index.js"))) throw Error("Run pnpm build first.");

const data =
  process.platform === "win32"
    ? env.APPDATA
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : env.XDG_DATA_HOME || join(homedir(), ".local", "share");
const profile = resolve(values.profile || join(data, "rune-opencode"));
const target = join(profile, "plugins", "opencode-trajectoire");
mkdirSync(target, { recursive: true });
for (const name of ["init.js", "palette.js", "plugin.toml"])
  copyFileSync(join(root, "rune", "opencode-trajectoire", name), join(target, name));

const configDir =
  env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
const config =
  values.config ||
  env.OPENCODE_CONFIG ||
  ["opencode.jsonc", "opencode.json"].map((n) => join(configDir, n)).find(existsSync) ||
  join(configDir, "opencode.json");
const { parse, modify, applyEdits } = await import("jsonc-parser");
const text = existsSync(config) ? readFileSync(config, "utf8") : "{}\n";
const errors = [];
const parsed = parse(text, errors, { allowTrailingComma: true }) ?? {};
if (errors.length) throw Error(`Invalid configuration: ${config}`);
const plugins = parsed.plugins ?? [];
if (!plugins.some((p) => (typeof p === "string" ? p : p?.[0]) === dist)) {
  if (existsSync(config))
    writeFileSync(`${config}.${Date.now()}.bak`, text, { flag: "wx", mode: 0o600 });
  const edits = modify(text, ["plugins", -1], dist, {
    formattingOptions: { insertSpaces: true, tabSize: 2 },
  });
  writeFileSync(config, applyEdits(text, edits), { mode: 0o600 });
}
console.log(
  "Panel:",
  target,
  "\nServer plugin:",
  dist,
  "in",
  config,
  "\nRestart OpenCode and Rune.",
);

// Restarting Rune does not restart the OpenCode service that runs server plugins. Ask the
// running service to reload the given project directories so the new plugin loads now.
const stateDir = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
const servicePath = join(stateDir, "opencode", "service.json");
if (existsSync(servicePath)) {
  const service = JSON.parse(readFileSync(servicePath, "utf8"));
  const auth = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`;
  for (const directory of values.reload ?? [process.cwd()]) {
    const url = `${service.url}/api/location/reload?location[directory]=${encodeURIComponent(resolve(directory))}`;
    try {
      const res = await fetch(url, { method: "POST", headers: { authorization: auth } });
      console.log("Reloaded OpenCode for", resolve(directory), res.status);
    } catch (error) {
      console.log(
        "Could not reload",
        resolve(directory),
        "- restart the OpenCode service.",
        error.message,
      );
    }
  }
} else console.log("OpenCode service not running; it will load the plugin at next start.");
