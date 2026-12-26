import { t } from "../../i18n.ts";
import type { Project } from "../configuration/project.ts";
import type { User } from "./count.ts";
import {
  blueprintUsers,
  type Lookup,
  type Target,
  usersOf,
  type Uses,
  usesInFile,
  usesInMacros,
} from "./users.ts";

export type MacroFile = { path: string; text: string };

// One folder with configuration.yaml, and the macros next to it.
export type Folder = {
  // Not there when the folder has macros, but no configuration.
  data?: Project;
  uri(path: string): string;
  macros?: { files: MacroFile[]; gap?: string };
};

// What was found in a text, for as long as that text is the one on the screen.
const read = new WeakMap<object, Uses>();
const readMacros = new WeakMap<MacroFile, Uses>();

async function usesOf(
  data: Project,
  path: string,
  readSource: Project["readSource"],
) {
  const revision = data.revision(path);
  const known = revision && read.get(revision);
  if (known) return known;
  // A file that cannot be read makes the count incomplete, see below.
  const text = await readSource(path).catch(() => undefined);
  const uses =
    text === undefined ? undefined : usesInFile({ data, path }, text);
  if (revision && uses) read.set(revision, uses);
  return uses;
}

async function inProject(data: Project, uri: Folder["uri"], target: Lookup) {
  const paths =
    target.kind === "script"
      ? data.scriptFiles([target.script.action, target.script.entity])
      : data.macroFiles();
  const readSource = data.sourceReader(
    paths.filter((path) => !read.has(data.revision(path) ?? data)),
  );
  const users: User[] = [];
  let complete = true;
  for (const path of paths) {
    const uses = await usesOf(data, path, readSource);
    if (!uses) complete = false;
    else
      for (const user of usersOf(uses, target))
        users.push({ ...user, place: { uri: uri(path), path } });
  }
  return { users, complete };
}

function inMacros(file: MacroFile, target: Lookup) {
  let uses = readMacros.get(file);
  if (!uses) readMacros.set(file, (uses = usesInMacros(file.path, file.text)));
  return usersOf(uses, target);
}

export function unreadFiles() {
  return t("Spook could not read every YAML file of this configuration.");
}

// Whether the files here are all the files there are.
function whole(data: Project) {
  return (
    !data.limited &&
    ![...data.links.values()].some((links) =>
      links.some(({ problem }) => problem),
    )
  );
}

// Who uses it in the files of one folder.
export async function fileUsers(folder: Folder, target: Target) {
  const { data, uri, macros } = folder;
  const gaps: string[] = [];
  let users: User[] = [];
  let complete = !!data && whole(data);
  if (data && target.kind === "blueprint")
    users = blueprintUsers(data, target).map(({ path, ...user }) => ({
      ...user,
      place: { uri: uri(path), path },
    }));
  else if (data && target.kind !== "blueprint") {
    const result = await inProject(data, uri, target);
    users = result.users;
    complete &&= result.complete;
  }
  if (!complete) gaps.push(unreadFiles());

  if (target.kind === "macro" && macros) {
    for (const file of macros.files) {
      const path = "custom_templates/" + file.path;
      for (const user of inMacros(file, target))
        users.push({ ...user, place: { uri: uri(path), path } });
    }
    if (macros.gap) gaps.push(macros.gap);
  }
  return { users, gaps, complete };
}
