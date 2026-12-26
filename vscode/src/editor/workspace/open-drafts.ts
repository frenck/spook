import type { Uri } from "vscode";

import type { Draft, ManagedDocument } from "../drafts/draft.ts";

type OpenDraft = {
  uri: Uri;
  draft: Draft;
  mtime: number;
  // What VS Code last wrote. Any other text in the draft came from an action.
  written?: string;
  // For text that VS Code brought back after a window reload, until it saves
  // that. A read gives the saved version, which is here after the first one.
  broughtBack?: { saved?: ManagedDocument };
};

// Which draft is behind which address, and at which address a document is. A
// new item keeps the address it had before it was saved.
export class OpenDrafts {
  private readonly drafts: Map<string, OpenDraft>;
  // By the identity of the document.
  private readonly addresses: Map<string, Uri>;

  constructor() {
    this.drafts = new Map();
    this.addresses = new Map();
  }

  at(uri: Uri | string) {
    return this.drafts.get(uri.toString());
  }

  // Where the document is. Its draft can still be on its way.
  addressOf(id: string) {
    return this.addresses.get(id);
  }

  all() {
    return [...this.drafts.values()];
  }

  add(id: string, uri: Uri, draft: Draft, mtime = Date.now()) {
    const open: OpenDraft = { uri, draft, mtime };
    this.addresses.set(id, uri);
    this.drafts.set(uri.toString(), open);
    return open;
  }

  // The tab goes on with the draft of another document.
  replace(open: OpenDraft, from: string, to: string, draft: Draft) {
    open.draft = draft;
    delete open.written;
    delete open.broughtBack;
    this.addresses.delete(from);
    this.addresses.set(to, open.uri);
  }

  release(uri: Uri | string) {
    const key = uri.toString();
    this.drafts.delete(key);
    for (const [id, address] of this.addresses)
      if (address.toString() === key) this.addresses.delete(id);
  }
}
