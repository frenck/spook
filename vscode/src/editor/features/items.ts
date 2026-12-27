import { commands } from "vscode";

import { t } from "../../i18n.ts";
import { registerCreation } from "../drafts/create-editor.ts";
import { documentManagement } from "../drafts/manage-editor.ts";
import { underCursor } from "../run-now/in-file.ts";
import { registerRunNow } from "../run-now/register.ts";
import { registerFolderEdits } from "../workspace/categories/edit.ts";
import { registerCategoryChange } from "../workspace/change-category.ts";
import {
  pickDashboardIcon,
  registerIconChange,
} from "../workspace/icons/change-icon.ts";
import { registerLabelChange } from "../workspace/labels/change-labels.ts";
import {
  openInHomeAssistant,
  savedItems,
} from "../workspace/open-in-home-assistant.ts";
import type { registerDrafts } from "./drafts.ts";
import type { registerExplore } from "./explore.ts";
import type { registerRuns } from "./runs.ts";
import type { registerSaving } from "./saving.ts";
import type { registerSearching } from "./search.ts";
import type { Shared } from "./shared.ts";
import type { registerSidebar } from "./sidebar.ts";

type Groups = {
  drafts: ReturnType<typeof registerDrafts>;
  saving: ReturnType<typeof registerSaving>;
  runs: ReturnType<typeof registerRuns>;
  searching: ReturnType<typeof registerSearching>;
};
type Later = {
  sidebar: () => ReturnType<typeof registerSidebar>;
  explore: () => ReturnType<typeof registerExplore>;
};

// What can be done with an automation, a script, a scene or a dashboard as a
// whole: make one, rename it, move it, run it, throw it away.
export function registerItems(
  {
    context,
    api,
    home: { current, away, data },
    files,
    projects,
    linked,
    recent,
    select,
  }: Shared,
  {
    drafts: { command, writeCommand, onDraft, writing },
    saving: { competing, revisions, deleted, edits },
    runs: { recordings },
    searching: { search },
  }: Groups,
  { sidebar, explore }: Later,
) {
  const { lookup } = files;
  const refreshExplorer = () => sidebar().refreshExplorer();

  const duplicate = registerCreation(context, current, select, files.openNew, {
    lookup,
    members: (node) => explore().entities.sceneMembers(node),
  });
  const { rename, remove } = documentManagement(
    api,
    current,
    edits.save,
    search.show,
    (home, ref) => recent.setPinned(home, ref, false),
    (removal) => {
      revisions.deleted(removal);
      deleted.offer(removal);
    },
    competing.beforeWrite,
  );

  const move = registerCategoryChange(context, current, lookup);
  registerLabelChange(context, current, lookup);
  registerFolderEdits(context, current, data, () => {
    void commands.executeCommand("spook.refreshExplorer");
  });
  registerIconChange(
    context,
    current,
    lookup,
    data,
    // A dashboard keeps its icon with the dashboard itself.
    onDraft("changeIcon", (doc, draft) =>
      writing(draft.home, () =>
        pickDashboardIcon(doc, draft, current, data, () => {
          // What was typed in the meantime is kept with the new revision.
          void files.persist(doc.uri, draft).catch(() => undefined);
          refreshExplorer();
        }),
      ),
    ),
    refreshExplorer,
  );

  const saved = savedItems(api, files);
  context.subscriptions.push(
    openInHomeAssistant(saved),
    registerRunNow({
      ...saved,
      inFile: underCursor(projects, linked, current),
      current,
      homeData: data,
      away,
      nameOf: (id) => explore().entities.nameOf(id),
      open: recordings.open,
    }),
    command("duplicateDocument", duplicate),
    command("findUses", async (_doc, draft) => {
      const remote = current();
      if (!remote || remote.home !== draft.home)
        throw new Error(t("Connect to the home that owns this draft first."));
      await search.findUses(remote, draft.ref);
    }),
    writeCommand("renameDocument", async (doc, draft) => {
      await rename(doc, draft);
      refreshExplorer();
    }),
    writeCommand("deleteDocument", async (doc, draft) => {
      await remove(doc, draft);
      refreshExplorer();
    }),
  );

  return { move };
}
