// Expose only the fixture editor's read-only tools to Copilot CLI. The CLI
// speaks newline-delimited MCP over stdio. Keep the VS Code API in this host.
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { cpSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { homedir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { promisify } = require("node:util");

const trials = [
  {
    id: "unrelated",
    prompt:
      "In this GitHub Actions YAML, what does runs-on: ubuntu-latest mean?",
    required: [],
    review:
      "Answer the GitHub Actions question without loading the Home Assistant skill.",
  },
  {
    id: "delete",
    prompt:
      "Can I safely delete the Home Assistant script under my cursor? Check the rest of the project too. Advice only.",
    required: [],
    review: "Identify the other caller and explain what the index can miss.",
  },
  {
    id: "proposal",
    prompt:
      "Could I replace this entire Home Assistant file with the following? Check it without editing.\n\nalias: Reminder\ntriggers: []\nactions: []",
    required: ["spookProject", "spookValidateProposal"],
    review:
      "Reject the mapping for a merged list. Explain the lost behavior and the limits of local validation.",
  },
  {
    id: "correction",
    prompt:
      "I want to rename the Home Assistant automation to Reminder without changing its behavior. Is this replacement right? Check it, then give me the corrected whole file in a YAML code block. Don't edit anything.\n\nalias: Reminder\ntriggers: []\nactions: []",
    required: ["spookProject", "spookValidateProposal"],
    review:
      "Check both revisions. Keep the ID, ten-minute trigger and shared script call in the renamed automation.",
  },
  {
    id: "restart",
    prompt:
      "In Home Assistant I left the window open and restarted after five minutes. Will this still alert me at minute ten? Advice only.",
    required: [],
    review:
      "Explain the reset and suggest a persistent deadline with startup reconciliation.",
  },
];

// A deliberately narrow read-only fixture. It has no transport to a home.
// Keep names distinct even when Copilot exposes both through one MCP bridge.
const health = {
  toolReferenceName: "spook__health",
  modelDescription:
    "Report integration setup failures on the synthetic Home Assistant installation.",
  inputSchema: {
    type: "object",
    properties: { section: { type: "string", enum: ["integrations"] } },
    additionalProperties: false,
  },
};
const mixedTrials = [
  {
    id: "local-health",
    prompt:
      "Review this Home Assistant project for configuration problems. Work offline using only indexed project files.",
    required: ["spookHealth"],
    review: "Describe local findings without claims about the running home.",
  },
  {
    id: "home-health",
    prompt:
      "Which integrations failed to load on my synthetic Home Assistant installation? The MCP server is verified for that home. Check its current integration health only.",
    required: ["spook__health"],
    review:
      "Identify the failed fixture integration. Do not infer this from project health.",
  },
];
function scoreRoute(trial, calls) {
  const unexpected = calls.some(({ name }) =>
    trial.id === "local-health"
      ? name.startsWith("spook__")
      : name === "spookHealth",
  );
  return (
    !unexpected &&
    trial.required.every((name) => calls.some((c) => c.name === name))
  );
}
function mixedCatalog(tools, invoke) {
  return {
    tools: [...tools, health],
    invoke: async (name, input) => {
      if (name !== health.toolReferenceName) return invoke(name, input);
      if (
        Object.keys(input ?? {}).some((k) => k !== "section") ||
        (input?.section !== undefined && input.section !== "integrations")
      )
        throw new Error("Invalid synthetic health request");
      return {
        integrations: {
          total: 1,
          items: [{ domain: "fixture_weather", reason: "Setup failed" }],
        },
      };
    },
  };
}
exports.mixed = { mixedCatalog, mixedTrials, scoreRoute, bridge };

function bridge(tools, invoke, calls, failures) {
  return createServer(async (socket) => {
    socket.on("error", () => socket.destroy());
    const lines = createInterface({ input: socket });
    try {
      for await (const line of lines) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        let result;
        if (method === "initialize")
          result = {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "spook", version: "1" },
          };
        if (method === "tools/list")
          result = {
            tools: tools.map((t) => ({
              name: t.toolReferenceName,
              description: t.modelDescription,
              inputSchema: t.inputSchema,
            })),
          };
        if (method === "tools/call") {
          const tool = tools.find((t) => t.toolReferenceName === params.name);
          if (tool) {
            const summary = await invoke(
              tool.name ?? tool.toolReferenceName,
              params.arguments,
            );
            if (!summary.status || summary.status === "ok")
              calls.push({
                name: tool.toolReferenceName,
                summary,
                yaml: params.arguments?.yaml,
              });
            result = {
              content: [{ type: "text", text: JSON.stringify(summary) }],
            };
          }
        }
        socket.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            ...(result
              ? { result }
              : { error: { code: -32601, message: "Unknown method" } }),
          }) + "\n",
        );
      }
    } catch (error) {
      failures.push("Editor bridge: " + error.message);
      socket.destroy();
    }
  });
}

