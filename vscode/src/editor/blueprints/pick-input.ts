import { type QuickPickItem, window } from "vscode";
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

import { displayName } from "../../connection/home.ts";
import { t, withoutLinks } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import {
  fieldDetail,
  selectorKind,
  selectorOptions,
} from "../completion/action-fields.ts";
import type { HomeData } from "../home/home-data.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { primitiveText } from "../yaml/plain.ts";
import { needsStates, selectorCandidates } from "./candidates.ts";
import type { BlueprintInput } from "./catalog.ts";

type Choice = QuickPickItem & { value: unknown; targetKind?: TargetKind };
type Answer = { value: unknown };

// Gives nothing when there are no choices because the home gave no answer.
async function targets(
  data: HomeData,
  kind: TargetKind | undefined,
  settings: Record<string, unknown>,
) {
  const [registry, states] = await Promise.all([
    data.targets(),
    // The names are enough to choose from. States only add to them.
    needsStates(kind, settings) ? data.entities().catch(() => undefined) : [],
  ]);
  const candidates = selectorCandidates(registry, states ?? [], settings, kind);
  // Entities are in the list by their state, the rest by the registry.
  const isAnswered = states && (registry || kind === "entity");
  if (!candidates.length && !isAnswered) return;

  return candidates.map((item): Choice => ({
    targetKind: item.kind,
    label: displayName(item.name, item.id),
    description: item.kind === "entity" ? item.id : item.kind + " · " + item.id,
    detail:
      [item.detail, item.integrations?.join(", ")]
        .filter(Boolean)
        .join(" · ") || undefined,
    value: item.id,
  }));
}

// The generated document stores JSON-compatible values. Never resolve a
// custom tag or expand an alias supplied in the single-line YAML editor.
export function yaml(text: string): Answer | undefined {
  const doc = parseDocument(text, {
    resolveKnownTags: false,
    prettyErrors: false,
  });
  if (!doc.contents || doc.errors.length || doc.warnings.length) return;
  let unsafe = false;
  visit(doc, (_, node) => {
    if (
      isAlias(node) ||
      ((isScalar(node) || isMap(node) || isSeq(node)) &&
        (node.tag || node.anchor)) ||
      (isScalar(node) &&
        typeof node.value === "number" &&
        !Number.isFinite(node.value)) ||
      (isMap(node) &&
        node.items.some(
          ({ key }) =>
            !isScalar(key) ||
            typeof key.value !== "string" ||
            ["<<", "__proto__"].includes(key.value),
        ))
    ) {
      unsafe = true;
      return visit.BREAK;
    }
  });
  if (!unsafe) return { value: doc.toJS({ maxAliasCount: 0 }) };
}

function choiceOf({
  value: written,
  label,
  type,
}: ReturnType<typeof selectorOptions>[number]): Choice {
  let value: string | number | boolean = written;
  let name = written;
  if (type === "number") value = Number(written);
  if (type === "boolean") {
    value = written === "true";
    name = value ? t("Yes") : t("No");
  }
  return {
    value,
    label: displayName(label, name),
    description: label ? written : undefined,
  };
}

function entryTexts(type: "text" | "number" | "yaml") {
  switch (type) {
    case "text":
      return { placeHolder: t("Enter text"), problem: t("Enter a value.") };
    case "number":
      return {
        placeHolder: t("Enter a number"),
        problem: t("Enter a number within the allowed range."),
      };
    case "yaml":
      return {
        placeHolder: t("Enter a YAML value, list or mapping"),
        problem: t("Enter valid YAML without tags, anchors or aliases."),
      };
  }
}

export async function pickInput(
  input: BlueprintInput,
  previous: unknown,
  data: HomeData,
  current: () => boolean,
): Promise<Answer | undefined> {
  if (!current()) return;
  const selector = input.selector ?? {};
  const [type, raw] = Object.entries(selector)[0] ?? [];
  const settings = mapping(raw) ? raw : {};
  const title = [input.section, input.name].filter(Boolean).join(" · ");
  const prompt = displayName(input.description, "");
  const initial = previous === undefined ? input.default : previous;
  const kind = selectorKind(selector);
  const target = type === "target";
  const multiple = target || settings.multiple === true;
  const options =
    type === "select" ? { select: { ...settings, multiple: false } } : selector;
  // Without a list to choose from, the value can still be typed below.
  const choices =
    kind || target
      ? await targets(data, kind, settings)
      : selectorOptions(options).map(choiceOf);
  if (!current()) return;
  if (choices?.length) {
    for (const choice of choices) {
      const selected =
        target && mapping(initial)
          ? initial[choice.targetKind + "_id"]
          : initial;
      choice.picked = Array.isArray(selected)
        ? selected.includes(choice.value)
        : selected === choice.value;
      if (choice.picked && !multiple)
        choice.detail = [t("Current selection"), choice.detail]
          .filter(Boolean)
          .join(" · ");
    }
    const config = {
      title,
      placeHolder:
        prompt ||
        (multiple ? t("Choose one or more values") : t("Choose a value")),
      matchOnDescription: true,
      matchOnDetail: true,
      ignoreFocusOut: true,
    };
    if (!multiple) {
      // VS Code only honors picked for multi-select lists.
      choices.sort((a, b) => Number(b.picked) - Number(a.picked));
      const picked = await window.showQuickPick(choices, config);
      if (picked && current()) return { value: picked.value };
      return;
    }
    const picked = await window.showQuickPick(choices, {
      ...config,
      canPickMany: true,
    });
    if (!picked || !current() || (!picked.length && input.required)) return;
    if (!target) return { value: picked.map((item) => item.value) };
    if (picked.length === 1)
      return { value: { [picked[0].targetKind + "_id"]: picked[0].value } };
    const value: Record<string, unknown[]> = {};
    for (const item of picked)
      (value[item.targetKind + "_id"] ??= []).push(item.value);
    return { value };
  }

  const text = type === "text" && !multiple;
  const number = type === "number";
  const { placeHolder, problem } = entryTexts(text || number ? type : "yaml");
  const hint = fieldDetail(selector);
  function parse(value: string): Answer | undefined {
    if (input.required && !value.trim()) return;
    if (text) return { value };
    if (!number) return yaml(value);
    const n = Number(value);
    if (
      !value.trim() ||
      !Number.isFinite(n) ||
      (typeof settings.min === "number" && n < settings.min) ||
      (typeof settings.max === "number" && n > settings.max)
    )
      return;
    return { value: n };
  }
  function startingText() {
    if (initial === undefined) return;
    if (!text && !number) return JSON.stringify(initial);
    // A list or a mapping is no start for a text or a number.
    return primitiveText(initial) ?? "";
  }
  const value = await window.showInputBox({
    title,
    prompt: withoutLinks(
      [
        kind || target
          ? choices
            ? t("No matching choices available. Enter YAML manually.")
            : t("Could not load the choices. Enter YAML manually.")
          : undefined,
        prompt,
        hint,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    ignoreFocusOut: true,
    password: text && settings.type === "password",
    value: startingText(),
    placeHolder,
    validateInput: (value) => (parse(value) ? undefined : problem),
  });
  if (current() && value !== undefined) return parse(value);
}
