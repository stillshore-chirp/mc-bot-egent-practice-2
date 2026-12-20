import { readFileSync } from "node:fs";
import { z } from "zod";
import { states } from "../src/evaluation/schema.js";

export const repository =
  "https://github.com/stillshore-chirp/mc-bot-egent-practice-2";
const prUrl = z
  .string()
  .refine(
    (s) =>
      s.startsWith(repository) &&
      /^\/pull\/[1-9]\d*(?:#(?:issuecomment-|pullrequestreview-|discussion_r)\d+)?$/u.test(
        s.slice(repository.length),
      ),
  );
const doc = z
  .string()
  .refine(
    (s) =>
      s.startsWith(repository) &&
      /^\/blob\/[a-f0-9]{7,40}\/(?:docs\/(?:[\w-]+\/)*[\w-]+\.md|tests\/e2e\/behavior-result\.json)$/u.test(
        s.slice(repository.length),
      ),
  );
const key = z.string().regex(/^[1-9]\d*\.[a-z]+(?:-[a-z]+)*$/u);
const metric = z
  .string()
  .regex(
    /^(?:verified|seconds|(?:[a-z0-9]+_)+(?:count|ms|seconds|minutes|points|flag|tokens|calls|items|hp|plants|rounds|chars|kib|ratio|fps|blocks|food))$/u,
  );
// A one-element cell is a value, never an implied denominator of one.
const value = z.number().nonnegative().max(1e12);
const cell = z.union([
  z.tuple([value]),
  z
    .tuple([z.int().nonnegative(), z.int().positive()])
    .refine(([n, d]) => n <= d),
]);
const note = z
  .string()
  .regex(
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}・ー、。]{2,80}$/u,
  );
const record = z.strictObject({
  key,
  environment: z.enum(["normal", "isolated", "synthetic"]),
  section: note,
  revision: z
    .string()
    .regex(/^[a-f0-9]{7,40}$/u)
    .nullable(),
  status: states,
  sources: z.array(z.union([prUrl, doc])).min(1),
  values: z.record(metric, cell),
  conditions: z
    .strictObject({
      game: z
        .string()
        .regex(/^\d+\.\d+(?:\.\d+)?$/u)
        .optional(),
      node: z
        .string()
        .regex(/^\d+\.\d+\.\d+$/u)
        .optional(),
      baseline: z
        .string()
        .regex(/^[a-f0-9]{7,40}$/u)
        .optional(),
      client: z
        .string()
        .regex(/^\d+\.\d+\.\d+$/u)
        .optional(),
      procedure: z
        .enum([
          "median-of-three",
          "trial-summary",
          "server-readback",
          "mock-api",
        ])
        .optional(),
      samples: z.int().positive().optional(),
    })
    .optional(),
  derived: z.array(metric).optional(),
  protocol: z
    .enum([
      "paired-memory",
      "equivalence",
      "file-db",
      "amp-final",
      "stub-sequence",
    ])
    .optional(),
  retestOf: key.optional(),
  supersedes: key.optional(),
});
export type Historical = z.infer<typeof record>;
const entry = z.strictObject({
  pr: z.int().positive(),
  url: prUrl,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u),
  priorSources: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).optional(),
  references: z.int().positive(),
  documents: z.array(doc),
  priorDocuments: z.array(doc).optional(),
  decision: z.enum(["included", "excluded", "review", "unavailable"]),
  reason: note,
  records: z.array(record),
});
export const ledger = z.strictObject({
  version: z.literal(1),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  cutoff: z.int(),
  total: z.int(),
  pulls: z.array(entry),
});
export function currentRecords(data: unknown) {
  const book = ledger.parse(data);
  const index = new Map<string, Historical>();
  const retired = new Set<string>();
  if (
    book.pulls.length !== book.total ||
    book.pulls.at(-1)?.pr !== book.cutoff ||
    book.start > book.end
  )
    throw Error("inventory");
  let last = 0;
  const known = new Set(book.pulls.map((p) => p.url));
  for (const p of book.pulls) {
    if (
      p.pr <= last ||
      p.url !== repository + "/pull/" + String(p.pr) ||
      (p.decision === "included") !== p.records.length > 0
    )
      throw Error("classification");
    last = p.pr;
    for (const row of p.records) {
      if (
        index.has(row.key) ||
        !row.key.startsWith(String(p.pr) + ".") ||
        !row.sources.includes(p.url) ||
        !Object.keys(row.values).length ||
        row.sources.some(
          (u) =>
            !known.has(u.split("#")[0] ?? "") &&
            !p.documents.includes(u) &&
            !p.priorDocuments?.includes(u),
        )
      )
        throw Error("source");
      for (const name of row.derived ?? [])
        if (!Object.hasOwn(row.values, name)) throw Error("derived");
      for (const [name, [v]] of Object.entries(row.values)) {
        if (/(?:flag|verified)$/u.test(name) && v !== 0 && v !== 1)
          throw Error("flag");
        if (
          /_(?:count|tokens|calls|items|rounds|chars|plants)$/u.test(name) &&
          !Number.isSafeInteger(v)
        )
          throw Error("unit");
      }
      index.set(row.key, row);
    }
  }
  for (const row of index.values()) {
    if (row.retestOf && (!index.has(row.retestOf) || row.key === row.retestOf))
      throw Error("retest");
    if (!row.supersedes) continue;
    let prior: Historical | undefined = row;
    const seen = new Set<string>();
    while (prior.supersedes) {
      if (seen.has(prior.key)) throw Error("cycle");
      seen.add(prior.key);
      prior = index.get(prior.supersedes);
      if (
        prior?.environment !== row.environment ||
        prior.protocol !== row.protocol
      )
        throw Error("revision");
    }
    if (retired.has(row.supersedes)) throw Error("conflicting correction");
    retired.add(row.supersedes);
  }
  const active = [...index.values()].filter((row) => !retired.has(row.key));
  return {
    book,
    active,
    get: (id: string) => {
      let row = index.get(id);
      while (row && retired.has(row.key)) {
        const old = row.key;
        row =
          active.find((r) => r.supersedes === old) ??
          [...index.values()].find((r) => r.supersedes === old);
      }
      if (!row) throw Error("missing evidence");
      return row;
    },
  };
}
export function history() {
  return currentRecords(
    JSON.parse(readFileSync("evaluation/history/ledger.json", "utf8")),
  );
}
