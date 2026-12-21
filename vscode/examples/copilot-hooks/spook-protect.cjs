// Copilot preToolUse sample. Keep tool arguments and paths out of output.
const { readFileSync } = require("node:fs");
const { posix } = require("node:path");

function decision({ toolName, toolArgs, cwd }) {
  if (toolName !== "edit" && toolName !== "create") return {};

  const args = typeof toolArgs === "string" ? JSON.parse(toolArgs) : toolArgs;
  if (typeof args?.path !== "string" || !args.path) return {};

  // Normalize both separator styles, including drive-qualified Windows paths.
  const path = (value) =>
    value.replaceAll("\\", "/").replace(/^[a-z]:\//i, "/");
  const target = posix.resolve(
    "/",
    path(cwd || process.cwd()),
    path(args.path),
  );
  if (/(?:^|\/)(?:\.storage(?:\/|$)|secrets\.ya?ml$)/i.test(target)) {
    return {
      permissionDecision: "deny",
      permissionDecisionReason:
        "Leave Home Assistant secrets and internal storage untouched. Use a !secret reference or describe the relevant Home Assistant settings.",
    };
  }

  // Preserve the user's normal permission checks. Never grant a tool access.
  return {};
}

try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  process.stdout.write(JSON.stringify(decision(event)));
} catch {
  // A JSON parse error can quote sensitive input. Do not print the exception.
  process.stdout.write(
    JSON.stringify({
      permissionDecision: "deny",
      permissionDecisionReason: "Could not parse the Copilot hook input.",
    }),
  );
}
