import { type TextDocument, window } from "vscode";

import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import { matchesInspection } from "../templates/inspection-target.ts";
import type { Origin } from "./origin.ts";
import { onInput, placeAt } from "./place.ts";

const isSecret = (doc: TextDocument, text: string) =>
  /(?:^|\/)secrets\.ya?ml$/i.test(doc.uri.path) || /!secret\b/i.test(text);

function nameOf({ uri }: TextDocument) {
  const file = uri.path.split("/").at(-1) ?? "";
  // An item of a home has a file name only because VS Code needs one.
  return uri.scheme === "spook" ? file.replace(/\.ya?ml$/i, "") : file;
}

// The template under the cursor, the whole text it is in. Says why when there
// is none to try.
export async function templateToTry(
  resolve: ResolveSource,
  guard: unknown,
): Promise<Origin | undefined> {
  const editor = window.activeTextEditor;
  if (!editor || !matchesInspection(editor, guard)) return;
  const { document: doc, selection } = editor;
  const { version } = doc;
  const offset = doc.offsetAt(selection.start);
  const source = await resolve(doc, offset);
  if (doc.isClosed || doc.version !== version) return;

  const tell = (message: string) => void window.showInformationMessage(message);
  if (!source?.current())
    return tell(
      t("Open a template in an item from Home or a linked configuration file."),
    );
  const text = doc.getText();
  const place = placeAt(text, offset);
  if (!place)
    return tell(
      onInput(text, offset)
        ? t(
            "Whoever uses this blueprint fills in this input, so there is no template here to try.",
          )
        : t("Place the cursor inside a YAML text with a template."),
    );
  if (isSecret(doc, place.value))
    return tell(t("Choose a template without secrets."));

  // The template of an entity has no runs to take values from.
  const { kind, templateFlow, templateEntity } = source;
  const runs = !templateFlow && !templateEntity;
  return {
    uri: doc.uri,
    name: nameOf(doc),
    place,
    ...(runs && (kind === "automation" || kind === "script") && { kind }),
  };
}
