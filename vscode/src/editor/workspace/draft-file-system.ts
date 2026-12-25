import {
  Disposable,
  type Event,
  type EventEmitter,
  type FileChangeEvent,
  FileChangeType,
  FileSystemError,
  type FileSystemProvider,
  FileType,
  type Uri,
} from "vscode";

import { t } from "../../i18n.ts";
import { type EditorAPI, render } from "../drafts/draft.ts";
import { openDocument } from "../open-document.ts";
import type { DraftAddresses } from "./draft-addresses.ts";
import type { DraftDocuments } from "./draft-documents.ts";
import {
  type DraftRecovery,
  type Typing,
  unsavedDocument,
} from "./draft-recovery.ts";
import type { OpenDrafts } from "./open-drafts.ts";
import type { MountedFiles } from "./workspace-files.ts";

const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });

function readonlyOperation(): never {
  throw FileSystemError.NoPermissions(
    t("Use Home in the Home Assistant sidebar to manage these items."),
  );
}

type Deps = {
  api: EditorAPI;
  events: EventEmitter<FileChangeEvent[]>;
  mounted: MountedFiles;
  drafts: OpenDrafts;
  documents: DraftDocuments;
  recovery: DraftRecovery;
  addresses: DraftAddresses;
  typing: Typing;
  // Something about the draft at this address is different.
  changed: (uri: Uri) => void;
};

// The files of the scheme `spook`. A save in VS Code only writes the draft:
// publishing it to Home Assistant is another step.
export class DraftFileSystem implements FileSystemProvider {
  readonly onDidChangeFile: Event<FileChangeEvent[]>;
  readonly readDirectory: MountedFiles["readDirectory"];
  readonly createDirectory = readonlyOperation;
  readonly delete = readonlyOperation;
  readonly rename = readonlyOperation;
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
    this.onDidChangeFile = deps.events.event;
    this.readDirectory = deps.mounted.readDirectory;
  }

  watch() {
    return new Disposable(() => {});
  }

  async stat(uri: Uri) {
    const { mounted, drafts, addresses } = this.deps;
    if (mounted.directory(uri))
      return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 };

    const open = drafts.at(uri);
    if (!open) {
      const address = await addresses.find(uri);
      if (!address && mounted.path(uri)) await mounted.entry(uri);
      else if (address?.uri !== uri.toString())
        throw FileSystemError.FileNotFound(uri);
      // As with mounted entries, only a read needs the actual YAML.
      return { type: FileType.File, ctime: 0, mtime: 0, size: 0 };
    }
    const { draft, mtime } = open;
    const size = encode.encode(draft.fileText).length;
    return { type: FileType.File, ctime: 0, mtime, size };
  }

  async readFile(uri: Uri) {
    const { api, documents } = this.deps;
    await documents.load(uri);
    const open = this.file(uri);
    documents.unopened.readAgain(uri.toString());
    if (!open.broughtBack) return encode.encode(open.draft.fileText);

    const saved = await open.draft.remote(api);
    if (open.broughtBack) open.broughtBack.saved = saved;
    return encode.encode(render(saved.config));
  }

  async writeFile(uri: Uri, content: Uint8Array) {
    const { documents, drafts, recovery, typing } = this.deps;
    if (unsavedDocument(uri)) await documents.load(uri);
    const open = this.file(uri);
    const { draft, written, broughtBack } = open;
    const { text: textBefore, edited: editedBefore } = draft;
    documents.unopened.opened(uri.toString());

    delete open.broughtBack;
    const text = decode.decode(content);
    if (text !== draft.text) {
      const doc = openDocument(uri);
      draft.edited = doc ? typing.times.get(doc) : Date.now();
    }
    draft.text = text;
    draft.editorChanged(text, true);
    open.written = text;
    try {
      await recovery.persist(uri, draft);
    } catch (error) {
      // The text is still unsaved in the editor. A file that gives it back
      // anyway would pass for saved, and be gone after a restart.
      if (drafts.at(uri) === open && draft.text === text) {
        draft.text = textBefore;
        draft.edited = editedBefore;
        open.written = written;
        open.broughtBack = broughtBack;
        this.deps.changed(uri);
      }
      throw error;
    }
    if (drafts.at(uri) === open) this.changed(uri);
  }

  file(uri: Uri) {
    const open = this.deps.drafts.at(uri);
    if (!open) throw FileSystemError.FileNotFound(uri);
    return open;
  }

  // Makes VS Code read the file again.
  changed(uri: Uri) {
    const open = this.file(uri);
    open.mtime = Math.max(Date.now(), open.mtime + 1);
    this.deps.events.fire([{ type: FileChangeType.Changed, uri }]);
  }
}
