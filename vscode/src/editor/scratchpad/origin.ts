import {
  commands,
  env,
  EventEmitter,
  Range,
  Uri,
  ViewColumn,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
  type TextDocumentChangeEvent,
} from "vscode";
import { t } from "../../i18n.ts";
import { lookFor, writeAt, type Place } from "./place.ts";

// Where the template of a scratch comes from. Only in memory: it holds a piece
// of somebody's configuration.
export type Origin = {
  uri: Uri;
  // What the tab of it is called.
  name: string;
  kind?: "automation" | "script";
  place: Place;
};

const placeScheme = "spook-scratch-place";

// What is typed around a template moves it. What is typed in it does not: then
// it is looked for, and it turns out to be something else.
export function moved(
  place: Place,
  { contentChanges }: TextDocumentChangeEvent,
) {
  let { start } = place;
  for (const { rangeOffset, rangeLength, text } of [...contentChanges].sort(
    (a, b) => b.rangeOffset - a.rangeOffset,
  ))
    if (rangeOffset + rangeLength <= start) start += text.length - rangeLength;
  return start === place.start
    ? place
    : { ...place, start, end: start + place.raw.length };
}

const rangeOf = (
  doc: TextDocument,
  { start, end }: Pick<Place, "start" | "end">,
) => new Range(doc.positionAt(start), doc.positionAt(end));

export function origins() {
  const known = new Map<string, Origin>();
  // The template as it is in the YAML now, beside the one of the scratch.
  const there = new Map<string, string>();
  const changed = new EventEmitter<Uri>();
  const listeners = [
    changed,
    workspace.onDidChangeTextDocument((event) => {
      const uri = event.document.uri.toString();
      for (const origin of known.values())
        if (origin.uri.toString() === uri)
          origin.place = moved(origin.place, event);
    }),
    workspace.registerTextDocumentContentProvider(placeScheme, {
      onDidChange: changed.event,
      provideTextDocumentContent: (uri) => there.get(uri.authority) ?? "",
    }),
  ];

  async function offerCopy(message: string, template: string, more?: string) {
    const copy = t("Copy Template");
    const picked = await window.showWarningMessage(
      message,
      ...(more ? [more] : []),
      copy,
    );
    if (picked === copy) await env.clipboard.writeText(template);
    return !!more && picked === more;
  }

  async function compare(id: string, scratch: TextDocument, now: string) {
    const uri = Uri.from({
      scheme: placeScheme,
      authority: id,
      path: scratch.uri.path,
    });
    there.set(id, now);
    changed.fire(uri);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      scratch.uri,
      t("In the YAML Now ↔ In Your Scratch"),
      { preview: true },
    );
  }

  async function show(origin: Origin, doc: TextDocument, place: Place) {
    // The scratch keeps its own column, so go where the YAML already is.
    const column = window.tabGroups.all.find(({ tabs }) =>
      tabs.some(
        ({ input }) =>
          (input as { uri?: Uri } | undefined)?.uri?.toString() ===
          origin.uri.toString(),
      ),
    )?.viewColumn;
    await window.showTextDocument(doc, {
      viewColumn: column ?? ViewColumn.Active,
      preview: false,
      selection: rangeOf(doc, place),
    });
  }

  // Write the scratch where it came from. It is one change, and saves nothing.
  async function putBack(id: string, scratch: TextDocument, agreed?: string) {
    const origin = known.get(id);
    const template = scratch.getText().replaceAll("\r\n", "\n");
    if (!origin) {
      await offerCopy(
        t(
          "Spook does not know where this scratch came from. That is only remembered while its tab is open.",
        ),
        template,
      );
      return;
    }

    const { name } = origin;
    const doc = await workspace
      .openTextDocument(origin.uri)
      .then(undefined, () => undefined);
    if (!doc) {
      await offerCopy(
        t("Could not open {0}. Your template is still here.", name),
        template,
      );
      return;
    }

    const text = doc.getText();
    const look = lookFor(text, origin.place);
    if ("unreadable" in look) {
      await offerCopy(
        t(
          "There is a mistake in the YAML of {0}, so Spook cannot tell where this goes. Correct it first.",
          name,
        ),
        template,
      );
      return;
    }
    if ("gone" in look) {
      await offerCopy(
        t("The place in {0} where this template came from is gone.", name),
        template,
      );
      return;
    }
    if ("changed" in look && look.changed.raw !== agreed) {
      const { value, raw } = look.changed;
      await compare(id, scratch, value.replaceAll("\r\n", "\n"));
      const again = await offerCopy(
        t(
          "The template in {0} changed after you tried it here. Compare the two before you put yours back.",
          name,
        ),
        template,
        t("Put It Back Anyway"),
      );
      // It may have changed once more while the question was there.
      if (again) await putBack(id, scratch, raw);
      return;
    }

    const place = "place" in look ? look.place : look.changed;
    if (place.value.replaceAll("\r\n", "\n") === template) {
      origin.place = place;
      await show(origin, doc, place);
      window.setStatusBarMessage(
        t("It is the same as in {0}. Nothing changed.", name),
        4000,
      );
      return;
    }

    const edit = writeAt(text, place, template);
    if (!edit) {
      await offerCopy(
        t("Spook cannot write this template back in {0} safely.", name),
        template,
      );
      return;
    }
    const change = new WorkspaceEdit();
    change.replace(doc.uri, rangeOf(doc, edit), edit.text);
    if (!(await workspace.applyEdit(change))) {
      await offerCopy(
        t("Could not change {0}. Your template is still here.", name),
        template,
      );
      return;
    }

    // From here on it is about what was written just now.
    const { start } = edit;
    const now = lookFor(doc.getText(), {
      ...place,
      start,
      value: template,
      raw: doc.getText().slice(start, start + edit.text.length),
    });
    if ("place" in now) origin.place = now.place;
    await show(origin, doc, origin.place);
    window.setStatusBarMessage(
      t("Put back in {0}. It is not saved yet.", name),
      4000,
    );
  }

  return {
    get: (id: string) => known.get(id),
    // The scratch that is already about this template.
    find(uri: Uri, place: Place) {
      for (const [id, origin] of known)
        if (
          origin.uri.toString() === uri.toString() &&
          origin.place.start === place.start &&
          origin.place.raw === place.raw
        )
          return id;
    },
    set: (id: string, origin: Origin) => void known.set(id, origin),
    putBack,
    forget(id: string) {
      known.delete(id);
      there.delete(id);
    },
    clear() {
      known.clear();
      there.clear();
    },
    dispose() {
      for (const listener of listeners) listener.dispose();
    },
  };
}

export type Origins = ReturnType<typeof origins>;
