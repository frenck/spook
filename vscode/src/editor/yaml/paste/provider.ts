import {
  DocumentDropOrPasteEditKind,
  DocumentPasteEdit,
  languages,
  Range,
  workspace,
  WorkspaceEdit,
} from "vscode";
import { t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import type { OwnChanges } from "../typing/own-changes.ts";
import { pastedYaml } from "./plan.ts";

// Pasting YAML puts it where it fits. VS Code still offers the plain text
// right after, and undo takes the whole paste back. Pasting there again then
// leaves the text as it is.
export function registerYamlPaste(resolve: ResolveSource, own: OwnChanges) {
  const kind = DocumentDropOrPasteEditKind.Empty.append("spook", "yaml");
  return languages.registerDocumentPasteEditProvider(
    yamlSelector,
    {
      async provideDocumentPasteEdits(doc, ranges, transfer, context, token) {
        if (
          ranges.length !== 1 ||
          (context.only && !context.only.contains(kind)) ||
          !workspace
            .getConfiguration("spook.typing", doc.uri)
            .get("fitPastedYaml", true)
        )
          return;
        const [range] = ranges;
        const { version } = doc;
        const clipboard = await transfer.get("text/plain")?.asString();
        // A single word or line has nothing to line up.
        if (!clipboard?.includes(":")) return;
        const source = await resolve(doc, doc.offsetAt(range.start));
        const stale = () =>
          token.isCancellationRequested || doc.version !== version;
        if (stale() || !source?.current()) return;

        const paste = pastedYaml(
          source,
          {
            start: doc.offsetAt(range.start) - source.start,
            end: doc.offsetAt(range.end) - source.start,
          },
          clipboard,
          doc.uri.scheme === "spook",
        );
        if (!paste) return;
        const whole = !paste.start && paste.end === source.text.length;
        if (doc.uri.scheme !== "spook") {
          // The rest of a file is not ours to replace.
          if (whole) return;
          try {
            checkSectionEdit(doc, source);
          } catch {
            return;
          }
        }

        const placed = {
          start: source.start + paste.start,
          end: source.start + paste.end,
          text: paste.text,
        };
        if (own.undone(doc, placed)) return;
        own.offerPaste(doc, placed);

        // VS Code reindents pasted text. Keep the columns that were chosen
        // here by using an edit of the document instead.
        const edit = new DocumentPasteEdit("", t("Paste as Spook YAML"), kind);
        edit.additionalEdit = new WorkspaceEdit();
        edit.additionalEdit.replace(
          doc.uri,
          new Range(doc.positionAt(placed.start), doc.positionAt(placed.end)),
          placed.text,
        );
        return [edit];
      },
    },
    { providedPasteEditKinds: [kind], pasteMimeTypes: ["text/plain"] },
  );
}
