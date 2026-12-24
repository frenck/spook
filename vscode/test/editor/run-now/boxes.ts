import { setImmediate as turn } from "node:timers/promises";

type Listener = (value?: unknown) => void;

// One quick pick or input box, as somebody sees it and works with it.
export type Box = {
  title: string;
  prompt?: string;
  placeholder?: string;
  password?: boolean;
  value: string;
  buttons: { tooltip?: string }[];
  items?: Record<string, unknown>[];
  activeItems?: Record<string, unknown>[];
  selectedItems?: Record<string, unknown>[];
  canSelectMany?: boolean;
  ignoreFocusOut?: boolean;
  validationMessage?: unknown;
  open: boolean;
  type: (text: string) => void;
  // Nothing means what is active already.
  enter: (...labels: string[]) => void;
  press: (button: unknown) => void;
  close: () => void;
};

export const back = { tooltip: "Back" };

// Puts boxes in a stub of `window` that `act` works with, one after the other.
export function answerBoxes(
  window: Record<string, unknown>,
  act: (box: Box, index: number) => void | Promise<void>,
) {
  const shown: Box[] = [];
  const create = (list: boolean) => () => {
    const on: Record<string, Listener[]> = {};
    const listen = (name: string) => (listener: Listener) => {
      (on[name] ??= []).push(listener);
    };
    const tell = (name: string, value?: unknown) =>
      on[name]?.forEach((listener) => listener(value));
    const box = {
      title: "",
      value: "",
      buttons: [],
      open: false,
      ...(list && { items: [], activeItems: [], selectedItems: [] }),
      onDidAccept: listen("accept"),
      onDidHide: listen("hide"),
      onDidTriggerButton: listen("button"),
      onDidChangeValue: listen("value"),
      show() {
        box.open = true;
        shown.push(box);
        void turn().then(() => act(box, shown.length - 1));
      },
      hide: () => tell("hide"),
      dispose: () => (box.open = false),
      type(text: string) {
        box.value = text;
        tell("value", text);
      },
      enter(...labels: string[]) {
        if (list && (labels.length || !box.canSelectMany)) {
          const items = box.items ?? [];
          box.selectedItems = labels.length
            ? labels.map((label) => {
                const item = items.find((one) => one.label === label);
                if (!item) throw new Error("Not in the list: " + label);
                return item;
              })
            : box.activeItems;
        }
        tell("accept");
      },
      press: (button: unknown) => tell("button", button),
      close: () => tell("hide"),
    } as Box & Record<string, unknown>;
    return box;
  };
  window.createQuickPick = create(true);
  window.createInputBox = create(false);
  return shown;
}
