import { t } from "../../i18n.ts";
import { fieldsOf, reservedActionFields } from "../completion/action-fields.ts";
import type { ValidationSection } from "../configuration/sections.ts";
import type { HomeData } from "../home/home-data.ts";
import { typo } from "../validation/input-schema.ts";
import { scriptCallSites } from "./input-sites.ts";

type ScriptIssue = {
  start: number;
  end: number;
  message: string;
  code: "script.missing_input" | "script.input_typo" | "script.removed_input";
  missing?: string[];
  replacement?: string;
};

// Script fields describe the author's expectations. Other variables may
// still be intentional, and the script runner does not enforce required.
export async function scriptInputProblems(
  sections: ValidationSection[],
  data: HomeData,
  cancelled: () => boolean,
): Promise<ScriptIssue[]> {
  if (cancelled()) return [];
  const calls = sections.flatMap((section) =>
    section.text.includes("script.") ? scriptCallSites(section) : [],
  );
  if (!calls.length) return [];
  // A call by entity is not checked when the home does not say its script.
  const [{ services, draftScripts, removedScriptFields }, scripts] =
    await Promise.all([
      data.actions(),
      calls.some((call) => call.entity)
        ? data.scripts().catch(() => undefined)
        : undefined,
    ]);
  if (cancelled()) return [];
  const catalog = new Map<string, ReturnType<typeof fieldsOf>>();
  return checkCalls(calls, (call) => {
    const action = call.entity ? scripts?.action(call.entity) : call.action;
    if (!action) return;
    const fields = catalog.get(action) ?? fieldsOf(services, action);
    catalog.set(action, fields);
    const unsaved = draftScripts?.has(action) === true;
    const removed = unsaved ? removedScriptFields?.get(action) : undefined;
    return { action, fields, unsaved, removed };
  });
}

// A local lookup can read and parse a whole file. Bound the work per document,
// including missing definitions, and still check every use of a known script.
const localReadLimit = 32;

export async function localScriptInputProblems(
  sections: ValidationSection[],
  readScript: (action: string) => Promise<Record<string, unknown> | undefined>,
  cancelled: () => boolean,
): Promise<ScriptIssue[]> {
  if (cancelled()) return [];
  const calls = sections
    .flatMap(scriptCallSites)
    .filter((call) => !call.entity);
  const catalog = new Map<string, ReturnType<typeof fieldsOf>>();
  for (const { action } of calls) {
    if (catalog.has(action)) continue;
    if (cancelled()) return [];
    if (catalog.size >= localReadLimit) break;
    // A script that cannot be read has no fields to hold a call against.
    const fields = await readScript(action).catch(() => undefined);
    if (cancelled()) return [];
    const key = action.slice("script.".length);
    catalog.set(action, fieldsOf({ script: { [key]: { fields } } }, action));
  }
  return checkCalls(calls, ({ action }) => {
    const fields = catalog.get(action);
    if (fields) return { action, fields, local: true };
  });
}

type Call = ReturnType<typeof scriptCallSites>[number];
type Declaration = {
  action: string;
  fields: ReturnType<typeof fieldsOf>;
  unsaved?: boolean;
  local?: boolean;
  removed?: ReadonlySet<string>;
};

function checkCalls(
  calls: Call[],
  resolve: (call: Call) => Declaration | undefined,
) {
  const result: ScriptIssue[] = [];
  for (const call of calls) {
    const declaration = resolve(call);
    if (!declaration) continue;
    const { action, fields, unsaved, removed, local } = declaration;
    if (!fields.size && !removed?.size) continue;
    const supplied = new Set(call.fields.map((field) => field.id));
    const missing = [...fields].flatMap(([key, field]) =>
      field.required === true &&
      !supplied.has(key) &&
      (call.entity || !reservedActionFields.has(key))
        ? [key]
        : [],
    );
    if (!missing.length && !removed?.size) continue;

    // Home Assistant runs the saved script, so the warning must say the
    // unsaved fields are not what the call will get.
    const prefix = local
      ? t("Local script · ")
      : unsaved
        ? t("Unsaved script · ")
        : "";
    const note = unsaved
      ? t(" Home Assistant still uses the saved script.")
      : "";
    const corrected = new Set<string>();
    const typos = new Set<string>();
    if (missing.length && call.fields.length <= 128 && missing.length <= 128)
      for (const field of call.fields) {
        if (
          fields.has(field.id) ||
          field.id.length < 3 ||
          reservedActionFields.has(field.id)
        )
          continue;
        const matches = missing.filter((id) => typo(field.id, id));
        if (matches.length !== 1) continue;
        const replacement = matches[0];
        if (
          !/^[a-z_][a-z0-9_]*$/i.test(replacement) ||
          /^(yes|no|true|false|on|off|null|__proto__)$/i.test(replacement)
        )
          continue;
        if (
          call.fields.some(
            (other) =>
              other !== field &&
              !fields.has(other.id) &&
              typo(other.id, replacement),
          )
        )
          continue;
        corrected.add(replacement);
        typos.add(field.id);
        result.push({
          start: field.start,
          end: field.end,
          code: "script.input_typo",
          message: t(
            "{0}“{1}” is not declared by {2}. Did you mean the required input “{3}”?{4}",
            prefix,
            field.id,
            action,
            replacement,
            note,
          ),
          replacement,
        });
      }
    if (removed?.size)
      for (const field of call.fields) {
        if (
          !removed.has(field.id) ||
          fields.has(field.id) ||
          typos.has(field.id) ||
          (!call.entity && reservedActionFields.has(field.id))
        )
          continue;
        result.push({
          start: field.start,
          end: field.end,
          code: "script.removed_input",
          message: t(
            "{0}{1} no longer declares “{2}” as an input.{3}",
            prefix,
            action,
            field.id,
            note,
          ),
        });
      }
    const remaining = missing.filter((id) => !corrected.has(id));
    if (remaining.length)
      result.push({
        start: call.start,
        end: call.end,
        code: "script.missing_input",
        message: t(
          remaining.length === 1
            ? "{0}{1} marks {2} as required. This call leaves it out.{3}"
            : "{0}{1} marks {2} as required. This call leaves them out.{3}",
          prefix,
          action,
          remaining.map((id) => "“" + id + "”").join(", "),
          note,
        ),
        missing: remaining,
      });
  }
  return result.sort((a, b) => a.start - b.start);
}
