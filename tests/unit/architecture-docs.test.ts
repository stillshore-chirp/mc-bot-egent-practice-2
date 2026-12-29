import { playerOperationNames } from "../../src/minecraft/player-body-schema.js";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const visible = (text: string) => text.replace(/<!--[\s\S]*?-->/gu, "");
const architecture = visible(read("docs/architecture.md"));
const prose = architecture.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gmu, "");

function flow(text: string, heading?: string) {
  const section = visible(text).split(/^##[ \t]+/mu);
  const target = heading
    ? section.find((part) => part.split("\n", 1)[0]?.trim() === heading)
    : section[0];
  const diagram = target
    ?.match(/^```mermaid[ \t]*\n([\s\S]*?)^```[ \t]*$/mu)?.[1]
    ?.trim();
  if (!diagram)
    throw new Error(
      `Missing Mermaid diagram in ${heading ?? "architecture introduction"}`,
    );
  return diagram;
}

it("keeps the README runtime flow in sync with the architecture introduction", () => {
  expect(flow(read("README.md"), "動作の流れ")).toBe(flow(architecture));
});

it("detects one-sided edits without comparing other diagrams or prose", () => {
  const diagram = "```mermaid\nflowchart TD\nA --> B\n```";
  const doc = `## 動作の流れ\n説明\n${diagram}\n## Other\n${diagram}`;
  expect(flow(doc, "動作の流れ")).toBe(flow(diagram));
  expect(flow(doc.replace("A --> B", "B --> A"), "動作の流れ")).not.toBe(
    flow(diagram),
  );
  expect(() => flow(doc.replace(diagram, ""), "動作の流れ")).toThrow(
    "Missing Mermaid",
  );
});

// The guide uses inline relative links and simple Markdown heading anchors.
function brokenLinks(text: string, current = "architecture.md") {
  const broken: string[] = [];
  for (const [, href] of text.matchAll(/\[[^\]\n]*\]\(([^\s)]+)/gu)) {
    if (!href || /^(?:[a-z]+:|\/)/iu.test(href)) continue;
    const [path = "", anchor] = decodeURIComponent(href).split("#");
    const target = relative(".", resolve("docs", path === "" ? current : path));
    if (target.startsWith("..") || !existsSync(target)) broken.push(href);
    else if (anchor && target.endsWith(".md")) {
      const headings = visible(read(target)).matchAll(/^#{1,6}[ \t]+(.+)$/gmu);
      if (
        ![...headings].some(
          ([, title]) =>
            title?.trim().toLowerCase().replaceAll(" ", "-") === anchor,
        )
      )
        broken.push(href);
    }
  }
  return broken;
}

it("resolves relative paths and Markdown headings from docs/architecture.md", () => {
  expect(brokenLinks(prose)).toEqual([]);
  expect(
    brokenLinks(
      "[file](../missing.ts) [heading](architecture.md#missing-heading)",
    ),
  ).toEqual(["../missing.ts", "architecture.md#missing-heading"]);
});

function declarations(source: string) {
  const tree = ts.createSourceFile("entry.ts", source, ts.ScriptTarget.Latest);
  const names = new Set<string>();
  for (const node of tree.statements) {
    if (
      !(ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node)) ||
      !node.name ||
      !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export)
    )
      continue;
    if (ts.isFunctionDeclaration(node)) {
      if (node.body) names.add(node.name.text);
      continue;
    }
    names.add(node.name.text);
    for (const member of node.members) {
      if (
        (ts.isMethodDeclaration(member) ||
          ts.isGetAccessorDeclaration(member)) &&
        member.body
      ) {
        names.add(`${node.name.text}.${member.name.getText(tree)}`);
      }
    }
  }
  return names;
}

const words = new Set(prose.replace(/\]\([^)]+\)/gu, "]").match(/#?\w+/gu));
const entries = [
  ["src/app/application.ts", "createApplication", []],
  ["src/dashboard/http-server.ts", "DashboardHttpServer", []],
  [
    "src/player/runtime.ts",
    "CompanionRuntime",
    ["receiveChat", "#executePlan", "#dailySupplies", "stop", "resume"],
  ],
  ["src/player/agent.ts", "CompanionAgent", ["decide"]],
  ["src/player/store.ts", "CompanionStore", ["recordOutcome", "life"]],
  [
    "src/control/room.ts",
    "ControlRoom",
    ["gameRequest", "command", "run", "provision", "supply"],
  ],
  ["src/control/provision.ts", "Provisioner", ["next"]],
  ["src/control/archive.ts", "Archive", ["finish"]],
  ["src/minecraft/player-body.ts", "MineflayerPlayerBody", ["dispatch"]],
] as const;

it.each(entries)(
  "checks the documented entry points in %s",
  (path, owner, members) => {
    const names = declarations(read(path));
    expect(names.has(owner), owner).toBe(true);
    // Archive.finish is reached via the linked Store's life getter.
    if (owner !== "Archive") expect(prose).toContain(`](../${path})`);
    for (const method of members) {
      const name = `${owner}.${method}`;
      expect(names.has(name), name).toBe(true);
      expect(words.has(method), `docs/architecture.md: ${method}`).toBe(true);
    }
    if (!members.length) expect(words.has(owner), owner).toBe(true);
  },
);

it("rejects matches in comments, signatures or a different class", () => {
  const names = declarations(`
    // export function createApplication() {}
    export class Runtime { /* stop() {} */ }
    export interface Handler { stop(): void }
    export class Other { stop() {} }
  `);
  expect([...names]).toEqual(["Runtime", "Other", "Other.stop"]);
});

it("keeps one execution and observation row per body operation", () => {
  const guide = visible(read("docs/player-body.md"));
  const operations = guide.split("## 対応操作")[1]?.split("\n## ")[0] ?? "";
  const rows = [...operations.matchAll(/^\|\s*`([a-z_]+)`\s*\|(.+)$/gmu)];
  expect(rows.map((r) => r[1]).sort()).toEqual(
    [...playerOperationNames].sort(),
  );
  for (const [, name, row] of rows) {
    const fields =
      row
        ?.split("|")
        .slice(0, 3)
        .map((v) => v.trim()) ?? [];
    expect(fields.filter(Boolean), name).toHaveLength(3);
  }
  expect(brokenLinks(guide, "player-body.md")).toEqual([]);
});
