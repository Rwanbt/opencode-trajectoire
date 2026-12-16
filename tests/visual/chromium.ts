import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** A Playwright headless shell from the local cache, or TRAJECTOIRE_CHROMIUM. */
export function headlessShell(): string | undefined {
  if (process.env.TRAJECTOIRE_CHROMIUM) return process.env.TRAJECTOIRE_CHROMIUM;
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  for (const dir of readdirSync(cache)
    .filter((d) => d.startsWith("chromium_headless_shell"))
    .sort()
    .reverse())
    for (const sub of readdirSync(join(cache, dir))) {
      const bin = join(cache, dir, sub, "chrome-headless-shell");
      if (existsSync(bin)) return bin;
    }
  return undefined;
}
