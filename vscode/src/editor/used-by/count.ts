import { countText, t } from "../../i18n.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import { registeredScripts } from "../scripts/identities.ts";
import { fileId, savedFiles, type SearchFile } from "../search/home-search.ts";
import { type Ownership, ownershipRows } from "../workspace/ownership.ts";
import type { Answer, HomeReader } from "./home.ts";
import type { ScriptName } from "./script-uses.ts";
import { blueprintPlace, type Subject } from "./subjects.ts";
import {
  type Instance,
  instanceInDocument,
  type Target,
  type UserInText,
  usersOf,
  type Uses,
  usesInDocument,
} from "./users.ts";

export type User = UserInText & {
  // Home Assistant keeps it, a file holds it, or only its name is known.
  place:
    | { ref: DocumentRef; key: string }
    | { uri: string; path: string }
    | { entity: string; key?: string };
  // It has changes of its own on the screen, and those are what counts here.
  unsaved?: boolean;
};

type Sources = {
  users: User[];
  gaps: string[];
  reading: boolean;
  // Every question about who uses it has an answer, now or from before.
  answered: boolean;
  problem?: string;
};

type SavedFiles = Awaited<ReturnType<typeof savedFiles>>;
type Owners = ReadonlyMap<string, Ownership>;

export function owners(reader: HomeReader): Answer<Owners> {
  return reader.read("owners", async (remote) =>
    ownershipRows(await remote.client.request("spook/editor/ownership")),
  );
}

function search(reader: HomeReader, query: string): Answer<SavedFiles> {
  return reader.read("search:" + query, (remote) => savedFiles(remote, query));
}

// Every script a home calls, in one question. A file with fifty scripts must
// not ask fifty. A large home does not fit in that answer.
const everyScript = "script.";

export type CountRequest = {
  // This is one of many, so the answer for all of them can do.
  many: boolean;
  // The list with all of them is open, so only the full answer will do.
  exact: boolean;
};

function scriptSearch(
  reader: HomeReader,
  script: ScriptName,
  request: CountRequest,
) {
  const one = "search:" + script.action;
  if (request.many && !request.exact && !reader.known(one)) {
    const all = search(reader, everyScript);
    return [all];
  }
  const queries = new Set([script.action, script.entity]);
  return [...queries].map((query) => search(reader, query));
}

export function scriptName(key: string, rows?: Owners): ScriptName {
  const action = "script." + key;
  return {
    action,
    entity: (rows && registeredScripts(rows).entity(action)) ?? action,
  };
}

// A search result does not change, so what was found in it stays true.
const uses = new WeakMap<SearchFile, { found?: Uses }>();
const instances = new WeakMap<SearchFile, { found?: Instance }>();

function readOnce<T>(
  cache: WeakMap<SearchFile, { found?: T }>,
  file: SearchFile,
  read: (file: SearchFile) => T | undefined,
) {
  let known = cache.get(file);
  if (!known) cache.set(file, (known = { found: read(file) }));
  return known.found;
}

export function usersIn(file: SearchFile, target: Target): UserInText[] {
  if (target.kind !== "blueprint") {
    const found = readOnce(uses, file, usesInDocument);
    return found ? usersOf(found, target) : [];
  }
  const found = readOnce(instances, file, instanceInDocument);
  return found?.domain === target.domain && found.path === target.path
    ? [found.user]
    : [];
}

// Who uses it in what Home Assistant keeps itself, with what is on the screen
// instead of what is saved.
export function homeUsers(
  reader: HomeReader,
  target: Target,
  request: CountRequest,
  open: (SearchFile & { unsaved: boolean })[],
): Sources & { rows?: Owners } {
  const known = owners(reader);
  const questions =
    target.kind === "script"
      ? scriptSearch(reader, target.script, request)
      : [search(reader, target.path)];

  const files = new Map<string, SearchFile & { unsaved?: boolean }>();

  for (const { value } of questions)
    for (const file of value?.files ?? []) files.set(fileId(file), file);
  // Halfway a word it cannot be read. What is saved still says something then.
  for (const file of open)
    if (readOnce(uses, file, usesInDocument)) files.set(fileId(file), file);

  const users = [...files.values()].flatMap((file) =>
    usersIn(file, target).map((user): User => ({
      ...user,
      place: { ref: file.ref, key: file.key },
      ...(file.unsaved && { unsaved: true }),
    })),
  );

  const gaps: string[] = [];
  if (questions.some(({ value }) => value?.truncated))
    gaps.push(t("Home Assistant has more YAML than it could send at once."));
  const all = [known, ...questions];
  return {
    users,
    gaps,
    rows: known.value,
    // An answer from before is still an answer while the next one is on its way.
    answered: questions.every(({ value }) => value !== undefined),
    reading: all.some(({ value, reading }) => reading && value === undefined),
    problem: all.find(({ problem }) => problem)?.problem,
  };
}

function nameOf(entity: string) {
  return entity.slice(entity.indexOf(".") + 1);
}

function slug(name: string) {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

// The home knows the blueprint of everything it loaded, also from YAML files
// that are not linked here. Those have no text to read, only a name.
export function unreadBlueprintUsers(
  rows: Owners,
  subject: Subject,
  saved: User[],
  inFiles: User[],
): User[] {
  const { domain, path } = blueprintPlace(subject.id);
  const seen = new Set(
    saved.flatMap(({ place }) => ("ref" in place ? [place.ref.id] : [])),
  );
  const rest = inFiles.filter(({ kind }) => kind === domain);
  const missing: User[] = [];
  for (const [entity, { blueprint, scriptKey }] of rows) {
    if (
      blueprint !== path ||
      !entity.startsWith(domain + ".") ||
      seen.has(entity)
    )
      continue;
    // A file has the name of an automation, and the home its entity.
    const match = rest.findIndex(({ key, name }) =>
      scriptKey ? key === scriptKey : slug(name) === nameOf(entity),
    );
    if (match >= 0) {
      rest.splice(match, 1);
      continue;
    }
    missing.push({
      kind: domain,
      key: scriptKey ?? entity,
      name: entity,
      start: 0,
      place: { entity, ...(scriptKey && { key: scriptKey }) },
    });
  }
  // One that was renamed in the home is still the same one in the file.
  return missing.slice(rest.length);
}

// Automations and scripts Home Assistant loads from YAML files. Without those
// files here, Spook cannot tell what they call.
export function unlinkedFiles(rows: Owners) {
  const count = [...rows].filter(
    ([entity, { source }]) => source === "file" && !entity.startsWith("scene."),
  ).length;
  return count
    ? countText(
        count,
        "{0} automation or script in a YAML file that is not linked here.",
        "{0} automations and scripts in YAML files that are not linked here.",
      )
    : undefined;
}

const same = ({ kind, key }: User) => kind + ":" + key;

// The ones that are not in the other list. The same automation can be in a
// file and in the home, and that is still one.
export function without(users: User[], others: User[]) {
  const seen = new Set(others.map(same));
  return users.filter((user) => !seen.has(same(user)));
}
