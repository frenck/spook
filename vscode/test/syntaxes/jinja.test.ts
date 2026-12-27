import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";

import manifest from "../../package.json" with { type: "json" };
import standalone from "../../syntaxes/custom-template.tmLanguage.json" with { type: "json" };
import mode from "../../syntaxes/home-assistant.tmLanguage.json" with { type: "json" };
import grammar from "../../syntaxes/jinja.tmLanguage.json" with { type: "json" };

test("recognize Jinja delimiters, whitespace control and unfinished YAML values", () => {
  for (const [index, [open, close]] of [
    ["{#", "#}"],
    ["{{", "}}"],
    ["{%", "%}"],
  ].entries()) {
    const rule = grammar.patterns[index];
    const begin = new RegExp(rule.begin);
    const end = new RegExp(rule.end);
    for (const trim of ["", "-", "+"]) {
      assert.equal(begin.exec(open + trim)?.[0], open + trim);
      assert.equal(end.exec(trim + close)?.[0], trim + close);
    }
    assert.equal(end.exec('unfinished" # YAML')?.index, 10);
    assert.equal(end.exec("unfinished'")?.index, 10);
    assert.equal(end.exec("continued("), null);
  }
});

test("recognize YAML escapes and Jinja tokens in expression order", () => {
  const rules = grammar.repository.expression.patterns;
  for (const [token, scope] of [
    ["''sensor.room''", "string.quoted.single.jinja"],
    [String.raw`\"sensor.room\"`, "string.quoted.double.jinja"],
    ["'{{ text }}'", "string.quoted.single.jinja"],
    ["if", "keyword.control.jinja"],
    ["is_state(", "support.function.jinja"],
    ["trigger", "variable.other.jinja"],
    ["false", "constant.language.jinja"],
    ["1.5", "constant.numeric.jinja"],
    ["and", "keyword.operator.jinja"],
  ]) {
    const rule = rules.find(
      ({ match }) => new RegExp(match).exec(token)?.index === 0,
    );
    assert.equal(rule?.name, scope, token);
  }
});

// Set VSCODE_YAML_SYNTAXES to VS Code's extensions/yaml/syntaxes directory
// and put vscode-textmate and vscode-oniguruma on NODE_PATH for a host test.
const directory = process.env.VSCODE_YAML_SYNTAXES;
test(
  "inject only inside YAML scalar values and recover at scalar boundaries",
  {
    skip: !directory,
  },
  async () => {
    const require = createRequire(import.meta.url);
    const textmate = require("vscode-textmate");
    const onig = require("vscode-oniguruma");
    const grammars = [grammar, mode, standalone];
    for (const file of readdirSync(directory!)) {
      if (file.endsWith(".tmLanguage.json")) {
        grammars.push(JSON.parse(readFileSync(join(directory!, file), "utf8")));
      }
    }
    await onig.loadWASM(
      readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")),
    );
    const injection = manifest.contributes.grammars.find(
      (g) => g.scopeName === grammar.scopeName,
    );
    assert.deepEqual(injection?.injectTo, [mode.scopeName]);
    const registry = new textmate.Registry({
      onigLib: Promise.resolve(onig),
      loadGrammar: async (scope: string) =>
        grammars.find((g) => g.scopeName === scope),
      getInjections: (scope: string) =>
        injection?.injectTo?.includes(scope) ? [grammar.scopeName] : [],
    });
    const jinja = await registry.loadGrammar(standalone.scopeName);
    const macro = jinja.tokenizeLine(
      "{% macro title() %}{{ states('sensor.room') }}{% endmacro %}",
      textmate.INITIAL,
    );
    assert.ok(
      macro.tokens.some((t: { scopes: string[] }) =>
        t.scopes.includes("keyword.control.jinja"),
      ),
    );
    assert.ok(
      macro.tokens.some((t: { scopes: string[] }) =>
        t.scopes.includes("support.function.jinja"),
      ),
    );
    for (const id of ["source.yaml", mode.scopeName]) {
      const yaml = await registry.loadGrammar(id);
      let stack = textmate.INITIAL;
      function check(line: string, expected: Record<string, string>) {
        const result = yaml.tokenizeLine(line, stack);
        stack = result.ruleStack;
        for (const [part, scope] of Object.entries(expected)) {
          const index = line.indexOf(part);
          const token = result.tokens.find(
            (t: { startIndex: number; endIndex: number }) =>
              t.startIndex <= index && index < t.endIndex,
          );
          assert.equal(token?.scopes.at(-1), scope, line);
        }
      }
      if (id === "source.yaml") {
        check('message: "{{ states() }}"', {
          states: "string.quoted.double.yaml",
        });
        continue;
      }
      check("message: \"{{ states('sensor.room') | int }}\"", {
        states: "support.function.jinja",
        int: "support.function.filter.jinja",
      });
      check("single: '{{ states(''sensor.room'') }}'", {
        sensor: "string.quoted.single.jinja",
      });
      check('workflow: "${{ github.ref }}"', {
        github: "string.quoted.double.yaml",
      });
      check("folded: >-", {});
      check("  {%- if is_state(", { if: "keyword.control.jinja" });
      check('    "a", "b") -%}', { '"a"': "string.quoted.double.jinja" });
      check("  {# {{ ignore }} #}{{ value }}", {
        ignore: "comment.block.jinja",
        value: "variable.other.jinja",
      });
      check("literal: |", {});
      check('  {{ items | join(", ") }}', {
        join: "support.function.filter.jinja",
        '", "': "string.quoted.double.jinja",
      });
      check("  {{ incomplete(", { incomplete: "support.function.jinja" });
      check('"{{ key }}": "{{ trigger"', {
        key: "entity.name.tag.yaml",
        trigger: "variable.other.jinja",
      });
      check("next: true # {{ untouched }}", {
        next: "entity.name.tag.yaml",
        untouched: "comment.line.number-sign.yaml",
      });
    }
    registry.dispose();
  },
);
