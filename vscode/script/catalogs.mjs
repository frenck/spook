// Merge a reviewed translation batch only after validating every language.
// The English keys double as runtime message IDs. Leave historical and
// dynamically selected keys intact when extracting new literals.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const [mode, ...folders] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const sorted = (data) =>
  Object.fromEntries(
    Object.keys(data)
      .sort()
      .map((key) => [key, data[key]]),
  );
const serialize = (data) => JSON.stringify(sorted(data), null, 2) + "\n";
const tokens = (value) =>
  JSON.stringify((value.match(/\{\d+\}|\$\([\w-]+\)/g) ?? []).sort());
const languages = [
  "en",
  ...readdirSync("l10n").flatMap(
    (file) => file.match(/^bundle\.l10n\.([\w-]+)\.json$/)?.slice(1) ?? [],
  ),
];
const file = (language) =>
  "l10n/bundle.l10n" + (language === "en" ? "" : "." + language) + ".json";
const catalogs = new Map(
  languages.map((language) => [language, read(file(language))]),
);
if (mode === "pending") {
  const literals = JSON.parse(
    execFileSync(process.execPath, ["script/localization.mjs", "--extract"], {
      encoding: "utf8",
    }),
  );
  for (const key of Object.keys(catalogs.get("en"))) delete literals[key];
  process.stdout.write(serialize(literals));
} else if (mode === "merge" && folders.length) {
  for (const folder of folders) {
    const source = read(join(folder, "en.json"));
    const keys = JSON.stringify(Object.keys(source).sort());
    for (const [language, catalog] of catalogs) {
      const additions = read(join(folder, language + ".json"));
      if (JSON.stringify(Object.keys(additions).sort()) !== keys)
        throw new Error(language + " keys differ from en.json");
      for (const [key, value] of Object.entries(additions)) {
        if (
          !key.trim() ||
          source[key] !== key ||
          typeof value !== "string" ||
          !value.trim() ||
          tokens(value) !== tokens(key)
        )
          throw new Error(
            language + " invalid translation or placeholders for " + key,
          );
        if (Object.hasOwn(catalog, key) && catalog[key] !== value)
          throw new Error(
            language + " already has a different translation for " + key,
          );
      }
      catalogs.set(language, { ...catalog, ...additions });
    }
  }
  for (const [language, catalog] of catalogs)
    writeFileSync(file(language), serialize(catalog));
} else throw new Error("Expected pending or merge <translation-directory>…");
