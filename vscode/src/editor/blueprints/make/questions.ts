import {
  QuickPickItemKind,
  ThemeIcon,
  window,
  type QuickPick,
  type QuickPickItem,
} from "vscode";
import { t } from "../../../i18n.ts";
import { placesOf, usesText } from "../../targets/missing/uses.ts";
import { isThing, type Candidate } from "./candidates.ts";
import { renamed, type Details, type Input } from "./inputs.ts";
import type { Source } from "./source.ts";
import { nameOf, settingName, shown } from "./words.ts";

type Row = QuickPickItem & { candidate?: Candidate; input?: Input };

function answered<T extends QuickPickItem, Answer>(
  picker: QuickPick<T>,
  ask: (resolve: (answer: Answer | undefined) => void) => void,
) {
  picker.matchOnDescription = picker.matchOnDetail = true;
  picker.ignoreFocusOut = true;
  return new Promise<Answer | undefined>((resolve) => {
    picker.onDidHide(() => resolve(undefined));
    ask(resolve);
    picker.show();
  }).finally(() => picker.dispose());
}

function whereUsed(source: Source, candidate: Candidate) {
  const refs = candidate.mentions.filter(
    (mention) =>
      mention.how !== "left" || !["text", "comment"].includes(mention.why),
  );
  const places = placesOf(source.text, source.kind);
  return usesText(places, { refs, templates: [] });
}

const ticked = ({ kind }: Candidate) => isThing(kind) || kind === "secret";

export function candidateRows(
  source: Source,
  candidates: Candidate[],
  home?: Details,
): Row[] {
  const row = (candidate: Candidate): Row => {
    const thing = isThing(candidate.kind);
    const value = shown(candidate.value, candidate.kind);
    const name = nameOf(candidate, home);
    return {
      label: thing ? name : settingName(candidate),
      description: thing
        ? [settingName(candidate), name !== value && value]
            .filter(Boolean)
            .join(" · ")
        : value,
      detail: whereUsed(source, candidate),
      candidate,
    };
  };
  const first = candidates.filter(ticked).map(row);
  const rest = candidates.filter((one) => !ticked(one)).map(row);
  const heading = (label: string): Row => ({
    label,
    kind: QuickPickItemKind.Separator,
  });
  return [
    ...(first.length ? [heading(t("Different in every home")), ...first] : []),
    ...(rest.length ? [heading(t("What people like to change")), ...rest] : []),
  ];
}

// What becomes an input. Nothing when somebody closes the list.
export function askInputs(
  source: Source,
  candidates: Candidate[],
  home?: Details,
) {
  const picker = window.createQuickPick<Row>();
  const rows = candidateRows(source, candidates, home);
  picker.title = t("Make a Blueprint from This") + " · " + t("1 of 2");
  const ask = t("Tick what people fill in for their own home");
  picker.placeholder = home
    ? ask
    : ask + ". " + t("Without a connection, there are only IDs and no names.");
  picker.canSelectMany = true;
  picker.items = rows;
  picker.selectedItems = rows.filter(
    ({ candidate }) => candidate && ticked(candidate),
  );

  return answered<Row, Candidate[]>(picker, (resolve) => {
    picker.onDidAccept(() => {
      const chosen = new Set(
        picker.selectedItems.map(({ candidate }) => candidate),
      );
      if (chosen.size)
        return resolve(candidates.filter((one) => chosen.has(one)));
      picker.placeholder = t(
        "Tick at least one. Without an input, a blueprint is the same for everybody.",
      );
    });
  });
}

function askName(input: Input) {
  return window.showInputBox({
    title: t("Name of the input"),
    prompt: t(
      "People see this name when they use the blueprint. Now it is {0}.",
      shown(input.candidate.value, input.candidate.kind),
    ),
    value: input.name,
    ignoreFocusOut: true,
    validateInput: (name) =>
      name.trim() ? undefined : t("An input needs a name."),
  });
}

// The names of the inputs. Enter takes them as they are.
export async function askNames(
  inputs: Input[],
  taken: ReadonlySet<string>,
  home?: Details,
): Promise<Input[] | undefined> {
  let named = inputs;
  let last = -1;
  for (;;) {
    const picker = window.createQuickPick<Row>();
    const go: Row = {
      label: t("Show the Blueprint"),
      iconPath: new ThemeIcon("arrow-right"),
      alwaysShow: true,
    };
    const rows = named.map((input): Row => {
      const name = nameOf(input.candidate, home);
      return {
        label: input.name,
        description: name,
        iconPath: new ThemeIcon("edit"),
        input,
      };
    });
    picker.title = t("Make a Blueprint from This") + " · " + t("2 of 2");
    picker.placeholder = t("Select a name to change it");
    picker.items = [go, ...rows];
    picker.activeItems = [rows[last] ?? go];

    const answer = await answered<Row, Row>(picker, (resolve) =>
      picker.onDidAccept(() => resolve(picker.selectedItems[0])),
    );
    if (!answer) return;
    const { input } = answer;
    if (!input) return named;

    // Escape in here is only about this one name.
    last = named.indexOf(input);
    const name = await askName(input);
    if (name === undefined) continue;
    const others = named.filter((other) => other !== input);
    const free = freeName(name.trim(), others);
    named = named.map((other) =>
      other === input ? renamed(named, input, free, taken) : other,
    );
  }
}

// Two inputs with one name are the same to who fills them in.
function freeName(name: string, others: Input[]) {
  let free = name;
  for (let i = 2; others.some((other) => other.name === free); i++)
    free = name + " " + i;
  return free;
}
