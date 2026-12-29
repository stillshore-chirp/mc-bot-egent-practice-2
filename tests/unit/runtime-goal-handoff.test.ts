import { it, expect } from "vitest";
import { CompanionStore } from "../../src/player/store.js";
import {
  FakeAgent,
  FakeBody,
  createRuntime,
  makeDecision,
  makeObservation,
  freshStore,
  look,
  deferred,
  eventually,
} from "./runtime-fixture.js";

const move = {
  kind: "move_to",
  position: { x: 0, y: 64, z: 0 },
  range: 1,
} as const;
const request = {
  source: "owner",
  title: "依頼者に近づく",
  successCondition: "依頼者との距離が2ブロック以内になる",
} as const;

it.each([
  "met",
  "nearby",
  "distant",
  "absent",
  "hidden",
  "wrongPlayer",
  "otherWorld",
  "old",
  "composite",
  "followup",
  "replaced",
  "failed",
  "newLife",
  "unknownHealth",
])(
  "keeps the saved goal separate from the active operation (%s)",
  async (scenario) => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const goal = {
      ...request,
      ...(scenario === "nearby"
        ? { successCondition: "オーナーから数ブロック以内に入る" }
        : {}),
      ...(scenario === "composite"
        ? {
            successCondition: request.successCondition + "まで進み、合図を待つ",
          }
        : {}),
    };
    const replacement = { ...request, title: "荷物を運ぶ" };
    const agent = new FakeAgent([
      { ...makeDecision([scenario === "followup" ? look : move]), goal },
    ]);
    const runtime = createRuntime(store, body, agent);
    const proceed = deferred<boolean>();
    body.executeHandler = async (op, _signal, b) => {
      await proceed.promise;
      const result = b.result(
        op,
        "first",
        scenario === "failed" ? "failed" : "successful",
        b.observation,
        b.observation,
        scenario !== "newLife",
      );
      b.observeHandler = () => {
        if (scenario === "replaced") store.save({ goal: replacement });
        const view = makeObservation({
          health: scenario === "unknownHealth" ? null : 20,
        });
        b.observation = {
          ...view,
          observedAt:
            scenario === "old" ? "2020-01-01T00:00:00.000Z" : view.observedAt,
          perception: {
            ...view.perception,
            ...(scenario === "absent"
              ? {}
              : {
                  ownerPositionException: {
                    source: "owner_position_exception" as const,
                    currentlyVisible: scenario !== "hidden",
                    username:
                      scenario === "wrongPlayer" ? "Visitor" : "Builder",
                    position: {
                      x: scenario === "distant" ? 2.1 : 2,
                      y: 64,
                      z: 0,
                      dimension:
                        scenario === "otherWorld" ? "the_nether" : "overworld",
                    },
                  },
                }),
          },
        };
      };
      return result;
    };
    const turn = runtime.receiveChat("Builder", "合流地点へ移動");
    try {
      await eventually(() => runtime.status().currentOperation !== null);
      expect(runtime.recordingStatus()).toMatchObject({
        goal,
        savedGoal: null,
        executingHead: true,
      });
    } finally {
      proceed.resolve(true);
      await turn;
    }
    const savedGoal =
      scenario === "met" || scenario === "nearby"
        ? null
        : scenario === "replaced"
          ? replacement
          : goal;
    expect(store.snapshot().goal).toEqual(savedGoal);
    expect(runtime.recordingStatus()).toMatchObject({
      goal: null,
      savedGoal,
      currentOperation: null,
    });
  },
);

it("retains an interrupted owner goal across a database reopen without replaying it", async () => {
  const { store, path } = freshStore();
  store.save({ goal: request, plan: makeDecision([move]).plan });
  const runtime = createRuntime(store, new FakeBody(store), new FakeAgent([]));
  await runtime.stop("Builder");
  await runtime.shutdown();
  const other = CompanionStore.open(path, { ownerUsername: "Builder" });
  try {
    const next = createRuntime(other, new FakeBody(other), new FakeAgent([]));
    await next.start();
    expect(next.recordingStatus()).toMatchObject({
      stopped: true,
      goal: null,
      savedGoal: request,
      plan: null,
      currentOperation: null,
    });
    await next.shutdown();
  } finally {
    other.close();
  }
});
