import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parse } from "yaml";

import { messageLink } from "./message-link.ts";

const languages = ["de", "es", "fr", "it", "ja", "nl", "pt-br", "zh-cn"];
function catalog(base: string, suffix = ""): Record<string, string> {
  const url = new URL(`../${base}${suffix}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}
function placeholders(value: string) {
  return (value.match(/\{\d+\}|\$\([\w-]+\)/g) ?? []).sort();
}
for (const base of ["package.nls", "l10n/bundle.l10n"]) {
  const source = catalog(base);
  for (const language of languages) {
    test(`${base} covers all English messages in ${language}`, () => {
      const localized = catalog(base, "." + language);
      const categories = new Intl.PluralRules(language).resolvedOptions()
        .pluralCategories;
      const keys = Object.keys(localized).filter((key) => {
        const extra =
          base.startsWith("l10n/") && key.match(/^(.+)#(zero|two|few|many)$/);
        if (!extra) return true;
        const [, other, form] = extra;
        assert.ok(
          categories.some((category) => category === form),
          key,
        );
        assert.ok(Object.hasOwn(source, other) && localized[key].trim(), key);
        assert.deepEqual(
          placeholders(localized[key]),
          placeholders(other),
          key,
        );
        return false;
      });
      assert.deepEqual(keys.sort(), Object.keys(source).sort());
      for (const [key, value] of Object.entries(source)) {
        assert.ok(localized[key].trim(), key);
        assert.deepEqual(
          placeholders(localized[key]),
          placeholders(value),
          key,
        );
      }
    });
  }
}

for (const language of languages) {
  test(`Home Assistant terminology and YAML keys in ${language}`, () => {
    const folder =
      language === "pt-br"
        ? "pt-BR"
        : language === "zh-cn"
          ? "zh-Hans"
          : language;
    const url = new URL(
      `../../documentation/translations/corpus/${folder}/glossary.yml`,
      import.meta.url,
    );
    const { terms } = parse(readFileSync(url, "utf8"));
    const messages = catalog("l10n/bundle.l10n", "." + language);
    // Compare complete labels only. Terms inside sentences may be inflected.
    for (const base of ["package.nls", "l10n/bundle.l10n"]) {
      const localized = catalog(base, "." + language);
      for (const [key, english] of Object.entries(catalog(base))) {
        const term = terms[english.toLowerCase()];
        if (typeof term === "string")
          assert.equal(localized[key].toLowerCase(), term.toLowerCase(), key);
      }
    }
    assert.equal(messages.Assist, "Assist");
    for (const [source, translated] of Object.entries(messages)) {
      for (const token of source.match(
        /\b(?:[a-z]+_[a-z_]+|[a-z]+\.ya?ml)\b/g,
      ) ?? []) {
        assert.ok(translated.includes(token), `${source} lost ${token}`);
      }
      for (const [, key] of source.matchAll(/“([a-z_]+)”/g)) {
        assert.ok(translated.includes(key), `${source} lost ${key}`);
      }
    }
  });
}

test("server diagnostics only translate exact catalog matches", async () => {
  const { initializeTranslations, serverText } = await import("../src/i18n.ts");
  const source = "service is the old name of action in a step.";
  const bundle = catalog("l10n/bundle.l10n", ".nl");
  initializeTranslations("nl", { bundle } as Parameters<
    typeof initializeTranslations
  >[1]);
  assert.ok(bundle[source]);
  assert.equal(serverText(source), bundle[source]);
  assert.equal(serverText("Unknown {0}"), "Unknown {0}");
  assert.equal(serverText("constructor"), "constructor");
});

test("a name from a home never becomes a link in a message", async () => {
  const { initializeTranslations, t, withoutLinks } =
    await import("../src/i18n.ts");
  const { messageOf } = await import("../src/protocol/values.ts");
  for (const target of [
    "command:run?%5B%5D",
    'COMMAND:run "Title"',
    "https://a.b",
    "file:///a",
  ]) {
    const name = `Lamp [Details](${target})`;
    assert.match(name, messageLink);

    for (const translator of [
      undefined,
      { t: (_: string, ...args: string[]) => `${args[0]} staat uit.` },
    ]) {
      initializeTranslations(
        "nl",
        translator as Parameters<typeof initializeTranslations>[1],
      );
      const shown = t("{0} is off.", name);
      assert.doesNotMatch(shown, messageLink);
      assert.ok(shown.startsWith(`Lamp [Details] (${target})`));
    }
    assert.doesNotMatch(messageOf(new Error(name), ""), messageLink);
  }
  // Any other text stays as somebody wrote it.
  assert.equal(withoutLinks("items[0](1)"), "items[0](1)");
});

test("counts follow the active language, including after switching locales", async () => {
  const { initializeTranslations, countText } = await import("../src/i18n.ts");
  function count(language: string, n: number) {
    initializeTranslations(language, {
      t: (key: string, value: string) => key.replace("{0}", value),
    } as unknown as Parameters<typeof initializeTranslations>[1]);
    return countText(n, "{0} one", "{0} other");
  }
  assert.equal(count("fr", 0), "0 one");
  assert.equal(count("en", 0), "0 other");
  assert.equal(count("ja", 1), "1 other");
  assert.equal(count("zh-cn", 1), "1 other");
  assert.equal(count("de", 1234), "1.234 other");
  assert.equal(count("invalid_language", 1), "1 one");
});

test("additional plural forms use the localized bundle and fall back to other", async () => {
  const { initializeTranslations, countText } = await import("../src/i18n.ts");
  const bundle: Record<string, string> = {
    "{0} item": "{0} plik",
    "{0} items#few": "{0} pliki",
    "{0} items#many": "{0} plików",
    "{0} items": "{0} other",
  };
  initializeTranslations("pl", {
    bundle,
    t: (key: string, value: string) => bundle[key].replace("{0}", value),
  } as unknown as Parameters<typeof initializeTranslations>[1]);
  assert.equal(countText(1, "{0} item", "{0} items"), "1 plik");
  assert.equal(countText(2, "{0} item", "{0} items"), "2 pliki");
  assert.equal(countText(12, "{0} item", "{0} items"), "12 plików");
  delete bundle["{0} items#many"];
  assert.equal(countText(12, "{0} item", "{0} items"), "12 other");
});

test("every manifest translation is referenced and resolves", () => {
  const manifest = readFileSync(
    new URL("../package.json", import.meta.url),
    "utf8",
  );
  const references = new Set(
    [...manifest.matchAll(/"%([\w.-]+)%"/g)].map((match) => match[1]),
  );
  assert.deepEqual(references, new Set(Object.keys(catalog("package.nls"))));
});

test("the debugger command and setting have no experimental marker in any language", () => {
  for (const suffix of ["", ...languages.map((language) => "." + language)]) {
    const labels = catalog("package.nls", suffix);
    for (const key of [
      "command.spook.attachDebugger",
      "setting.spook.debug.enabled",
    ])
      assert.doesNotMatch(
        labels[key],
        /experiment|expériment|sperimental|試験的|实验性/iu,
        key + suffix,
      );
  }
});
