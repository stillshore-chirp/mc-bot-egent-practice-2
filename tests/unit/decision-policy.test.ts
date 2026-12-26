import { expect, it, vi } from "vitest";
import {
  compareDecision,
  rejection,
  type Policy,
} from "../e2e/decision-policy.js";
import {
  freshStore,
  FakeBody,
  FakeAgent,
  createRuntime,
  makeDecision,
  makeObservation,
  makeNearbyHostiles,
  hostileEntity,
  gearItem,
  deferred,
  eventually,
  look,
} from "./runtime-fixture.js";
import type { CompanionDecision } from "../../src/player/agent.js";

const safe = () => makeObservation({ nearbyHostiles: makeNearbyHostiles([]) });
const threat = () =>
  makeObservation({
    nearbyHostiles: makeNearbyHostiles([
      { ...hostileEntity(4, 5), name: "creeper" },
    ]),
  });
const choice: CompanionDecision = {
  ...makeDecision(),
  goal: null,
  activity: "timber",
  plan: null,
};
const contact = {
  type: "state_changed",
  reason: "entities",
  visibleHostile: true,
  at: new Date().toISOString(),
} as const;

function setup(mode: Policy) {
  const { store } = freshStore();
  const body = Object.assign(new FakeBody(store), {
    worksite: () => ({
      cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
      targets: () => [],
    }),
  });
  body.observation = safe();
  const request = deferred<CompanionDecision>();
  const exit = deferred<undefined>();
  body.executeHandler = async (op, _, b) => {
    await exit.promise;
    b.observation = safe();
    return b.result(op, "exit", "successful", b.observation);
  };
  const abort = new AbortController();
  const ask = vi.fn(async (_signal: AbortSignal) => choice);
  ask.mockImplementationOnce(() => request.promise);
  const marks: string[] = [];
  const run = () =>
    compareDecision(
      mode,
      body.observation,
      abort.signal,
      "Owner",
      body,
      ask,
      (e) => marks.push(e),
    );
  const summon = () => {
    body.observation = threat();
    body.emit(contact);
    body.emit(contact);
  };
  return { body, ask, marks, request, exit, abort, run, summon };
}

it.each(["A", "B", "C", "D"] as const)(
  "does not escape from a stale notification under %s",
  async (mode) => {
    const s = setup(mode);
    const task = s.run();
    s.body.emit(contact);
    s.request.resolve(choice);
    expect(await task).toBe(choice);
    expect(s.body.executed).toHaveLength(0);
    expect(s.ask).toHaveBeenCalledTimes(1);
    expect(s.body.listeners.size).toBe(0);
  },
);

it.each(["B", "C", "D"] as const)(
  "separates an ignored cancellation from a single escape under %s",
  async (mode) => {
    const s = setup(mode);
    const task = s.run();
    s.summon();
    await eventually(() => s.body.executed.length === 1);
    expect(s.body.executed[0]?.kind).toBe("move_to");
    expect(s.ask.mock.calls[0]?.[0].aborted).toBe(mode === "B");
    if (mode === "B") {
      s.exit.resolve(undefined);
      expect(await task).toBe(choice);
      s.request.resolve(makeDecision([look]));
    } else {
      s.request.resolve(choice);
      expect(s.marks).toEqual(["interrupt"]);
      s.exit.resolve(undefined);
      expect(await task).toBe(choice);
    }
    expect(s.body.executed).toHaveLength(1);
    expect(s.ask).toHaveBeenCalledTimes(mode === "C" ? 1 : 2);
    expect(s.marks).toEqual([
      "interrupt",
      "guardEnd",
      mode === "C" ? "reuse" : "retry",
    ]);
    expect(s.body.listeners.size).toBe(0);
  },
);

it.each(["event", "reply"] as const)(
  "checks exposure even when %s wins the same JS turn",
  async (first) => {
    const s = setup("C");
    const task = s.run();
    if (first === "event") s.summon();
    s.request.resolve(makeDecision([look]));
    if (first === "reply") s.summon();
    s.exit.resolve(undefined);
    expect(await task).toBe(choice);
    expect(s.marks).toContain("retry");
    expect(s.body.executed.map((o) => o.kind)).toEqual(["move_to"]);
  },
);