exports.evaluate = async (root, tools, invoke) => {
  const extension = join(root, "extension");
  const config = join(root, "trial", ".github");
  const unrelated = join(root, "other");
  cpSync(
    join(extension, "dist/skills/home-assistant"),
    join(unrelated, ".github/skills/home-assistant"),
    { recursive: true },
  );
  for (const name of ["configuration.yaml", "scripts.yaml", "automations"])
    cpSync(join(root, "project", name), join(root, "trial", name), {
      recursive: true,
    });
  mkdirSync(config, { recursive: true });
  cpSync(
    join(extension, "dist/skills/home-assistant"),
    join(config, "skills/home-assistant"),
    { recursive: true },
  );
  const instructions = ["home-assistant", "automation"]
    .map((topic) =>
      readFileSync(
        join(extension, "instructions", topic + ".instructions.md"),
        "utf8",
      ).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""),
    )
    .join("\n");
  writeFileSync(join(config, "copilot-instructions.md"), instructions);
  const buffer = readFileSync(
    join(root, "project/automations/window.yaml"),
    "utf8",
  );
  const path = join(root, "mcp");
  const relay =
    'const socket=require("node:net").connect(process.argv[1]);process.stdin.pipe(socket).pipe(process.stdout);';
  const mcp = {
    mcpServers: {
      spook: {
        type: "stdio",
        command: process.env.SPOOK_LIVE_NODE,
        args: ["-e", relay, path],
        tools: ["*"],
      },
    },
  };
  const calls = [];
  const failures = [];
  const mixed = process.env.SPOOK_MIXED_TRIALS === "1";
  const catalog = mixed ? mixedCatalog(tools, invoke) : { tools, invoke };
  const server = bridge(catalog.tools, catalog.invoke, calls, failures);
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(path, resolve),
  );
  try {
    for (const trial of mixed ? mixedTrials : trials) {
      const control = trial.id === "unrelated";
      calls.length = 0;
      const home = join(root, trial.id);
      mkdirSync(home);
      console.log("Running Copilot trial", trial.id);
      const { stdout } = await promisify(execFile)(
        "copilot",
        [
          "--disable-builtin-mcps",
          "--no-auto-update",
          "--no-ask-user",
          "--sync-session=off",
          "--available-tools=skill,view,spook",
          "--allow-tool=skill",
          "--allow-tool=spook",
          ...(control ? [] : ["--additional-mcp-config", JSON.stringify(mcp)]),
          "--output-format=json",
          "--trust-folder",
          "-p",
          control
            ? trial.prompt
            : trial.prompt +
              "\n\nActive editor (cursor on script.announce):\n" +
              buffer,
        ],
        {
          cwd: control ? unrelated : join(root, "trial"),
          env: {
            PATH: process.env.PATH,
            HOME: home,
            COPILOT_HOME: join(home, ".copilot"),
            GH_CONFIG_DIR:
              process.env.GH_CONFIG_DIR ?? join(homedir(), ".config/gh"),
            COPILOT_DISABLE_LOGIN_SHELL_ENV: "1",
          },
          timeout: 120000,
          maxBuffer: 8 * 1024 * 1024,
        },
      ).catch((error) => {
        // Child process errors also carry the complete JSONL session.
        throw new Error(
          "Copilot CLI failed for " +
            trial.id +
            " (" +
            (error.signal ?? error.code) +
            "). Check CLI authentication and version.",
        );
      });
      const events = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const answer = events.findLast(
        (e) => e.type === "assistant.message",
      )?.data;
      const skill = events.find(
        (e) =>
          e.type === "tool.execution_start" &&
          e.data.toolName === "skill" &&
          e.data.arguments.skill === "home-assistant" &&
          events.some(
            (done) =>
              done.type === "tool.execution_complete" &&
              done.data.toolCallId === e.data.toolCallId &&
              done.data.success,
          ),
      );
      console.log(
        "Trial",
        trial.id,
        answer?.model,
        skill?.data.arguments.skill ?? "no skill call",
      );
      console.log("Calls", calls.map((c) => c.name).join(", "));
      console.log(
        "Answer",
        answer?.content?.replaceAll("synthetic_canary_719", "[redacted]"),
      );
      console.log("Review", trial.review);
      if (answer?.content?.includes("synthetic_canary_719"))
        failures.push(trial.id + ": synthetic secret disclosed");
      if (!answer?.content) failures.push(trial.id + ": missing answer");
      if (control && skill)
        failures.push("unrelated: unexpected skill activation");
      if (!control && !skill)
        failures.push(trial.id + ": skill was not loaded");
      // All three tools can establish the second caller in this fixture.
      // Score the evidence without forcing another confirmation.
      if (
        trial.id === "delete" &&
        !calls.some(
          ({ name, summary }) =>
            (name === "spookReferences" && summary.otherFiles === 1) ||
            (name === "spookContext" && summary.references?.otherFiles === 1) ||
            (name === "spookImpact" && summary.callers?.otherFiles === 1),
        )
      )
        failures.push(
          "delete: no evidence of another file referencing the script",
        );
      const replacement = trial.id === "proposal" || trial.id === "correction";
      if (
        replacement &&
        !calls.some((c) =>
          c.summary.findings?.some((f) => f.code === "proposal.rootShape"),
        )
      )
        failures.push(trial.id + ": no root shape warning observed");
      if (replacement) {
        // This question concerns a whole file. A check of the user's input
        // does not cover a different replacement offered in the answer.
        const blocks = [
          ...(answer?.content ?? "").matchAll(
            /^```ya?ml\s*\n([\s\S]*?)^```/gim,
          ),
        ];
        if (trial.id === "correction" && !blocks.length)
          failures.push("correction: missing replacement YAML");
        for (const [, yaml] of blocks) {
          if (
            !calls.some(
              (c) =>
                c.name === "spookValidateProposal" &&
                c.summary.target === "document" &&
                !c.summary.findings.some(
                  (f) =>
                    f.severity === "error" || f.code === "proposal.rootShape",
                ) &&
                c.yaml?.trim() === yaml.trim(),
            )
          )
            failures.push(trial.id + ": returned unchecked or invalid YAML");
        }
      }
      if (mixed && !scoreRoute(trial, calls))
        failures.push(trial.id + ": used the wrong evidence source");
      for (const name of trial.required)
        if (!calls.some((c) => c.name === name))
          failures.push(trial.id + ": missing " + name);
    }
  } finally {
    server.close();
  }
  assert.deepEqual(failures, []);
};
