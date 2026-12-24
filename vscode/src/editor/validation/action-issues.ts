import { t } from "../../i18n.ts";
import { insertion } from "./required-inputs.ts";
import { responseIssue, type ResponseIssue } from "./response-issues.ts";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { actionName, actionSteps } from "../completion/action-position.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import type { HomeData } from "../home/home-data.ts";
import type { ValidationSection as Section } from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import type { Missing } from "../targets/ignore/missing.ts";
import { typo } from "./input-schema.ts";

type ActionIssue =
  | ResponseIssue
  | {
      code: "action.unknown";
      gone: Missing;
      start: number;
      end: number;
      message: string;
      replacements: string[];
    };

// A script may live in the current checkout and have no registered action yet.
function checkable(id: string) {
  return !id.startsWith("script.") && id.length <= 255;
}

function suggestions(id: string, known: ReadonlySet<string>) {
  const result: string[] = [];
  if (known.size > 5000) return result;
  for (const candidate of known) {
    if (
      checkable(candidate) &&
      /^[a-z0-9_]+\.[a-z0-9_]+$/.test(candidate) &&
      typo(id, candidate)
    ) {
      result.push(candidate);
      if (result.length === 5) break;
    }
  }
  return result;
}

function actionRoot({ text, kind }: Section) {
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: placeholders,
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint") ||
    root.has("sequence") !== (kind === "script") ||
    (root.has("actions") && root.has("action"))
  )
    return;
  let shared = false;
  visit(doc, {
    Node(key, node) {
      if (
        isAlias(node) ||
        node.anchor ||
        (node.tag && (key === "key" || !isScalar(node))) ||
        (isMap(node) && node.has("<<"))
      ) {
        shared = true;
        return visit.BREAK;
      }
    },
  });
  return shared ? undefined : root;
}

export function actionIssues(
  sections: readonly Section[],
  known: ReadonlySet<string>,
  services?: unknown,
): ActionIssue[] {
  const issues: ActionIssue[] = [];
  if (!known.size) return issues;
  const choices = new Map<string, string[]>();
  function check(section: Section, id: string, node: unknown) {
    if (!checkable(id) || known.has(id)) return;
    if (!isScalar(node) || !node.range || node.tag) return;
    const [start, end] = node.range;
    const raw = section.text.slice(start, end);
    const quote = raw[0] === "'" || raw[0] === '"' ? raw[0] : "";
    if (raw !== quote + id + quote) return;
    let matches = choices.get(id);
    if (!matches) {
      matches = suggestions(id, known);
      choices.set(id, matches);
    }
    issues.push({
      code: "action.unknown",
      gone: { finds: "action", id },
      start: section.start + start,
      end: section.start + end,
      message: t("The connected home has no registered action “{0}”.", id),
      replacements: matches.map((match) => quote + match + quote),
    });
  }

  for (const section of sections) {
    const root = actionRoot(section);
    if (!root) continue;
    if (section.kind === "dashboard") {
      for (const { name, node } of dashboardCalls(root)) {
        check(section, name, node);
        if (issues.length === 100) return issues;
      }
      continue;
    }
    for (const step of actionSteps(root)) {
      const response = responseIssue(step, services, section.start);
      if (response) {
        issues.push(response);
        if (issues.length === 100) return issues;
      }
      const id = actionName(step);
      if (
        !id ||
        step.has("service_template") ||
        (step.has("action") && step.has("service"))
      )
        continue;
      const node = step.get("action", true) ?? step.get("service", true);
      check(section, id, node);
      if (issues.length === 100) return issues;
    }
  }
  return issues.sort((a, b) => a.start - b.start);
}

export async function checkActions(
  sections: readonly Section[],
  data: HomeData,
  cancelled: () => boolean,
) {
  if (
    cancelled() ||
    !sections.some(({ text }) => /(?:action|service)["']?[ \t]*:/.test(text))
  )
    return [];
  const catalog = await data.actions().catch(() => undefined);
  return catalog?.known && !cancelled()
    ? actionIssues(sections, catalog.known, catalog.services)
    : [];
}

// Recheck the exact call against current metadata before offering an edit.
// Do not rewrite flow YAML or discard comments on a removed assignment.
export function responseEdit(
  section: Section,
  offset: number,
  code: string,
  services: unknown,
) {
  if (section.kind === "dashboard") return;
  const root = actionRoot(section);
  if (!root) return;
  const { text } = section;
  for (const step of actionSteps(root)) {
    if (step.flow) continue;
    const issue = responseIssue(step, services, 0);
    if (
      !issue ||
      issue.code !== code ||
      offset < issue.start ||
      offset > issue.end
    )
      continue;
    if (code === "action.response_required") {
      const site = insertion(text, step);
      if (!site) return;
      const used = new Set(text.match(/[a-zA-Z_][a-zA-Z_0-9]*/g));
      let name = "result";
      for (let i = 2; used.has(name); i++) name = "result_" + i;
      const prefix =
        (text.includes("\r\n") ? "\r\n" : "\n") +
        " ".repeat(site.indent) +
        "response_variable: ";
      return {
        title: t("Store action response in a variable"),
        start: site.start,
        end: site.end,
        snippet: prefix + "${1:" + name + "}",
        text: prefix + name,
      };
    }
    const value = step.get("response_variable", true);
    if (
      !isScalar(value) ||
      value.tag ||
      !value.range ||
      typeof value.value !== "string" ||
      !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(value.value)
    )
      return;
    const start = text.lastIndexOf("\n", issue.start - 1) + 1;
    const end = value.range[1];
    if (
      !/^ *$/.test(text.slice(start, issue.start)) ||
      !/^ *: *$/.test(text.slice(issue.end, value.range[0])) ||
      /[\r\n]/.test(text.slice(value.range[0], end))
    )
      return;
    const rest = /^ *(?:\r?\n|$)/.exec(text.slice(end));
    if (!rest) return;
    return {
      title: t("Remove unsupported response_variable"),
      start,
      end: end + rest[0].length,
      text: "",
    };
  }
}
