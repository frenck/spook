import { t } from "../../../i18n.ts";
import { commands, Range, window, workspace } from "vscode";
import { projectUri, type configurationProjects } from "../workspace.ts";

function stale() {
  void window.showWarningMessage(
    t("The configuration changed. Choose an including file again."),
  );
}

export function registerGoToIncludingFile(
  projects: Pick<ReturnType<typeof configurationProjects>, "get">,
) {
  return commands.registerCommand("spook.includingFile", async () => {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const version = doc.version;
    function unchanged() {
      if (
        window.activeTextEditor !== editor ||
        editor?.document !== doc ||
        doc.isClosed
      )
        return false;
      if (doc.version === version) return true;
      stale();
      return false;
    }

    // A delayed filesystem event from Save can abort the initial scan.
    const read = () => projects.get(doc);
    let source = await read();
    if (!unchanged()) return;
    if (!source?.current()) {
      source = await read();
      if (!unchanged()) return;
    }
    if (!source) {
      void window.showInformationMessage(
        t(
          "Open an included YAML file in a trusted workspace with configuration.yaml at its root.",
        ),
      );
      return;
    }
    if (!source.current()) return stale();
    const { folder, path, data } = source;
    const parents = data.parents(path);
    if (!parents.length) {
      void window.showInformationMessage(
        t("No including file found in this configuration."),
      );
      return;
    }
    const parent =
      parents.length === 1
        ? parents[0]
        : await window.showQuickPick(
            parents.map((item) => ({
              ...item,
              label: item.path,
              description:
                t(
                  "Line {0}",
                  data.linePos(item.path, item.link.start)?.line ?? "?",
                ) +
                " · " +
                item.link.tag +
                " " +
                item.link.path,
            })),
            { title: t("Go to Including File"), matchOnDescription: true },
          );
    if (!parent || !unchanged()) return;

    // A save may move the include. Reuse the choice only when the same
    // reference uniquely identifies it in both versions of this project.
    const matches = (item: (typeof parents)[number]) =>
      item.path === parent.path &&
      item.link.tag === parent.link.tag &&
      item.link.path === parent.link.path;
    let link = parent.link;
    async function revalidate() {
      const fresh = await read();
      if (!unchanged()) return false;
      if (
        fresh?.current() &&
        fresh.path === path &&
        fresh.folder.uri.toString() === folder.uri.toString() &&
        parents.filter(matches).length === 1
      ) {
        const choices = fresh.data.parents(path).filter(matches);
        if (choices.length === 1) {
          source = fresh;
          link = choices[0].link;
          return true;
        }
      }
      stale();
      return false;
    }

    if (!source.current() && !(await revalidate())) return;
    try {
      const uri = projectUri(folder, parent.path);
      const document = await workspace.openTextDocument(uri);
      if (!unchanged()) return;
      if (!source.current() && !(await revalidate())) return;
      if (
        document.isClosed ||
        document.uri.toString() !== uri.toString() ||
        !source.current()
      )
        return stale();
      await window.showTextDocument(document, {
        selection: new Range(
          document.positionAt(link.start),
          document.positionAt(link.end),
        ),
      });
    } catch {
      if (unchanged())
        void window.showWarningMessage(
          t("The including file is no longer available."),
        );
    }
  });
}
