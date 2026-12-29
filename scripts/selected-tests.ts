import { execFileSync, spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const evidence = "tests/unit/behavior-proof.test.ts";
const shared =
  /^src\/(?:app|config|domain|runtime|player\/(?:runtime|store|inference-budget)|control\/(?:room|model|provision|decision|planning)|minecraft\/(?:player-body|mineflayer-client))\b|(?:auth|permission|safety|secret|security|stop-command)/u;

// Only reviewed candidate builders are local. A new provision file, the
// coordinator, shared policy, context and decision writes remain broad.
const candidateBuilder =
  /^src\/control\/provision-(?:equipment|escape|food|furnace|materials|ore|pickup|probe|recovery|repair|return|storage|timber|workshop)\.ts$/u;
function requiresFullRun(file: string) {
  if (candidateBuilder.test(file)) return false;
  return (
    shared.test(file) ||
    file === "src/minecraft/body-action.ts" ||
    file === "src/player/upkeep-observation.ts" ||
    file === "scripts/selected-tests.ts"
  );
}

export function changes(base?: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  const ref = base ?? git("merge-base", "origin/main", "HEAD");
  if (!/^[a-f0-9]{40}$/u.test(ref) || git("merge-base", ref, "HEAD") !== ref)
    throw Error("Missing comparison");
  return [
    ...new Set(
      [
        git("diff", "--no-renames", "--name-only", "-z", ref, "--"),
        git("ls-files", "--others", "--exclude-standard", "-z"),
      ]
        .flatMap((s) => s.split("\0"))
        .filter(Boolean),
    ),
  ];
}

// Follow re-exports, literal dynamic imports, test helpers and type imports.
// An unresolvable local edge must never silently cut a dependency chain.
export function selectTests(paths: string[], all = false) {
  const files = new Set(
    globSync([
      "src/**/*.{ts,js,mts,mjs,cts,cjs}",
      "scripts/**/*.{ts,js,mts,mjs,cts,cjs}",
      "tests/**/*.{ts,js,mts,mjs,cts,cjs}",
    ]),
  );
  const tests = [...files]
    .filter(
      (f) => f.startsWith("tests/") && f.endsWith(".test.ts") && f !== evidence,
    )
    .sort();
  const full = (reason: string) => ({ tests, reason, full: true });
  if (all || !paths.length) return full("full or missing diff");
  const sources = paths.filter(
    (f) => !/^docs\/|^README\.md$|^tests\/e2e\/behavior-[a-z]+\.json$/u.test(f),
  );
  if (
    !sources.length ||
    sources.some(
      (f) => !files.has(f) || requiresFullRun(f) || !f.endsWith(".ts"),
    )
  )
    return full("shared, deleted or unknown input");
  const affected = new Set(sources);
  // Markdown is not an import. Mixed code and guide edits must still check
  // the shared diagram, its destinations and the default access matrix.
  if (
    paths.some((path) =>
      ["README.md", "docs/architecture.md", "docs/player-body.md"].includes(
        path,
      ),
    )
  )
    affected.add("tests/unit/architecture-docs.test.ts");
  if (paths.includes("docs/architecture.md"))
    affected.add("tests/unit/companion-dashboard.test.ts");
  const consumers = new Map<string, string[]>();
  const reads = new Map<string, Set<string>>();
  function addEdge(dependency: string, file: string) {
    const list = consumers.get(dependency) ?? [];
    list.push(file);
    consumers.set(dependency, list);
  }
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (/\bimport\s*\(\s*[^\s"']|\bimport\.meta\.glob\b/u.test(text))
      return full("dynamic dependency");
    for (const { fileName: name } of ts.preProcessFile(text, true, true)
      .importedFiles) {
      if (!name.startsWith(".")) continue;
      const path = relative(".", resolve(dirname(file), name));
      const dependency = [
        path,
        path.replace(/\.([mc]?)js$/u, ".$1ts"),
        path + ".ts",
        path + "/index.ts",
      ].find((p) => files.has(p));
      if (!dependency) return full("unresolved import");
      addEdge(dependency, file);
    }
    // Source inspections may read paths from a table instead of importing
    // the module. Link these files in both selection and the cache key.
    if (/\breadFile(?:Sync)?\b/u.test(text)) {
      for (const [, name] of text.matchAll(
        /["'`]+((?:\.{1,2}\/|(?:src|scripts|tests)\/)[^"'`\r\n]+?\.[mc]?[jt]s)["'`]/gu,
      )) {
        if (!name) continue;
        const path = name.startsWith(".")
          ? relative(".", resolve(dirname(file), name))
          : name;
        if (!files.has(path)) continue;
        const inputs = reads.get(file) ?? new Set<string>();
        inputs.add(path);
        reads.set(file, inputs);
        // readFile does not execute the inspected module or its imports.
        if (sources.includes(path)) affected.add(file);
      }
    }
  }
  for (const path of affected)
    for (const user of consumers.get(path) ?? []) affected.add(user);
  const dashboard = sources.some((p) => p.startsWith("src/dashboard/"));
  const field = sources.some((p) => /^src\/(control|minecraft)\//u.test(p));
  const provision = sources.some((p) => candidateBuilder.test(p));
  const upkeep = sources.some((p) =>
    /^src\/player\/(?:meal-upkeep|equipment-search|escape-policy)\.ts$/u.test(
      p,
    ),
  );
  const required = tests.filter(
    (f) =>
      (dashboard && f.includes("dashboard")) ||
      (field &&
        /\/(?:control-room(?:-[^/]+)?|homestead|player-body|continuous-play)\.test/u.test(
          f,
        )) ||
      ((upkeep || provision) &&
        /\/(?:runtime-(?:upkeep|recovery|(?:danger|gear|meal)-interruption)|field-defense|provision-policy)\.test/u.test(
          f,
        )),
  );
  const keep = new Set(required);
  const selected = tests.filter((f) => affected.has(f) || keep.has(f));
  // Every input must have a route to a test; a covered sibling is insufficient.
  const covered = new Set(selected);
  const deps = new Map<string, string[]>();
  for (const [dep, users] of consumers)
    for (const user of users) {
      const list = deps.get(user) ?? [];
      list.push(dep);
      deps.set(user, list);
    }
  for (const path of covered)
    for (const dep of deps.get(path) ?? []) covered.add(dep);
  for (const path of [...covered])
    for (const input of reads.get(path) ?? []) covered.add(input);
  if (!selected.length || sources.some((f) => !covered.has(f)))
    return full("no proven test coverage");
  return {
    tests: selected,
    required,
    excluded: tests.length - selected.length,
    inputs: [...covered].sort(),
    reason: "dependency and regression",
    full: false,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  const take = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 && !!args.splice(i, 1).length;
  };
  const final = take("--acceptance"),
    plan = take("--plan"),
    all = take("--all");
  let files: string[] = [];
  try {
    files = changes(process.env.BEHAVIOR_BASE);
  } catch {
    /* missing base selects everything */
  }
  const selection = selectTests(files, all);
  if (final) selection.tests.push(evidence);
  if (plan) console.log(JSON.stringify(selection));
  else {
    console.log(
      selection.reason,
      selection.tests.length,
      final ? "with Paper evidence" : "Paper evidence pending acceptance",
    );
    const result = spawnSync(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", ...selection.tests, ...args],
      { stdio: "inherit" },
    );
    process.exitCode = result.status ?? 1;
  }
}
