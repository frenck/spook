import { Uri, window } from "vscode";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { possibleCredential } from "../configuration/credentials.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { flowContext } from "../configuration/package-scope.ts";
import {
  documentSections,
  sectionMapping,
  type ConfigurationDocument,
  type Section,
} from "../configuration/sections.ts";
import type { configurationProjects } from "../configuration/workspace.ts";
import { linkedSection } from "../live/linked-section.ts";
import type { Flow } from "../navigation/script-calls.ts";
import { definitionAt } from "../runs/debug/counterpart.ts";
import type { ExplorerFile } from "../workspace/explorer-model.ts";
import type { FileItem } from "./register.ts";

type Config = Record<string, unknown>;

// What the text under the cursor is, for Home Assistant to hold next to what it
// has loaded. Only a text that reads the same in both, to the letter: no tags,
// no anchors, no blueprint, and nothing that YAML 1.1 takes another way. And one
// with a password in it stays here: it is only sent to leave out one sentence.
function configAt(
  doc: ConfigurationDocument,
  sections: Section[],
  offset: number,
): Config | undefined {
  const found = linkedSection(doc, sections, offset);
  if (!found || found.skipLines || possibleCredential(found.text)) return;
  const section = sections.find(
    ({ start, text }) => start === found.start && text === found.text,
  );
  return section && (sectionMapping(section)?.toJSON() as Config);
}

// The automation or script somebody has the cursor in, in a YAML file. Its key
// is all there is to find it by in Home Assistant, so without one that is sure,
// it does not run.
export function itemInFile(about: {
  symbols: readonly Flow[];
  path: string;
  // Spook did not read all files, so there can be another with the same key.
  limited: boolean;
  doc: ConfigurationDocument;
  sections: Section[];
  offset: number;
  line: number;
}) {
  const { symbols, path, limited, doc, sections, offset, line } = about;
  const { found, problem } = definitionAt(symbols, path, offset, line);
  if (problem === "none") {
    // One with no name and no ID is not even in the list.
    const nameless = sections.some(
      ({ kind, start, end }) =>
        kind === "automation" && start <= offset && offset <= end,
    );
    return { refused: nameless ? needsId() : needsCursor() };
  }
  if (problem === "no_id")
    return { refused: found.kind === "automation" ? needsId() : needsKey() };
  if (problem === "several")
    return {
      refused: t(
        "{0} was not run: your YAML has more than one with this ID, so Spook cannot tell which one Home Assistant runs.",
        found.name,
      ),
    };
  if (limited)
    return {
      refused: t(
        "{0} was not run: Spook could not read all of your YAML files, so there can be another one with this ID.",
        found.name,
      ),
    };

  const { kind, name, id } = found;
  return {
    kind,
    name,
    key: kind === "script" ? id.slice("script.".length) : id,
    config: configAt(doc, sections, offset),
  };
}

function needsCursor() {
  return t(
    "Nothing was run: place the cursor inside one automation or script first.",
  );
}

function needsId() {
  return t(
    "Nothing was run: this automation needs an id that Spook can read. Without one, Spook cannot tell for sure which automation it is in Home Assistant. Add an id, and reload your automations there.",
  );
}

function needsKey() {
  return t(
    "Nothing was run: this file does not say the key of this script. Place the cursor on the script in the file that includes this one.",
  );
}

// Only files of the folders linked to this home. A draft of the home itself has
// a saved version to go by.
export function underCursor(
  projects: Pick<ReturnType<typeof configurationProjects>, "get">,
  linked: Pick<ReturnType<typeof registerLinkedEditor>, "linked">,
  current: () => Remote | undefined,
) {
  return async (
    remote: Remote,
    target: Uri | ExplorerFile | undefined,
  ): Promise<FileItem | { refused: string } | undefined> => {
    if (target && !(target instanceof Uri)) return;
    const editor = window.activeTextEditor;
    if (!editor || editor.document.uri.scheme === "spook") return;
    const doc = editor.document;
    if (target && target.toString() !== doc.uri.toString()) return;

    const { version } = doc;
    const cursor = editor.selection.active;
    const source = await projects.get(doc);
    if (!source || !linked.linked(source.folder)) return;
    if (!source.current() || current() !== remote)
      throw new Error(t("The configuration or its link changed. Try again."));

    const found = itemInFile({
      symbols: source.data.symbols,
      path: source.path,
      limited: source.data.limited,
      doc,
      sections: documentSections(doc, flowContext(source)),
      offset: doc.offsetAt(cursor),
      line: cursor.line,
    });
    if (found.refused !== undefined) return { refused: found.refused };
    const { kind, key, name, config } = found;
    return {
      home: remote.home,
      // Home Assistant says which entity it is. Until then, its key has to do.
      ref: { kind, id: `${kind}.${key}` },
      key,
      kind,
      name,
      config: () =>
        !doc.isClosed && doc.version === version ? config : undefined,
    };
  };
}
