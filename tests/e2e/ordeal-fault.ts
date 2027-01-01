import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { SmokeError } from "./server-checks.js";

// Keep only locations in the tested tree. Never persist exception text,
// arguments, absolute paths, arbitrary names or library frames.
function knownSite(site: string, root: string) {
  return (
    /^(?:tests\/e2e|src\/[a-z-]+)\/[a-z0-9-]+\.ts:[1-9]\d{0,5}$/u.test(site) &&
    existsSync(resolve(root, site.slice(0, site.lastIndexOf(":"))))
  );
}

function classify(error: unknown) {
  if (!(error instanceof Error)) return "other";
  if (error.message === "RCON_TIMEOUT") return "rcon-timeout";
  if (error.name === "LocalRconError") return "rcon";
  if ("code" in error && error.code === "ENOENT") return "missing-file";
  if (error instanceof TypeError) return "type";
  if (error instanceof RangeError) return "range";
  if (error.name === "ZodError") return "schema";
  return "other";
}

export function diagnose(error: unknown) {
  if (error instanceof SmokeError) return;
  const sites: string[] = [];
  try {
    const root = process.cwd();
    const prefixes = [root + "/", pathToFileURL(root).href + "/"];
    if (error instanceof Error) {
      // Multiline messages can themselves resemble stack frames.
      const firstFrame = error.message.split("\n").length;
      for (const frame of (error.stack ?? "").split("\n").slice(firstFrame)) {
        const path =
          /^\s+at (?:.*\()?((?:file:\/\/)?\/[^()]+\.ts:\d+):\d+\)?$/u.exec(
            frame,
          )?.[1];
        if (!path) continue;
        const prefix = prefixes.find((p) => path.startsWith(p));
        if (!prefix) continue;
        const site = path.slice(prefix.length);
        if (knownSite(site, root)) sites.push(site);
        if (sites.length === 3) break;
      }
    }
    return { kind: classify(error), sites };
  } catch {
    return { kind: "other", sites: [] };
  }
}

const failure = z.object({
  status: z.literal("incomplete"),
  code: z.literal("UNEXPECTED_FAILURE"),
  fault: z.strictObject({
    kind: z.enum([
      "type",
      "range",
      "schema",
      "missing-file",
      "rcon-timeout",
      "rcon",
      "other",
    ]),
    sites: z.array(z.string()).max(3),
  }),
});
export function readFailure(output: string, root = process.cwd()) {
  const rows = output.split("\n").filter((x) => x.startsWith("{"));
  if (rows.length !== 1 || !rows[0]) return;
  try {
    const result = failure.safeParse(JSON.parse(rows[0]));
    if (
      result.success &&
      result.data.fault.sites.every((site) => knownSite(site, root))
    )
      return result.data.fault;
  } catch {
    // A truncated runner response must still fail the ordinary proof checks.
  }
}
