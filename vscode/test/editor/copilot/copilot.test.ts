import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parse } from "yaml";

import manifest from "../../../package.json" with { type: "json" };

test("Copilot editing instructions require trust and an active Home Assistant document", () => {
  const { chatInstructions } = manifest.contributes;
  assert.equal(chatInstructions.length, 11);
  const [entry] = chatInstructions;
  assert.equal(
    entry.when,
    "isWorkspaceTrusted && (spook.configurationFile || resourceScheme == spook || resourceScheme == spook-config || resourceScheme == spook-saved || editorLangId == spook-jinja)",
  );
  const url = new URL("../../../" + entry.path, import.meta.url);
  const text = readFileSync(url, "utf8");
  const metadata = text.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n/);
  assert.ok(metadata);
  const { name, description, applyTo } = parse(metadata[1]);
  assert.ok(name && description);
  assert.ok(text.includes("`home-assistant`"));
  for (const tool of manifest.contributes.languageModelTools) {
    assert.ok(text.includes("`" + tool.toolReferenceName + "`"));
  }
  assert.deepEqual(applyTo.split(","), ["**/*.yaml", "**/*.yml", "**/*.jinja"]);
});

function frontmatter(path: string) {
  const page = readFileSync(
    new URL("../../../" + path, import.meta.url),
    "utf8",
  );
  const metadata = page.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n/);
  assert.ok(metadata, path);
  return parse(metadata[1]);
}

test("Spook specialist supports direct selection and delegation with restricted tools", () => {
  const { chatAgents, chatSkills, languageModelTools } = manifest.contributes;
  assert.equal(chatAgents.length, 1);
  // Copilot does not find an agent in the folder of a home on another computer.
  assert.equal(
    chatAgents[0].when.replace("virtualWorkspace != spook-config && ", ""),
    chatSkills[0].when,
  );
  const agent = frontmatter(chatAgents[0].path);
  assert.equal(agent.name, "Home Assistant by Spook");
  assert.equal(agent["user-invocable"], true);
  assert.equal(agent["disable-model-invocation"], false);
  assert.match(agent.description, /read-only Home Assistant/i);
  assert.match(agent.description, /independent review/);
  assert.match(
    chatAgents[0].when,
    /^isWorkspaceTrusted && virtualWorkspace != spook-config && \(/,
  );
  assert.deepEqual(agent.skills, ["home-assistant"]);
  assert.deepEqual(agent.tools, [
    "read",
    "search",
    // Delegated reviews may inspect proposals but never stage changes.
    ...languageModelTools
      .filter((tool) => tool.name !== "spook_stage_proposal")
      .map(
        (tool) =>
          `${manifest.publisher}.${manifest.name}/${tool.toolReferenceName}`,
      ),
  ]);
});

test("guided workflows support automatic selection and slash commands in trusted Home Assistant contexts", () => {
  const [base, ...workflows] = manifest.contributes.chatSkills;
  assert.match(base.when, /^isWorkspaceTrusted && \(/);
  assert.equal(base.path, "./dist/skills/home-assistant/SKILL.md");
  const main = frontmatter("../plugins/spook/skills/home-assistant/SKILL.md");
  assert.notEqual(main["disable-model-invocation"], true);
  assert.equal(workflows.length, 5);
  for (const entry of workflows) {
    assert.equal(entry.when, base.when);
    const meta = frontmatter(entry.path);
    assert.equal(entry.path, `./workflows/${meta.name}/SKILL.md`);
    assert.notEqual(meta["disable-model-invocation"], true);
    assert.match(meta.description, /Home Assistant/);
    assert.notEqual(meta["user-invocable"], false);
    assert.ok(meta.description && meta["argument-hint"]);
  }
});

test("specialized instructions are scoped, individually previewable and concise", () => {
  const [, ...pages] = manifest.contributes.chatInstructions;
  const topics = [
    "automation",
    "script",
    "scene",
    "template",
    "blueprint",
    "dashboard",
    "packages",
    "draft",
    "remote",
    "trace",
  ];
  assert.deepEqual(
    pages.map((page) => page.path),
    topics.map((topic) => "./instructions/" + topic + ".instructions.md"),
  );
  for (const [index, page] of pages.entries()) {
    const topic = topics[index];
    const meta = frontmatter(page.path);
    assert.ok(meta.name && meta.description);
    assert.equal(
      meta.applyTo,
      topic === "template"
        ? "**/*.yaml,**/*.yml,**/*.jinja"
        : "**/*.yaml,**/*.yml",
    );
    assert.match(page.when, /^isWorkspaceTrusted && \(/);
    assert.doesNotMatch(page.when, /spook.connected|hasLinkedFolder/);
    if (index < 7)
      assert.ok(
        page.when.includes(
          "spook.configurationFile && spook.fileTopics =~ /" + topic + "/",
        ),
      );
    if (["automation", "script", "scene", "dashboard"].includes(topic))
      assert.ok(
        page.when.includes(
          "resourceScheme == spook && spook.draftKind == " + topic,
        ),
      );
    if (topic === "template")
      assert.ok(page.when.includes("editorLangId == spook-jinja"));
    const scheme = (
      {
        draft: "spook",
        remote: "spook-config",
        trace: "spook-trace",
      } as Record<string, string>
    )[topic];
    if (scheme)
      assert.equal(
        page.when,
        "isWorkspaceTrusted && (resourceScheme == " + scheme + ")",
      );
    assert.ok(
      readFileSync(
        new URL("../../../" + page.path, import.meta.url),
        "utf8",
      ).split(/\s+/).length < 150,
    );
  }
});

test("primary guidance names the registered specialist and delegated reviews stay bounded", () => {
  const { chatAgents, chatInstructions } = manifest.contributes;
  const read = (path: string) =>
    readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
  const agent = frontmatter(chatAgents[0].path);
  for (const name of ["home-assistant", "trace"]) {
    const page = chatInstructions.find((entry) =>
      entry.path.endsWith("/" + name + ".instructions.md"),
    );
    assert.ok(page);
    const instructions = read(page.path);
    assert.ok(instructions.includes("`" + agent.name + "`"));
    assert.match(instructions, /redacted/);
    assert.match(instructions, /never delegate recursively/i);
  }
  const specialist = read(chatAgents[0].path);
  assert.match(
    specialist,
    /Never edit, publish, run commands, call live services or delegate work/,
  );
  assert.match(specialist, /target and revision match/);
});
