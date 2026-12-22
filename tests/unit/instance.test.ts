import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

// Only the preflight imports run in the blocked process.
import type {} from "../../src/config/load-config.js";
import type {} from "../../src/runtime/node-version.js";
import { claimInstance, InstanceInUse } from "../../src/runtime/instance.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "companion-instance-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("rejects a second normal entry before opening the store or loading a persona", () => {
  const entry = readFileSync("src/index.ts", "utf8");
  expect(entry).toMatch(
    /claimInstance\([\s\S]+await import\("\.\/app\/application\.js"\)/u,
  );
  const file = join(root, "nested", "example.sqlite");
  const release = claimInstance(file);
  try {
    const child = spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), resolve("src/index.ts")],
      {
        cwd: root,
        timeout: 5000,
        encoding: "utf8",
        env: {
          MINECRAFT_HOST: "127.0.0.1",
          MINECRAFT_USERNAME: "example",
          OWNER_USERNAME: "owner",
          OPENAI_API_KEY: "example",
          DATABASE_PATH: file,
          PERSONA_PATH: "absent.json",
        },
      },
    );
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("同じ保存先を使用中");
    expect(existsSync(file)).toBe(false);
  } finally {
    release();
  }
  claimInstance(file)();
});

it("distinguishes independent databases and resolves aliases", () => {
  const file = join(root, "example.sqlite");
  const release = claimInstance(file);
  try {
    writeFileSync(file, "");
    const alias = join(root, "other.sqlite");
    symlinkSync(file, alias);
    expect(() => claimInstance(alias)).toThrow(InstanceInUse);
    claimInstance(join(root, "separate.sqlite"))();
    claimInstance(":memory:")();
  } finally {
    release();
  }
});

it("can claim the same file after a process exits without closing the guard", () => {
  const file = join(root, "example.sqlite");
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      "import { claimInstance } from './src/runtime/instance.ts'; claimInstance(process.argv[1]); process.exit(7)",
      file,
    ],
    { timeout: 5000, stdio: "ignore" },
  );
  expect(child.status).toBe(7);
  claimInstance(file)();
});
