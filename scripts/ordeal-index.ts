import { readFileSync } from "node:fs";
import ts from "typescript";
import { cases } from "../tests/e2e/probe-cases.js";

// Read the dispatch table without connecting to a server or loading the bot.
export function probeIndex(
  source = readFileSync("tests/e2e/ordeal.ts", "utf8"),
) {
  const tree = ts.createSourceFile(
    "ordeal.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const modules = new Map<string, string>();
  const entries = new Map<string, string[]>();
  for (const node of tree.statements) {
    if (
      !ts.isImportDeclaration(node) ||
      !ts.isStringLiteral(node.moduleSpecifier)
    )
      continue;
    const names = node.importClause?.namedBindings;
    const path = node.moduleSpecifier.text;
    if (
      !names ||
      !ts.isNamedImports(names) ||
      !/^\.\/(?:ordeal-.+|timber-trial)\.js$/u.test(path)
    )
      continue;
    for (const name of names.elements)
      modules.set(
        name.name.text,
        path.slice(2, -3) + ".ts#" + (name.propertyName ?? name.name).text,
      );
  }
  function visit(node: ts.Node): void {
    if (
      !ts.isVariableDeclaration(node) ||
      node.name.getText() !== "actions" ||
      !node.initializer
    )
      return ts.forEachChild(node, visit);
    const table = ts.isSatisfiesExpression(node.initializer)
      ? node.initializer.expression
      : node.initializer;
    if (!ts.isObjectLiteralExpression(table))
      throw Error("Expected diagnostic actions");
    for (const field of table.properties) {
      if (
        !ts.isPropertyAssignment(field) ||
        !(ts.isStringLiteral(field.name) || ts.isIdentifier(field.name))
      )
        throw Error("Expected a named diagnostic");
      const id = field.name.text;
      const targets = new Set<string>();
      function collect(call: ts.Node) {
        if (ts.isCallExpression(call) && ts.isIdentifier(call.expression)) {
          const target = modules.get(call.expression.text);
          if (target) targets.add(target);
        }
        ts.forEachChild(call, collect);
      }
      collect(field.initializer);
      if (!targets.size || entries.has(id))
        throw Error("Missing or duplicate diagnostic target: " + id);
      entries.set(id, [...targets]);
    }
  }
  visit(tree);
  if (
    new Set(cases).size !== cases.length ||
    cases.length !== entries.size ||
    cases.some((id) => !entries.has(id))
  )
    throw Error("Diagnostic names and dispatch table differ");
  return entries;
}
