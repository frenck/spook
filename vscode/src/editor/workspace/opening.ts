import { commands, window, workspace } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { showGeneratedDashboard } from "../dashboards/dashboard-browser.ts";
import {
  type DocumentKind,
  type DocumentRef,
  type EditorAPI,
  entityReference,
} from "../drafts/draft.ts";
import type { RunSource } from "../runs/recording.ts";
import { takingItsTime } from "../taking-its-time.ts";
import type { Place } from "../why/story.ts";
import type { DraftFiles } from "./draft-files.ts";
import { documentOwnership } from "./ownership.ts";
import type { recentDocuments } from "./recent.ts";

type Options = {
  api: EditorAPI;
  files: Pick<DraftFiles, "attach" | "openRegistered">;
  current: () => Remote | undefined;
  linked: Pick<ReturnType<typeof registerLinkedEditor>, "source">;
  recent: Pick<ReturnType<typeof recentDocuments>, "record">;
};

type Selection = NonNullable<Awaited<ReturnType<EditorAPI["choose"]>>>;

type How = {
  // Only when it is still the item that was saved under this key.
  key?: string;
  // The person can choose something else while the home answers.
  valid?: () => boolean;
  // How to show it. Without showing it, it is only there to work on.
  reveal?: false | { preview: boolean };
};

const always = () => true;

// Opens items of the home that is connected. When the person signs out or goes
// to another home in the meantime, nothing opens.
export function documentOpening({
  api,
  files,
  current,
  linked,
  recent,
}: Options) {
  async function openReference(
    remote: Remote,
    ref: DocumentRef,
    { key, valid = always, reveal = { preview: false } }: How = {},
  ) {
    if (!remote || current() !== remote || !valid()) return;
    const item = await takingItsTime(api.open(remote.home, ref));
    if (current() !== remote || !valid()) return;
    if (key !== undefined && item.key !== key)
      throw new Error(t("The saved item changed."));
    const uri = await files.attach(remote.home, ref, item);
    if (current() !== remote || !valid()) return;
    const doc = await files.openRegistered(uri);
    if (current() !== remote || !valid()) return;
    if (reveal) await window.showTextDocument(doc, reveal);
    return doc;
  }

  // What was selected can also be in a YAML file, or have no YAML at all.
  async function openSelection(
    selection: Selection,
    valid = always,
    preview = false,
  ) {
    const { home, ref } = selection;
    const remote = current();
    if (remote?.home !== home) return;
    if (selection.generated && ref.kind === "dashboard")
      return showGeneratedDashboard(remote, ref.id, current);
    if (!selection.file) {
      await openReference(remote, ref, { valid, reveal: { preview } });
      return;
    }

    const location = await linked.source(remote, ref, selection.file.key);
    if (current() !== remote || !valid()) return;
    if (location) {
      await window.showTextDocument(location.uri, {
        selection: location.range,
        preview,
      });
      void recent.record(home, ref);
      return;
    }

    const link = t("Link Configuration…");
    const action = await window.showInformationMessage(
      t(
        "Home Assistant loads {0} from YAML. Spook couldn't identify a unique source in the configuration folders linked to {1}.",
        ref.id,
        homeName(remote),
      ),
      ...(workspace.isTrusted && workspace.workspaceFolders?.length
        ? [link]
        : []),
    );
    if (action && current() === remote && valid())
      await commands.executeCommand("spook.linkConfiguration");
  }

  async function choose(kind?: DocumentKind) {
    const selection = await api.choose(kind);
    if (selection) await openSelection(selection);
  }

  // The way the Home view opens it. Gives the draft, or nothing when it went to
  // YAML in a file.
  async function openWritten(remote: Remote, { id, key }: Place) {
    const ref = entityReference(id);
    const owner = (await documentOwnership(remote)).get(id);
    if (current() !== remote) return;
    if (owner?.source !== "file") return openReference(remote, ref);
    const file = { key: ref.kind === "script" ? owner.scriptKey : key };
    await openSelection({ home: remote.home, ref, file });
  }

  // The draft that a recorded run is about.
  async function reopenDraft({ home, domain, id, key, source }: RunSource) {
    const remote = current();
    if (!remote || remote.home !== home)
      throw new Error(
        t("Connect to the home that owns this {0} first.", t(domain)),
      );
    const ref = { kind: domain, id };
    const item = await api.open(home, ref);
    if (remote !== current() || item.key !== key)
      throw new Error(
        t(
          "The original {0} is no longer available on this connection.",
          t(domain),
        ),
      );
    const uri = await files.attach(home, ref, item);
    if (remote !== current() || uri.toString() !== source.toString())
      throw new Error(t("Could not identify the original draft."));
    const doc = await files.openRegistered(uri);
    if (remote !== current())
      throw new Error(t("The connection changed while opening the draft."));
    return doc;
  }

  return { openReference, openSelection, choose, openWritten, reopenDraft };
}
