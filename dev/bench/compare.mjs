// Bench main against the working tree and print the comparison.
// Run: node dev/bench/compare.mjs
// Requires PEBBLE_PLAYWRIGHT_ROOT when Playwright is not installed locally.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const tmp = fs.mkdtempSync(path.join(here, ".bench-"));
const mainExt = path.join(tmp, "extension");
const scenarios = ["idle", "hover", "reveal", "scroll"];
fs.mkdirSync(mainExt);

// Extract main's extension tree without touching the working tree. A zip file
// avoids binary-corrupting pipes between git and tar.
const zip = path.join(tmp, "main-ext.zip");
execFileSync(
  "git",
  ["-C", repo, "archive", "--format=zip", "-o", zip, "main:extension"],
  { stdio: "inherit" },
);
execFileSync("tar", ["-xf", zip, "-C", mainExt], { stdio: "inherit" });

function run(ext, label, shot) {
  const out = path.join(tmp, `${label}.json`);
  execFileSync(
    process.execPath,
    [
      path.join(here, "run.mjs"),
      "--ext",
      ext,
      "--label",
      label,
      "--out",
      out,
      "--shot",
      shot,
    ],
    { stdio: "inherit" },
  );
  return JSON.parse(fs.readFileSync(out, "utf8"));
}

function sample(ext, label, shot) {
  const runs = [];
  for (let n = 0; n < 3; n++) runs.push(run(ext, label, shot));
  const summary = { label, ext };
  for (const scenario of scenarios) {
    summary[scenario] = {};
    for (const metric of Object.keys(runs[0][scenario])) {
      const values = runs.map((result) => result[scenario][metric]);
      values.sort((a, b) => a - b);
      summary[scenario][metric] = values[1];
    }
  }
  return summary;
}

const mainShot = path.join(tmp, "main.png");
const branchShot = path.join(tmp, "branch.png");
const main = sample(mainExt, "main", mainShot);
const branch = sample(path.join(repo, "extension"), "branch", branchShot);

const a = fs.readFileSync(mainShot);
const b = fs.readFileSync(branchShot);
const samePixels = a.equals(b);
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12);

console.log("\n=== main vs branch (median of 3 runs, lower is better) ===");
console.log("scenario  metric              main      branch    delta");
for (const scenario of scenarios) {
  for (const metric of Object.keys(main[scenario])) {
    const m = main[scenario][metric];
    const b = branch[scenario][metric];
    const pct = m > 0 ? `${(((b - m) / m) * 100).toFixed(0)}%` : "n/a";
    console.log(
      `${scenario.padEnd(9)} ${metric.padEnd(19)} ${String(m).padStart(7)}ms ${String(b).padStart(7)}ms ${pct.padStart(6)}`,
    );
  }
}
console.log(
  `\nscreenshots identical: ${samePixels ? "YES (zero visual change)" : `NO (main ${sha(mainShot)} vs branch ${sha(branchShot)})`}`,
);
fs.writeFileSync(path.join(tmp, "summary.json"), JSON.stringify({ main, branch, samePixels }, null, 2));
console.log(`results: ${tmp}`);
