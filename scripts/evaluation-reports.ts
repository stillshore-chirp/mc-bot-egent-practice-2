import { writeFileSync } from "node:fs";
import { differences, reportPages } from "./evaluation-pages.js";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--check"))
  throw Error("usage: eval:reports [--check]");
const pages = await reportPages();
const changed = differences(pages);
if (args[0] === "--check") {
  if (changed.length)
    throw Error("regenerate with npm run eval:reports: " + changed.join(", "));
} else {
  for (const [path, content] of pages)
    if (changed.includes(path)) writeFileSync(path, content);
}
console.log(`reports ${pages.size - 2}, changed ${changed.length}`);
