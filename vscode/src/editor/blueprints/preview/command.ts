import { commands, type ExtensionContext, window, workspace } from "vscode";

import { t } from "../../../i18n.ts";
import type { ResolveSource } from "../../completion/source.ts";
import { instance } from "../../configuration/blueprints/inputs.ts";
import { expandBlueprint } from "./expand.ts";
import { readDefinition } from "./source.ts";
import { registerBlueprintView } from "./view.ts";

export function registerBlueprintPreview(
  context: ExtensionContext,
  resolve: ResolveSource,
) {
  const view = registerBlueprintView(context);
  const warn = (message: string) => window.showWarningMessage(message);

  async function preview() {
    if (!workspace.isTrusted)
      return warn(t("Blueprint inspection needs a trusted workspace."));
    const editor = window.activeTextEditor;
    const hint = t(
      "Place the cursor in an automation or script that uses a blueprint.",
    );
    if (!editor) return warn(hint);
    const doc = editor.document;
    const version = doc.version;
    const offset = doc.offsetAt(editor.selection.active);
    const valid = () =>
      workspace.isTrusted && !doc.isClosed && version === doc.version;
    try {
      const source = await resolve(doc, offset);
      if (!valid()) return;
      if (
        !source ||
        !source.kind ||
        source.kind === "dashboard" ||
        source.kind === "scene"
      )
        return warn(hint);
      const current = () => valid() && source.current();
      if (!current()) return;
      const use = instance(source.text);
      if (!use) return warn(hint);
      const definition = await readDefinition(source, use.path);
      if (!current()) return;
      if (definition === undefined)
        return warn(
          doc.uri.scheme === "spook"
            ? t(
                "This home hasn’t shared a readable copy of the blueprint. Open the instance in a linked configuration folder or ask the owner to share the blueprint YAML.",
              )
            : t(
                "Could not read the blueprint in this configuration folder. Check the path under use_blueprint.",
              ),
        );
      const result = expandBlueprint(
        source.kind,
        definition,
        source.text,
        doc.uri.scheme !== "spook",
      );
      if ("problem" in result) return warn(result.problem);
      await view.show(result.text, current);
    } catch {
      if (valid())
        return warn(
          t(
            "Could not open the blueprint preview. Try opening the instance again.",
          ),
        );
    }
  }

  context.subscriptions.push(
    commands.registerCommand("spook.previewBlueprint", preview),
  );
  return view.clear;
}
