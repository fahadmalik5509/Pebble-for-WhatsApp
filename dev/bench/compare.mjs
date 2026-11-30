// Bench main against the perf branch and print the comparison.
// Run: node dev/bench/compare.mjs
// Requires PEBBLE_PLAYWRIGHT_ROOT when Playwright is not installed locally.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const tmp = fs.mkdtempSync(path.join(path.resolve(here), ".bench-"));
const mainExt = path.join(tmp, "extension");
fs.mkdirSync(mainExt);

// Extract main's extension tree without touching the working tree. A zip file
// avoids binary-corrupting pipes between git and tar.
const zip = path.join(tmp, "main-ext.zip");
execSync(`git -C "${repo}" archive --format=zip -o "${zip}" main:extension`, {
  stdio: "inherit",
});
execSync(
  `tar -xf "${zip}" -C "${mainExt}"`,
  { stdio: "inherit" },
);

const run = async (ext, label, shot) => {
  const out = path.join(tmp, `${label}.json`);
  execSync(
    `node "${path.join(here, "run.mjs")}" --ext "${ext}" --label ${label} --out "${out}"${shot ? ` --shot "${shot}"` : ""}`,
    { stdio: "inherit", env: process.env },
  );
  return JSON.parse(fs.readFileSync(out, "utf8"));
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const RUNS = 3;
const sample = async (ext, label, shot) => {
  const runs = [];
  for (let n = 0; n < RUNS; n++) runs.push(await run(ext, label, shot));
  const scenarios = Object.keys(runs[0].scenarios ?? {});
  return {
    ...runs[0],
    scenarios: Object.fromEntries(
      scenarios.map((scenario) => [
        scenario,
        Object.fromEntries(
          Object.keys(runs[0].scenarios[scenario]).map((metric) => [
            metric,
            +median(runs.map((r) => r.scenarios[scenario][metric])).toFixed(3),
          ]),
        ),
      ]),
    ),
  };
};

const mainShot = path.join(tmp, "main.png");
const branchShot = path.join(tmp, "branch.png");
const main = await sample(mainExt, "main", mainShot);
const branch = await sample(path.join(repo, "extension"), "branch", branchShot);

const a = fs.readFileSync(mainShot);
const b = fs.readFileSync(branchShot);
const samePixels = a.equals(b);
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12);

console.log("\n=== main vs branch (CDP metric deltas, lower is better) ===");
console.log("scenario  metric              main      branch    delta");
for (const scenario of ["idle", "hover", "reveal", "scroll"]) {
  for (const metric of ["ScriptDuration", "RecalcStyleDuration", "LayoutDuration", "TaskDuration"]) {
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
