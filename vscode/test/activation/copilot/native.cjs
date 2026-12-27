// Run in a separate extension so VS Code grants the proposed chatPromptFiles
// API to the test observer alone. The VSIX under test stays unchanged.
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { isDeepStrictEqual } = require("node:util");
const vscode = require("vscode");

async function snapshot(token) {
  const { chat } = vscode;
  const [instructions, skills, agents] = await Promise.all([
    chat.getInstructions(token),
    chat.getSkills(token),
    chat.getCustomAgents(token),
  ]);
  const spook = (item) => item.extensionId === "frenck.spook";
  return {
    instructions: instructions
      .filter(spook)
      .map((item) => item.uri.path.split("/").pop())
      .sort(),
    skills: skills
      .filter(spook)
      .map((item) => [item.name, item.disableModelInvocation])
      .sort(),
    agents: agents
      .filter(spook)
      .map((item) => [
        item.name,
        item.enabled,
        item.userInvocable,
        item.disableModelInvocation,
      ]),
  };
}

exports.activate = () => ({
  async check(open) {
    const source = new vscode.CancellationTokenSource();
    try {
      for (const [file, topic] of [
        ["automations/window.yaml", "automation"],
        ["scripts.yaml", "script"],
        ["secrets.yaml"],
        ["automations/window.yaml", "automation"],
        ["notes.txt"],
      ]) {
        await open(file);
        const expected = {
          instructions: topic
            ? [
                "home-assistant.instructions.md",
                topic + ".instructions.md",
              ].sort()
            : [],
          skills: topic
            ? [
                "home-assistant",
                "spook-dashboard",
                "spook-design",
                "spook-diagnose",
                "spook-migrate",
                "spook-review",
              ].map((name) => [name, false])
            : [],
          agents: topic ? [["Home Assistant by Spook", true, true, false]] : [],
        };
        // Context keys and the prompt registry refresh asynchronously.
        for (let attempt = 0; ; attempt++) {
          const actual = await snapshot(source.token);
          if (attempt === 50 || isDeepStrictEqual(actual, expected)) {
            assert.deepEqual(actual, expected, file);
            break;
          }
          await delay(100);
        }
        console.log(
          "Native chat discovery",
          file,
          topic ?? "no Spook contributions",
        );
      }
    } finally {
      source.dispose();
    }
  },
});
