import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  writeFileSync,
  readFileSync,
  renameSync,
  readdirSync,
  mkdirSync,
  appendFileSync,
  openSync,
  readSync,
  closeSync,
} from "node:fs";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import {
  manifest,
  line,
  type Context,
  type Manifest,
  type Observation,
} from "./schema.js";

export function runRoot() {
  return join(process.env.COMPANION_EVAL_DIR ?? "data/evaluation", "runs");
}
const now = () => new Date().toISOString();
function git(...args: string[]) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2500,
    }).trim();
  } catch {
    return null;
  }
}
function hashFiles(...paths: string[]) {
  try {
    const hash = createHash("sha256");
    for (const path of paths.sort()) {
      const data = readFileSync(path);
      hash.update(JSON.stringify([path, data.length])).update(data);
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}
function tree(dir: string) {
  try {
    return hashFiles(
      ...readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((f) => /\.[cm]?[jt]s$/u.test(f))
        .map((f) => join(dir, f)),
    );
  } catch {
    return null;
  }
}
function binary(path: string | undefined) {
  if (!path) return null;
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(65536),
        hash = createHash("sha256");
      for (;;) {
        const n = readSync(fd, buf);
        if (!n) return hash.digest("hex");
        hash.update(buf.subarray(0, n));
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
interface Options {
  game?: string | undefined;
  model?: string;
  effort?: string | undefined;
  settings?: object;
  promptVersion?: string;
}
function initial(
  environment: Context["environment"],
  id: string,
  options: Options,
): Manifest {
  const status = git("status", "--porcelain", "--untracked-files=normal");
  const entry = import.meta.url.endsWith(".ts") ? "source" : "dist";
  const dir = entry === "source" ? "src" : "dist";
  const e = process.env;
  const smoke = environment === "isolated";
  const respawn =
    e.COMPANION_SMOKE_SCENARIO === "respawn" ||
    e.COMPANION_SMOKE_SCENARIO === "respawn-mirror";
  const flags = {
    via: smoke && !!e.COMPANION_SMOKE_VIAVERSION_JAR,
    record: smoke && e.COMPANION_SMOKE_RECORD === "1",
    restart: smoke && e.COMPANION_SMOKE_RESTART === "1",
    birch: smoke && e.COMPANION_SMOKE_BIRCH === "1",
    fieldwork: smoke && e.COMPANION_SMOKE_FIELDWORK === "1",
  };
  const known = (v: string, allowed: string[]) =>
    allowed.includes(v) ? v : "other";
  const ref = (s: string | undefined) =>
    s && /^[1-9]\d{0,8}$/u.test(s) ? Number(s) : null;
  const requested = options.model ?? "";
  const digest = (x: unknown) =>
    createHash("sha256").update(JSON.stringify(x)).digest("hex");
  return manifest.parse({
    version: 1,
    id,
    start: now(),
    end: null,
    status: "running",
    written: 0,
    dropped: 0,
    checksum: null,
    context: {
      environment,
      protocol: smoke ? (respawn ? 3 : 2) : 1,
      revision: git("rev-parse", "HEAD"),
      dirty: status === null ? null : status !== "",
      entry,
      implementation: tree(dir),
      dependencies: hashFiles("package-lock.json"),
      harness: smoke
        ? tree("tests/e2e")
        : environment === "normal"
          ? hashFiles(
              dir + "/player/agent." + (entry === "source" ? "ts" : "js"),
            )
          : hashFiles(
              "scripts/benchmark-companion.ts",
              "tests/support/loaded-world.ts",
            ),
      node: process.versions.node,
      platform: known(process.platform, ["darwin", "linux", "win32"]),
      arch: known(process.arch, ["arm64", "x64"]),
      game: options.game ?? (environment === "synthetic" ? "1.21.11" : null),
      flags,
    },
    experiment: {
      base:
        e.COMPANION_EVAL_BASE && /^[\da-f]{40}$/u.test(e.COMPANION_EVAL_BASE)
          ? e.COMPANION_EVAL_BASE
          : null,
      issue: ref(e.COMPANION_EVAL_ISSUE),
      pr: ref(e.COMPANION_EVAL_PR),
      model:
        manifest.shape.experiment.shape.model.safeParse(requested).data ?? null,
      effort: options.effort ?? null,
      prompt: options.promptVersion
        ? digest([
            options.promptVersion,
            hashFiles(
              dir + "/player/agent." + (entry === "source" ? "ts" : "js"),
            ),
          ])
        : null,
      settings: digest([
        flags,
        options.settings ?? null,
        smoke ? binary(e.COMPANION_SMOKE_VIAVERSION_JAR) : null,
        smoke ? binary(e.COMPANION_SMOKE_VIABACKWARDS_JAR) : null,
      ]),
      server: smoke ? binary(e.COMPANION_SMOKE_SERVER_JAR) : null,
      control: smoke
        ? "harness"
        : environment === "synthetic"
          ? "synthetic"
          : "local-or-model",
    },
  });
}
function warn(count: number) {
  console.error("Evaluation recording incomplete; missing rows:", count);
}
/** Sync commits only at trial boundaries in offline harnesses. Live rows go
 * through a single bounded ordered writer. Never block the game on the disk. */
export class Run {
  private pending = Promise.resolve();
  private queued = 0;
  private closed = false;
  private lost = 0;
  private submitted = 0;
  private readonly hash = createHash("sha256");
  private readonly file: string;
  private constructor(
    private readonly folder: string,
    private readonly info: Manifest,
    private readonly capacity: number,
  ) {
    mkdirSync(folder, { mode: 0o700 });
    this.file = join(folder, "observations.jsonl");
    writeFileSync(this.file, "", { flag: "wx", mode: 0o600 });
    this.save();
  }
  static open(
    environment: Context["environment"],
    options: Options = {},
    capacity = 512,
  ) {
    try {
      const id = randomUUID(),
        root = runRoot();
      mkdirSync(root, { recursive: true, mode: 0o700 });
      return new Run(
        join(root, id),
        initial(environment, id, options),
        capacity,
      );
    } catch {
      console.error(
        "Evaluation recording unavailable. This run will not be saved.",
      );
      return undefined;
    }
  }
  private save() {
    const tmp = join(this.folder, "manifest.tmp");
    writeFileSync(
      tmp,
      JSON.stringify(manifest.parse(this.info), null, 2) + "\n",
      { mode: 0o600 },
    );
    renameSync(tmp, join(this.folder, "manifest.json"));
  }
  drop() {
    this.lost++;
    // Aborted reply producers can deliver their last notification after shutdown.
    // Keep the finalized rows intact, but withdraw the completion claim.
    if (this.info.end !== null) {
      this.info.status = "incomplete";
      this.info.dropped = this.lost;
      try {
        this.save();
      } catch {
        warn(this.lost);
      }
    }
    if (this.lost === 1 || this.lost % 100 === 0) warn(this.lost);
  }
  record(row: Observation) {
    try {
      const seq = ++this.submitted;
      if (this.closed || this.queued >= this.capacity) {
        this.drop();
        return;
      }
      const data =
        JSON.stringify(
          line.parse({ ...row, seq, id: this.info.id, version: 1 }),
        ) + "\n";
      const written = () => {
        this.hash.update(data);
        this.info.written++;
      };
      if (this.info.context.environment !== "normal") {
        appendFileSync(this.file, data);
        written();
        return;
      }
      this.queued++;
      this.pending = this.pending.then(async () => {
        try {
          await appendFile(this.file, data);
          written();
        } catch {
          this.drop();
        } finally {
          this.queued--;
        }
      });
    } catch {
      this.drop();
    }
  }
  async finish(ok: boolean) {
    if (this.closed) return;
    this.closed = true;
    let timer: NodeJS.Timeout | undefined;
    try {
      const drained = await Promise.race([
        this.pending.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), 3000);
        }),
      ]);
      if (!drained) {
        warn(this.queued + this.lost);
        return;
      }
    } finally {
      clearTimeout(timer);
    }
    this.info.end = now();
    this.info.checksum = this.hash.digest("hex");
    this.info.dropped = this.lost;
    this.info.status = this.lost ? "incomplete" : ok ? "finished" : "failed";
    try {
      this.save();
    } catch {
      warn(this.lost);
    }
    if (this.lost) warn(this.lost);
  }
}
