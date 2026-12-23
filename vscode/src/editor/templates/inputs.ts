import { ViewColumn, window, type TextDocument } from "vscode";
import { t } from "../../i18n.ts";
import { inputPage } from "./input-page.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { Recording } from "../runs/trace-viewer.ts";
import { runTimestamp } from "../runs/trace-data.ts";
import { renderOnce, renderedText } from "./render.ts";

type Sample = Pick<Recording, "inputs" | "domain" | "run" | "clock">;
export type PickInputs = (
  remote: Remote,
  doc: TextDocument,
  offset: number,
  domain: "automation" | "script",
  valid: () => boolean,
) => Promise<Sample | undefined>;

function parse(text: string) {
  if (text.length > 32768) return;
  try {
    const value: unknown = JSON.parse(text, (_, item) => {
      if (typeof item === "number" && !Number.isFinite(item)) throw Error();
      return item;
    });
    if (mapping(value)) return value;
  } catch {
    // Invalid or too deeply nested JSON.
  }
}

export function inputPanel(
  remote: Remote,
  template: string,
  valid: () => boolean,
  pick?: () => Promise<Sample | undefined>,
) {
  const panel = window.createWebviewPanel(
    "spook.templateInputs",
    t("Template with Inputs"),
    ViewColumn.Beside,
    {
      enableScripts: true,
      localResourceRoots: [],
      retainContextWhenHidden: true,
    },
  );
  const controller = new AbortController();
  panel.onDidDispose(() => controller.abort());
  const post = (result: string, sample?: string) =>
    panel.webview.postMessage({ result, sample });
  const stale = () => {
    if (controller.signal.aborted) return true;
    if (valid()) return false;
    void post(
      t(
        "The document or connection changed. Open Render Template with Inputs again.",
      ),
    );
    return true;
  };
  let busy = false;
  panel.webview.onDidReceiveMessage(async (message: unknown) => {
    if (busy || !mapping(message) || stale()) return;
    busy = true;
    try {
      if (message.action === "load" && pick) {
        const sample = await pick();
        if (stale()) return;
        if (!sample)
          return void post(
            t(
              "No run selected. Choose a saved automation or script with history, or enter your own inputs.",
            ),
          );
        if (!sample.inputs?.size)
          return void post(
            t("This run has no shareable inputs. Enter your own values."),
          );
        // Only the input comparison allowlist reaches the editor. Never send the raw trace.
        const fields = Object.fromEntries(
          [...sample.inputs].map(([key, value]) => [
            key.slice(key.indexOf(".") + 1),
            value,
          ]),
        );
        const automation = sample.domain === "automation";
        const text = JSON.stringify(
          automation ? { trigger: fields } : fields,
          null,
          2,
        );
        if (!parse(text))
          return void post(
            t("Recorded inputs are too large. Enter a smaller sample."),
          );
        return void post(
          runTimestamp(sample.clock, sample.run) +
            " · " +
            (automation
              ? t(
                  "Only trigger index, platform and entity ID are included where available.",
                )
              : t(
                  "Only declared numeric and boolean fields are included where available.",
                )) +
            " " +
            t("Review the values before rendering."),
          text,
        );
      }
      if (message.action !== "render" || typeof message.text !== "string")
        return;
      const variables = parse(message.text);
      if (!variables)
        return void post(
          t(
            "Enter a JSON object with up to 32,768 characters and finite numbers.",
          ),
        );
      const output = await renderOnce(
        remote.client,
        template,
        undefined,
        controller.signal,
        variables,
      );
      if (!stale()) await post(renderedText(output));
    } catch {
      if (!stale())
        void post(
          t(
            "Could not load template inputs. Check the connection and try again.",
          ),
        );
    } finally {
      busy = false;
    }
  });
  panel.webview.html = inputPage(remote.name, template, !!pick);
  return panel;
}
