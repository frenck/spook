import {
  type ExtensionContext,
  QuickPickItemKind,
  type Range,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { countText, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import type { FolderMatch } from "../configuration-folder/protocol.ts";
import type { Draft } from "../drafts/draft.ts";
import { configurationHome } from "../workspace/home-workspace.ts";
import {
  type FolderResults,
  folderRows,
  largeFolders,
  searchConfigurationFolder,
  searchesFolder,
} from "./folder-search.ts";
import { type HitRow, hitRows, matchRange } from "./hit-rows.ts";
import type { SearchFile, SearchMode, SearchResults } from "./home-search.ts";

type Row = HitRow & {
  match?: FolderMatch;
  // Search with or without the folders that hold what others wrote.
  switches?: boolean;
};

type TextSearchHost = {
  lookup: (uri: Uri) => Draft | undefined;
  // A file in the configuration folder of the connected home.
  fileOf: (path: string) => Uri | undefined;
  search: (
    remote: Remote,
    query: string,
    mode: SearchMode,
  ) => Promise<SearchResults | undefined>;
  reveal: (remote: Remote, file: SearchFile, selection: Range) => Promise<void>;
};

// Finds any text in what the home manages and in its configuration folder.
export function textSearch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  { lookup, fileOf, search, reveal }: TextSearchHost,
) {
  // What a text search leaves out stays the choice for this window.
  let leaveOut = false;

  async function searchHome() {
    const remote = current();
    if (!remote) return;
    const editor = window.activeTextEditor;
    const selected =
      editor &&
      (lookup(editor.document.uri)?.home ??
        configurationHome(context, editor.document.uri)?.home) ===
        remote.home &&
      editor.selection.isSingleLine
        ? editor.document.getText(editor.selection)
        : "";
    const query = (
      await window.showInputBox({
        title: t("Search Text in Home Files") + " · " + homeName(remote),
        prompt: searchesFolder(remote)
          ? t("Find text in what you can edit, and in the configuration folder")
          : can(remote, "editor.search_scenes")
            ? t("Find text in automations, scripts, scenes and dashboards")
            : t("Find text in automations, scripts and dashboards"),
        value: selected,
        validateInput: (value) =>
          value.trim() && value.length <= 200
            ? undefined
            : t("Enter up to 200 characters."),
      })
    )?.trim();
    if (!query || current() !== remote) return;
    await searchText(remote, query);
  }

  async function searchText(remote: Remote, query: string): Promise<void> {
    const [result, folder] = await Promise.all([
      search(remote, query, "text"),
      searchesFolder(remote)
        ? searchConfigurationFolder(
            context,
            remote,
            query,
            leaveOut ? largeFolders : [],
          )
        : undefined,
    ]);
    if (result && current() === remote)
      await showText(remote, query, result, folder);
  }

  // What a search did not cover, in words. An empty answer means nothing
  // without them.
  function gaps(
    remote: Remote,
    { failed, truncated, limited }: SearchResults,
    folder?: FolderResults,
  ) {
    return [
      failed &&
        t("Spook could not read all saved YAML on {0}.", homeName(remote)),
      !failed &&
        truncated &&
        !limited &&
        t("There can be more in the saved YAML."),
      folder?.failed &&
        t(
          "Spook could not search the configuration folder of {0}.",
          homeName(remote),
        ),
      folder?.cut && t("There can be more in the configuration folder."),
      folder?.unread &&
        countText(
          folder.unread,
          "{0} file is too large to search, or could not be read.",
          "{0} files are too large to search, or could not be read.",
        ),
      folder && leaveOut && t("Not searched: {0}.", largeFolders.join(", ")),
    ].filter((gap): gap is string => !!gap);
  }

  async function showText(
    remote: Remote,
    query: string,
    result: SearchResults,
    folder?: FolderResults,
  ) {
    const failed = !!result.failed || !!folder?.failed;
    const partial = failed || result.truncated || folder?.cut || folder?.unread;
    const missing = gaps(remote, result, folder);
    const count = result.hits.length + (folder?.matches.length ?? 0);
    const repeat = () => searchText(remote, query);
    const switched = async () => {
      leaveOut = !leaveOut;
      await repeat();
    };

    if (!count) {
      const message = [
        partial
          ? t("Nothing found in what Spook could read.")
          : folder
            ? t("No matches on {0}.", homeName(remote))
            : t("No matches in managed YAML on {0}.", homeName(remote)),
        ...missing,
      ].join(" ");
      const again = t("Try Again");
      const all = t("Search All Folders");
      const choice = failed
        ? await window.showWarningMessage(message, again)
        : await window.showInformationMessage(
            message,
            ...(folder && leaveOut ? [all] : []),
          );
      if (current() !== remote) return;
      if (choice === again) return repeat();
      if (choice === all) return switched();
      return;
    }

    const rows: Row[] = [
      ...hitRows(result.hits),
      ...folderRows(folder?.matches ?? []),
      { label: t("This Search"), kind: QuickPickItemKind.Separator },
    ];
    // Last in the list, so Enter goes to the first match and not to these. The
    // arrow up from the top gets here, also with a filter.
    if (failed)
      rows.push({
        label: "$(refresh) " + t("Try Again"),
        detail: missing.join(" "),
        alwaysShow: true,
        again: true,
      });
    if (folder)
      rows.push({
        label:
          "$(filter) " +
          (leaveOut
            ? t("Search {0} Too", largeFolders.join(", "))
            : t("Leave Out {0}", largeFolders.join(", "))),
        detail: failed ? undefined : missing.join(" "),
        alwaysShow: true,
        switches: true,
      });
    if (rows.at(-1)?.kind === QuickPickItemKind.Separator) rows.pop();

    const picked = await window.showQuickPick(rows, {
      title: [
        homeName(remote),
        query,
        result.limited
          ? t("First {0}. Narrow your search.", count)
          : countText(count, "{0} match", "{0} matches"),
        partial && !result.limited && t("Partial results"),
      ]
        .filter(Boolean)
        .join(" · "),
      placeHolder: t("Filter by line, name or path"),
      matchOnDescription: true,
    });
    if (!picked || current() !== remote) return;
    if (picked.again) return repeat();
    if (picked.switches) return switched();
    if (picked.hit)
      return reveal(remote, picked.hit.file, matchRange(picked.hit.match));
    if (picked.match) await openMatch(remote, query, picked.match);
  }

  async function openMatch(remote: Remote, query: string, match: FolderMatch) {
    const uri = fileOf(match.path);
    if (!uri) return;
    const doc = await workspace.openTextDocument(uri);
    if (current() !== remote) return;

    const selection = matchRange(match);
    const there = doc.getText(selection).toLowerCase() === query.toLowerCase();
    await window.showTextDocument(doc, {
      preview: false,
      selection: there ? selection : undefined,
    });
    if (!there)
      void window.showInformationMessage(
        t("This file has changed. Search again to find the line."),
      );
  }

  return searchHome;
}
