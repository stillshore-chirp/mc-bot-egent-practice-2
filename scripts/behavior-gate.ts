import { readFileSync } from "node:fs";
import { environmentKey } from "./behavior-inputs.js";
import { git, plan, verifyRequired, verifySubmission } from "./behavior-scenes.js";
import { proof, reportPath } from "./behavior-proof.js";

const [mode, base = ""] = process.argv.slice(2);
try {
  if (mode === "plan") {
    const { required, excluded, reason } = plan(
      base || git("merge-base", "origin/main", "HEAD"),
      false,
      process.env.COMPANION_SMOKE_SERVER_JAR ? environmentKey() : undefined,
    );
    console.log(JSON.stringify({ required, excluded, reason }));
  } else if (mode === "submission") {
    console.log(JSON.stringify(verifySubmission(base)));
  } else if (mode === "verify" || mode === "integration" || mode === "weekly") {
    const status = verifyRequired(base, mode !== "verify");
    console.log(JSON.stringify(status));
    if (mode === "weekly") {
      const doc = proof.parse(JSON.parse(readFileSync(reportPath, "utf8")));
      const age = Date.now() - Date.parse(doc.completed);
      if (age < 0 || age > 7 * 86400000) throw Error();
    }
  } else throw Error();
} catch {
  if (mode === "plan")
    console.log(
      JSON.stringify({ required: ["full"], reason: "no verified baseline" }),
    );
  else {
    console.error(
      mode === "submission"
        ? "Invalid baseline, historical record or required scene evidence."
        : "Missing, stale or inconsistent Paper evidence. Check the baseline and run npm run test:behavior.",
    );
    process.exitCode = 1;
  }
}
