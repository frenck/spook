import { FileSystemError, Uri } from "vscode";

import { homeAddress, homeName } from "../../connection/home-name.ts";
import { type DocumentRef, identity } from "../drafts/draft.ts";
import type { LocalDraft, TabAddress } from "../drafts/restore.ts";
import type { DraftRecovery } from "./draft-recovery.ts";
import { documentFilename } from "./explorer-model.ts";
import type { OpenDrafts } from "./open-drafts.ts";
import type { MountedFiles } from "./workspace-files.ts";

// Keep several full reference searches available to Peek without retaining
// every detached URI for the lifetime of the extension host.
const referenceLimit = 2048;

// One segment of the path. The authority says which document it is, so an
// open one keeps the name its home had.
function breadcrumb(home: string) {
  const name = homeName(home).replace(/[/\\]+/g, "∕");
  return name === "." || name === ".." ? homeAddress(home) : name;
}

// For a document that has no place in a folder of this window.
export function detachedUri(id: string, home: string, ref: DocumentRef) {
  return Uri.from({
    scheme: "spook",
    authority: id,
    path: `/${breadcrumb(home)}/${ref.kind}s/${documentFilename(ref)}`,
  });
}

export const newUri = (id: string, home: string, ref: DocumentRef) =>
  detachedUri("new-" + id, home, ref);

// Where VS Code finds a document, whether it is open or not.
export class DraftAddresses {
  private readonly drafts: OpenDrafts;
  private readonly recovery: DraftRecovery;
  private readonly mounted: MountedFiles;
  // References can point at unopened tabs. Keep their addresses in memory
  // and read the actual draft only when VS Code requests a file.
  private readonly references: Map<string, TabAddress>;

  constructor(
    drafts: OpenDrafts,
    recovery: DraftRecovery,
    mounted: MountedFiles,
  ) {
    this.drafts = drafts;
    this.recovery = recovery;
    this.mounted = mounted;
    this.references = new Map();
  }

  // Which document is meant with this address, when a search or a tab said so.
  async find(uri: Uri) {
    return (
      this.references.get(uri.toString()) ??
      (await this.recovery.restorableTab(uri))
    );
  }

  forget(uri: Uri) {
    this.references.delete(uri.toString());
  }

  clear() {
    this.references.clear();
  }

  async source(home: string, ref: DocumentRef, key: string) {
    const id = await identity(home, ref.kind, key);
    return (
      this.drafts.addressOf(id) ??
      this.mounted.source(home, ref) ??
      detachedUri(id, home, ref)
    );
  }

  async reference(
    home: string,
    ref: DocumentRef,
    key: string,
    local?: LocalDraft,
  ) {
    // A recovered file may share a mounted filename with a replacement.
    // Keep references bound to the identity that supplied the matched text.
    const uri =
      local || key.startsWith("new:")
        ? await this.ofDraft(home, ref, key, local)
        : await this.source(home, ref, key);
    if (this.mounted.path(uri)) return uri;

    const address = uri.toString();
    this.references.delete(address);
    this.references.set(address, { uri: address, home, ref, key });
    const [oldest] = this.references.keys();
    if (this.references.size > referenceLimit) this.references.delete(oldest);
    return uri;
  }

  private async ofDraft(
    home: string,
    ref: DocumentRef,
    key: string,
    local: LocalDraft | undefined,
  ) {
    const id = await identity(home, ref.kind, key);
    if (local && (local.home !== home || local.id !== id || local.key !== key))
      throw FileSystemError.FileNotFound();

    const open = this.drafts.addressOf(id);
    if (open && this.drafts.at(open)?.draft.key === key) return open;
    const uri = key.startsWith("new:")
      ? newUri(id, home, ref)
      : detachedUri(id, home, ref);
    const registered = this.recovery.tab(uri);
    if (registered && registered.key !== key)
      throw FileSystemError.FileNotFound(uri);
    return uri;
  }
}
