import { compareNames, countText, t } from "../../i18n.ts";
import type { HomeData } from "../home/home-data.ts";
import type { SearchFile } from "../search/home-search.ts";
import {
  type CountRequest,
  homeUsers,
  owners,
  scriptName,
  unlinkedFiles,
  unreadBlueprintUsers,
  type User,
  without,
} from "./count.ts";
import { fileUsers, unreadFiles } from "./files.ts";
import { type Contract, type Misfit, newMisfits } from "./fit.ts";
import type { HomeReader } from "./home.ts";
import type { Page } from "./pages.ts";
import { blueprintPlace, type Subject } from "./subjects.ts";
import { macroKey, type Target } from "./users.ts";
import type { Usage } from "./words.ts";

// Everything that uses one script, blueprint or macro, and how sure that is.
export type UserCount = Omit<Usage, "kind" | "users"> & {
  users: User[];
  problem?: string;
};

export type Finding = { misfit: Misfit; users: User[] };

type CountSources = {
  reader: HomeReader;
  data(): HomeData | undefined;
  open(): (SearchFile & { unsaved: boolean })[];
};

export function targetOf(
  { kind, id }: Subject,
  { path = "", home }: Pick<Page, "path" | "home">,
  reader: HomeReader,
): Target {
  switch (kind) {
    case "script":
      // Another home can have given the same script another entity.
      return {
        kind,
        script: scriptName(id, home ? owners(reader).value : undefined),
      };
    case "blueprint":
      return { kind, ...blueprintPlace(id) };
    case "macro":
      return { kind, path, name: id };
  }
}

function selfKey({ kind, id }: Subject, { path = "" }: Pick<Page, "path">) {
  if (kind === "script") return "script:" + id;
  if (kind === "macro") return "macro:" + macroKey(path, id);
}

// Template helpers made in Home Assistant can use a macro as well, but what is
// in them stays there.
function templateHelpers(reader: HomeReader, data?: HomeData) {
  const { value } = reader.read("helpers", async () => {
    const entries = (await data?.configEntries()) ?? [];
    return entries.filter(({ domain }) => domain === "template").length;
  });
  if (value === 0) return;
  return value === undefined
    ? t("Template helpers in Home Assistant were not read.")
    : countText(
        value,
        "{0} template helper in Home Assistant, which Spook cannot read.",
        "{0} template helpers in Home Assistant, which Spook cannot read.",
      );
}

async function inFolders(page: Page, target: Target) {
  const found = await Promise.all(
    (page.folders ?? []).map((folder) => fileUsers(folder, target)),
  );
  return {
    users: found.flatMap(({ users }) => users),
    gaps: found.flatMap(({ gaps }) => gaps),
    complete: !!found.length && found.every(({ complete }) => complete),
  };
}

// Undefined while the home has not answered yet.
export async function countUsers(
  page: Page,
  subject: Subject,
  request: CountRequest,
  sources: CountSources,
): Promise<UserCount | undefined> {
  const { reader, data, open } = sources;
  const target = targetOf(subject, page, reader);
  // Home Assistant cannot make a template entity from a blueprint itself, so
  // only YAML files have those.
  const onlyInFiles =
    target.kind === "blueprint" && target.domain === "template";
  const home =
    page.home && !onlyInFiles
      ? homeUsers(reader, target, request, open())
      : undefined;
  const files = await inFolders(page, target);
  if (home?.reading) return;

  const { gaps } = files;
  if (!page.folders) gaps.push(unreadFiles());
  const doubts: string[] = [];
  const saved = home?.answered ? home.users : [];
  if (home?.answered) {
    gaps.push(...home.gaps);
    const unlinked = home.rows && unlinkedFiles(home.rows);
    if (target.kind !== "blueprint" && !files.complete && unlinked)
      gaps.push(unlinked);
    if (!home.rows)
      gaps.push(t("Home Assistant did not say what it loads from YAML files."));
    const helpers = target.kind === "macro" && templateHelpers(reader, data());
    if (helpers) doubts.push(helpers);
  }

  // The same one can be in the home and in a file. Going to it stays on
  // the side of this page, unless the other side has unsaved changes.
  const unsaved = saved.filter((user) => user.unsaved);
  const inFiles = without(files.users, unsaved);
  const rest = saved.filter((user) => !user.unsaved);
  const known = page.managed
    ? [...unsaved, ...rest, ...without(inFiles, rest)]
    : [...unsaved, ...inFiles, ...without(rest, inFiles)];
  if (home?.answered && home.rows && target.kind === "blueprint")
    known.push(...unreadBlueprintUsers(home.rows, subject, saved, files.users));

  const self = selfKey(subject, page);
  const isSelf = ({ kind, key }: User) => kind + ":" + key === self;
  const answered = onlyInFiles || !!home?.answered;
  return {
    users: known
      .filter((user) => !isSelf(user))
      .sort((a, b) => compareNames(a.name, b.name)),
    self: known.some(isSelf),
    failed: !answered && !page.folders?.length,
    onlyFiles: !answered && !!page.folders?.length,
    gaps: [...new Set(gaps)],
    doubts,
    ...(home?.problem && { problem: home.problem }),
  };
}

function sameContract(before: Contract, now: Contract) {
  return JSON.stringify(before) === JSON.stringify(now);
}

export type Findings = { findings: Finding[]; unchecked: User[] };

const sameUser = (a: User, b: User) => a.kind === b.kind && a.key === b.key;

// What was found before, about the ones who still use it.
export function keptFindings(before: Findings, users: User[]): Findings {
  const now = (old: User[]) =>
    users.filter((user) => old.some((item) => sameUser(item, user)));
  return {
    findings: before.findings
      .map((finding) => ({ ...finding, users: now(finding.users) }))
      .filter((finding) => finding.users.length),
    unchecked: now(before.unchecked),
  };
}

// What the change on the screen breaks, and for whom.
export function findingsOf(
  before: Contract | undefined,
  now: Contract | undefined,
  users: User[],
): Findings {
  if (!before || !now || sameContract(before, now))
    return { findings: [], unchecked: [] };
  const findings = new Map<string, Finding>();
  const unchecked: User[] = [];
  for (const user of users) {
    if (!user.calls) {
      unchecked.push(user);
      continue;
    }
    for (const misfit of newMisfits(before, now, user.calls)) {
      const key = misfit.reason + ":" + misfit.name;
      const finding = findings.get(key) ?? { misfit, users: [] };
      findings.set(key, finding);
      finding.users.push(user);
    }
  }
  return { findings: [...findings.values()], unchecked };
}
