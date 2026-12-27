import { execFileSync } from "node:child_process";

import { checkTimings } from "../budgets.ts";

const samples = [];
for (let run = 1; run <= 3; run++) {
  const output = execFileSync(
    process.execPath,
    [process.env.npm_execpath, "run", "test:performance"],
    {
      cwd: new URL("../../../", import.meta.url),
      env: { ...process.env, SPOOK_PROFILE_MEMORY: "0" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const result = /^Studio measurements (.+)$/m.exec(output);
  if (!result) throw Error("Missing Studio measurements for run " + run);
  console.log("Run", run, result[1]);
  samples.push(JSON.parse(result[1]));
}
console.log("Studio medians", checkTimings(samples));
