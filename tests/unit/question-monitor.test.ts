import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { CompanionStore } from "../../src/player/store.js";

it("distinguishes queue health, reply evidence and incomplete snapshots", () => {
  const dir = mkdtempSync(join(tmpdir(), "question-test-"));
  const path = join(dir, "room.sqlite");
  const store = CompanionStore.open(path);
  onTestFinished(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function check(state: unknown, status: number) {
    store.writeRoom(state);
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/question-monitor.ts", path],
      { encoding: "utf8", timeout: 5000 },
    );
    expect(result.status).toBe(status);
    expect(result.stdout + result.stderr).not.toContain("private-marker");
    return result.stdout ? (JSON.parse(result.stdout) as unknown) : null;
  }
  const root = {
    id: 1,
    at: Date.now(),
    from: "bot",
    topic: "general",
    text: "private-marker",
    job: null,
    thread: null,
    important: false,
    read: true,
    resolved: true,
    approval: null,
    proposal: null,
    version: null,
  };
  const reply = {
    ...root,
    id: 3,
    from: "owner",
    thread: 1,
    channel: "dashboard",
  };
  const read = (messages: unknown[], status = 0) =>
    check({ jobs: [], messages }, status);
  // Both roots exist. A structurally valid response could still answer the wrong one.
  expect(read([reply, { ...root, id: 2 }, root])).toMatchObject({
    broken: 0,
    conflictingRoots: 0,
    missingRoots: 0,
    crossChannel: 0,
  });
  expect(read([reply])).toMatchObject({ missingRoots: 1 });
  expect(read([reply, { ...root, channel: "game" }])).toMatchObject({
    crossChannel: 1,
  });
  expect(read([{ ...reply, thread: 3 }], 1)).toMatchObject({
    conflictingRoots: 1,
  });
  expect(
    read(
      [
        {
          ...root,
          topic: "question",
          resolved: false,
          at: Date.now() - 901000,
        },
      ],
      1,
    ),
  ).toMatchObject({ overdueConsultations: 1, waiting: 0 });
  expect(check({ jobs: [] }, 2)).toBeNull();
  expect(check({ messages: [] }, 2)).toBeNull();
}, 15000);
