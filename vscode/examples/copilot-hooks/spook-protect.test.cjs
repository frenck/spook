const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const config = require("./spook-protect.json");

function run(event) {
  const result = spawnSync(
    process.execPath,
    [require.resolve("./spook-protect.cjs")],
    {
      input: typeof event === "string" ? event : JSON.stringify(event),
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.doesNotMatch(result.stdout, /private-canary/);
  return JSON.parse(result.stdout);
}

test("the project hook runs the reviewed script before tool use", () => {
  assert.equal(config.version, 1);
  assert.equal(
    config.hooks.preToolUse[0].command,
    "node .github/hooks/spook-protect.cjs",
  );
});

test("direct edits and creates protect secrets and internal storage", () => {
  for (const [cwd, path] of [
    ["/config", "secrets.yaml"],
    ["/config", "packages/../Secrets.yml"],
    ["/config", "/private-canary/.storage/core.config_entries"],
    ["/config/.storage", "auth"],
    ["C:\\config", "C:\\config\\.storage\\lovelace"],
  ]) {
    const args = { path, content: "private-canary" };
    for (const [toolName, toolArgs] of [
      ["edit", JSON.stringify(args)],
      ["create", args],
    ]) {
      const result = run({ cwd, toolName, toolArgs });
      assert.equal(result.permissionDecision, "deny");
      assert.ok(result.permissionDecisionReason);
    }
  }
});

test("other tools and ordinary YAML retain normal permissions", () => {
  for (const [toolName, path] of [
    ["edit", "configuration.yaml"],
    ["create", "my-secrets.yaml"],
    ["edit", ".storage-example/config"],
    ["edit", "secrets.yaml.example"],
    ["view", "secrets.yaml"],
    ["bash", ".storage/core.config_entries"],
  ]) {
    assert.deepEqual(run({ toolName, toolArgs: { path } }), {});
  }
});

test("malformed input does not echo the event", () => {
  for (const input of [
    "private-canary",
    { toolName: "edit", toolArgs: "private-canary" },
  ])
    assert.equal(run(input).permissionDecision, "deny");
});
