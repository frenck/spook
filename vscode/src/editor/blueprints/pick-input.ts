import { type QuickPickItem, window } from "vscode";
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

import { displayName } from "../../connection/home.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import {
  fieldDetail,
  selectorKind,
  selectorOptions,
} from "../completion/action-fields.ts";
import type { HomeData } from "../home/home-data.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { needsStates, selectorCandidates } from "./candidates.ts";
import type { BlueprintInput } from "./catalog.ts";

type Choice = QuickPickItem & { value: unknown; targetKind?: TargetKind };
type Answer = { value: unknown };

async function targets(
  data: HomeData,
  kind: TargetKind | undefined,
  settings: Record<string, unknown>,
) {
  const [registry, states] = await Promise.all([
    data.targets(),
    needsStates(kind, settings) ? data.entities().catch(() => []) : [],
  ]);
  return selectorCandidates(registry, states, settings, kind).map(
    (item): Choice => ({
      targetKind: item.kind,
      label: displayName(item.name, item.id),
      description:
        item.kind === "entity" ? item.id : item.kind + " · " + item.id,
      detail:
        [item.detail, item.integrations?.join(", ")]
          .filter(Boolean)
          .join(" · ") || undefined,
      value: item.id,
    }),
  );
}

// The generated document stores JSON-compatible values. Never resolve a
// custom tag or expand an alias supplied in the single-line YAML editor.
export function yaml(text: string): Answer | undefined {
  const doc = parseDocument(text, {
    resolveKnownTags: false,
    prettyErrors: false,
    logLevel: "error",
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
  const choices: Choice[] =
    kind || target
      ? await targets(data, kind, settings).catch(() => [])
      : selectorOptions(options).map((option) => {
          const value =
            option.type === "boolean"
              ? option.value === "true"
              : option.type === "number"
                ? Number(option.value)
                : option.value;
          return {
            value,
            label: displayName(
              option.label,
              typeof value === "boolean"
                ? value
                  ? t("Yes")
                  : t("No")
                : option.value,
            ),
            description: option.label ? option.value : undefined,
          };
        });
  if (!current()) return;
  if (choices.length) {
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
  const value = await window.showInputBox({
    title,
    prompt: [
      kind || target
        ? t("No matching choices available. Enter YAML manually.")
        : undefined,
      prompt,
      hint,
    ]
      .filter(Boolean)
      .join(" · "),
    ignoreFocusOut: true,
    password: text && settings.type === "password",
    value:
      initial === undefined
        ? undefined
        : text || number
          ? String(initial)
          : JSON.stringify(initial),
    placeHolder: text
      ? t("Enter text")
      : number
        ? t("Enter a number")
        : t("Enter a YAML value, list or mapping"),
    validateInput: (value) =>
      parse(value)
        ? undefined
        : text
          ? t("Enter a value.")
          : number
            ? t("Enter a number within the allowed range.")
            : t("Enter valid YAML without tags, anchors or aliases."),
  });
  if (current() && value !== undefined) return parse(value);
}
