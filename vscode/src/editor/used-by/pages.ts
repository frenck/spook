import {
  workspace,
  type TextDocument,
  type Uri,
  type WorkspaceFolder,
} from "vscode";
import { flowContext } from "../configuration/package-scope.ts";
import {
  configurationYaml,
  documentSections,
  sections,
} from "../configuration/sections.ts";
import {
  projectUri,
  type configurationProjects,
} from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import { configurationIndex } from "../navigation/configuration-symbols.ts";
import { readsToTheEnd } from "../templates/imports.ts";
import { macroPath, type macroFiles } from "../templates/macros/files.ts";
import { isJinjaFile } from "../templates/source.ts";
import type { Folder } from "./files.ts";
import {
  blueprintSubject,
  macroSubjects,
  scriptSubject,
  scriptSubjects,
  type Subject,
} from "./subjects.ts";

// What one document has that others can use.
export type Page = {
  subjects: Subject[];
  // The same from before the change. Nothing when nobody knows that.
  before?: Subject[];
  // Whether it is about the home, so what that home knows counts too.
  home: boolean;
  // Home Assistant keeps it itself, instead of a file here.
  managed?: true;
  // Undefined when one of them cannot be read now.
  folders?: Folder[];
  // Where the macros of this file are.
  path?: string;
  current(): boolean;
};

export type PageSources = {
  lookup(uri: Uri): Draft | undefined;
  projects: ReturnType<typeof configurationProjects>;
  macros: ReturnType<typeof macroFiles>;
  // The text from before the changes on the screen.
  saved(doc: TextDocument): Promise<string | undefined>;
  // The home every answer is from, also when it is away.
  home(): string | undefined;
  belongs(folder: WorkspaceFolder): boolean;
  // Whether somebody lets checks of files ask the home.
  asksHome(): boolean;
};

type Read = (text: string) => Subject[];

const shared = "spook-shared";

export function mayHaveUsers({ uri }: TextDocument) {
  return (
    uri.scheme === "spook" ||
    /\.ya?ml$/i.test(uri.path) ||
    isJinjaFile(uri.path)
  );
}

export function pages(sources: PageSources) {
  const { lookup, projects, macros, saved, home, belongs, asksHome } = sources;

  async function folderFor(
    folder: WorkspaceFolder,
    withMacros: boolean,
  ): Promise<Folder | undefined> {
    // Somebody typing in another file ends the reading of the folder.
    let project;
    for (let turn = 0; turn < 3 && !project; turn++)
      project = await projects.forFolder(folder);
    const data = project?.data;
    if (!data && !withMacros) return;
    return {
      data,
      uri: (path) => projectUri(folder, path).toString(),
      ...(withMacros && { macros: await macros.get(folder) }),
    };
  }

  function draftPage(doc: TextDocument): Page | undefined {
    const draft = lookup(doc.uri);
    if (draft?.kind !== "script" || draft.isNew || draft.accessIssue) return;
    const at = home();
    const read: Read = (text) => [scriptSubject(draft.key, text)];
    return {
      subjects: read(doc.getText()),
      ...(draft.original !== undefined && { before: read(draft.original) }),
      home: draft.home === at,
      managed: true,
      current: () =>
        home() === at && lookup(doc.uri) === draft && !draft.accessIssue,
    };
  }

  async function draftFolders() {
    const folders = (workspace.workspaceFolders ?? []).filter(belongs);
    const found = await Promise.all(
      folders.map((folder) => folderFor(folder, false)),
    );
    if (!found.includes(undefined)) return found.flatMap((item) => item ?? []);
  }

  // A file the home shares on its own. There is no folder around it here.
  function sharedPage(doc: TextDocument): Page | undefined {
    const path = doc.uri.path.slice(1);
    const text = doc.getText();
    const one = blueprintSubject(path, text);
    const macro = path.startsWith("custom_templates/");
    if (!one && !macro) return;
    return {
      subjects: one ? [one] : macroSubjects(text),
      home: true,
      folders: [],
      ...(macro && { path: path.slice("custom_templates/".length) }),
      current: () => true,
    };
  }

  // The text from before the change stays the same while somebody types.
  const earlier = new WeakMap<
    TextDocument,
    { text: string; subjects: Subject[] }
  >();
  function subjectsBefore(doc: TextDocument, text: string, read: Read) {
    const known = earlier.get(doc);
    if (known?.text === text) return known.subjects;
    const subjects = read(text);
    earlier.set(doc, { text, subjects });
    return subjects;
  }

  async function filePage(
    doc: TextDocument,
    folder: WorkspaceFolder,
    subjects: Subject[],
    read: Read,
    path?: string,
  ): Promise<Page | undefined> {
    if (!subjects.length) return;
    const at = home();
    const text = await saved(doc);
    const found = await folderFor(folder, path !== undefined);
    return {
      subjects,
      ...(text !== undefined && {
        before:
          text === doc.getText() ? subjects : subjectsBefore(doc, text, read),
      }),
      home: asksHome() && belongs(folder),
      ...(found && { folders: [found] }),
      ...(path !== undefined && { path }),
      current: () => home() === at,
    };
  }

  return {
    // "later" is a text nobody can read halfway a word. What was known about it
    // is still the best there is.
    async get(doc: TextDocument): Promise<Page | "later" | undefined> {
      if (doc.uri.scheme === "spook") {
        const page = draftPage(doc);
        // The folders belong to the home that is here now.
        return (
          page && { ...page, folders: page.home ? await draftFolders() : [] }
        );
      }
      if (doc.uri.scheme === shared) return sharedPage(doc);
      if (!workspace.isTrusted) return;

      const folder = workspace.getWorkspaceFolder(doc.uri);
      if (!folder) return;
      if (isJinjaFile(doc.uri.path)) {
        const path = macroPath(folder, doc.uri);
        if (path === undefined) return;
        const text = doc.getText();
        if (!readsToTheEnd(text)) return "later";
        return filePage(doc, folder, macroSubjects(text), macroSubjects, path);
      }

      const source = await projects.get(doc);
      if (!source)
        return (await projects.forFolder(folder)) ? undefined : "later";
      const { data, path } = source;
      const blueprint = blueprintSubject(path, doc.getText());
      if (!blueprint && configurationYaml(doc).errors.length) return "later";

      if (blueprint)
        return filePage(doc, folder, [blueprint], (text) => {
          const one = blueprintSubject(path, text);
          return one ? [one] : [];
        });

      const context = flowContext(source);
      const subjects = scriptSubjects(
        data.symbols.filter((symbol) => symbol.path === path),
        documentSections(doc, context),
      );
      const named = data.area(path) === "script:named";
      return filePage(doc, folder, subjects, (text) =>
        scriptSubjects(
          configurationIndex(text, context, path, named).symbols,
          sections(text, context),
        ),
      );
    },
  };
}