it("invalidates a held answer on owner stop and keeps the persisted stop", async () => {
  const { store } = freshStore();
  const body = new FakeBody(store);
  const request = deferred<CompanionDecision>();
  const agent = new FakeAgent([
    async (input, signal) => {
      if (!signal) throw new Error("missing signal");
      return compareDecision(
        "C",
        input.observation,
        signal,
        "Builder",
        body,
        () => request.promise,
        () => undefined,
      );
    },
  ]);
  const runtime = createRuntime(store, body, agent);
  const task = runtime.receiveChat("Builder", "作業用の資材を準備");
  await eventually(() => agent.inputs.length === 1);
  await runtime.stop("Builder");
  request.resolve({ ...makeDecision([look]), relationshipSummary: "invalid" });
  await task;
  expect(store.snapshot().stopped).toBe(true);
  expect(store.snapshot().relationshipSummary).not.toBe("invalid");
  expect(body.executed).toHaveLength(0);
});

it("rejects stale targets, new hazards, inventory changes and side effects", () => {
  const old = safe();
  expect(rejection(old, old, choice)).toBeUndefined();
  expect(rejection(old, threat(), choice)).toBe("visibility");
  expect(rejection(old, { ...old, dimension: "the_nether" }, choice)).toBe(
    "dimension",
  );
  expect(
    rejection(old, { ...old, self: { ...old.self, health: 15 } }, choice),
  ).toBe("health");
  expect(
    rejection(
      old,
      { ...old, self: { ...old.self, inventory: [gearItem("oak_log", 1)] } },
      choice,
    ),
  ).toBe("inventory");
  for (const a of [
    { ...choice, speech: "done" },
    { ...choice, relationshipSummary: "changed" },
    { ...choice, plan: makeDecision([look]).plan },
  ])
    expect(rejection(old, old, a)).toBeDefined();
});

it("counts living and unknown contacts, not a confirmed death animation", () => {
  const dead = makeObservation({
    nearbyHostiles: makeNearbyHostiles([{ ...hostileEntity(1, 5), health: 0 }]),
  });
  expect(rejection(safe(), dead, choice)).toBeUndefined();
  const hidden = makeObservation({
    nearbyHostiles: {
      ...makeNearbyHostiles([]),
      candidateSearchMayBeTruncated: true,
    },
  });
  expect(rejection(safe(), hidden, choice)).toBe("visibility");
  expect(rejection(safe(), threat(), choice)).toBe("visibility");
});

it("discards the late response when control is withdrawn mid-escape", async () => {
  const s = setup("C");
  const task = s.run();
  s.summon();
  await eventually(() => s.body.executed.length === 1);
  s.request.resolve(choice);
  s.abort.abort();
  s.exit.resolve(undefined);
  await expect(task).rejects.toThrow();
  expect(s.marks).toEqual(["interrupt"]);
  expect(s.body.listeners.size).toBe(0);
});

it("does not start work from a replan if a second contact appeared", async () => {
  const s = setup("B");
  const second = deferred<CompanionDecision>();
  s.ask.mockImplementationOnce(() => second.promise);
  const task = s.run();
  s.summon();
  s.exit.resolve(undefined);
  await eventually(() => s.ask.mock.calls.length === 2);
  s.summon();
  second.resolve(choice);
  await expect(task).rejects.toThrow("unsafe answer");
  s.request.resolve(choice);
  expect(s.body.executed).toHaveLength(1);
});

it("keeps the guard armed after a false alarm", async () => {
  const s = setup("C");
  const task = s.run();
  s.body.emit(contact);
  await eventually(() => s.body.observeCalls === 1);
  s.summon();
  await eventually(() => s.body.executed.length === 1);
  s.exit.resolve(undefined);
  s.request.resolve(choice);
  expect(await task).toBe(choice);
  expect(s.marks).toContain("reuse");
});
