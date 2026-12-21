import { createHash } from "node:crypto";
import ts from "typescript";
import { z } from "zod";
const yard = "src/control/yard.ts";
export const hash = z.string().regex(/^[0-9a-f]{64}$/u);
export const metadata = z.strictObject({
  started: z.iso.datetime(),
  elapsedMs: z.int().positive(),
  environment: hash,
  revision: z.string().regex(/^[0-9a-f]{40}$/u),
  core: hash,
  sand: hash,
  timber: hash,
});
export function sandBoundary(source: string) {
  const tree = ts.createSourceFile(yard, source, ts.ScriptTarget.Latest, true);
  const names = ["drySandEdge", "sandEdges"];
  const pair = tree.statements.slice(-2);
  const valid = pair.every(
    (n, i) =>
      ts.isFunctionDeclaration(n) && n.name?.text === names[i] && n.body,
  );
  if (!valid || /\b(import|require|eval)\s*\(/u.test(source)) return source;
  let out = source;
  for (const n of pair.reverse())
    if (ts.isFunctionDeclaration(n) && n.body)
      out = out.slice(0, n.body.pos) + "{}" + out.slice(n.body.end);
  const cut = pair[1]?.pos ?? 0;
  return (
    out.slice(0, cut) +
    out.slice(cut).replaceAll("  onVisible?: () => void,\n", "")
  );
}

export function checksum(value: unknown) {
  // JSON objects are unordered. Retain array order and every scalar.
  const canonical = JSON.stringify(value, (_key, v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
  return createHash("sha256").update(canonical).digest("hex");
}
export function intact(doc: {
  checksum: string;
  completed: string;
  meta: z.output<typeof metadata>;
}) {
  const { checksum: expected, ...record } = doc;
  const time = Date.parse(doc.completed);
  return (
    expected === checksum(record) &&
    time <= Date.now() + 60000 &&
    Math.abs(time - Date.parse(doc.meta.started) - doc.meta.elapsedMs) < 2000
  );
}
