import { it } from "vitest";
import { verifyRequired } from "../../scripts/behavior-scenes.js";

it("requires actual server readback for this behavior implementation", () => {
  verifyRequired(process.env.BEHAVIOR_BASE ?? "");
});
