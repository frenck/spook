import { type TextDocument, window, workspace } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { runTimestamp } from "../runs/trace-data.ts";
import { takingItsTime } from "../taking-its-time.ts";
import type { Origin } from "./origin.ts";
import { recordedSamples, type Sample } from "./samples.ts";

// Asks which recorded run to use, of the automation or script that a template
// is in.
export type PickRun = (
  remote: Remote,
  doc: TextDocument,
  offset: number,
  domain: "automation" | "script",
  valid: () => boolean,
) => Promise<Sample | undefined>;

type RunSource = { current: () => Remote | undefined; pick: PickRun };

async function samplesFrom(origin: Origin, { current, pick }: RunSource) {
  const { kind } = origin;
  const remote = current();
  if (!kind || !remote) return;
  const doc = await workspace.openTextDocument(origin.uri);
  const sample = await pick(
    remote,
    doc,
    origin.place.start,
    kind,
    () => current() === remote && !doc.isClosed,
  );
  if (!sample || current() !== remote) return;
  if (!sample.inputs?.size) {
    void window.showInformationMessage(
      t("This run has no shareable inputs. Enter your own values."),
    );
    return;
  }
  return {
    samples: recordedSamples(sample),
    note:
      t("From the run of {0}.", runTimestamp(sample.clock, sample.run)) +
      " " +
      (kind === "automation"
        ? t(
            "Only trigger index, platform and entity ID are included where available.",
          )
        : t(
            "Only declared numeric and boolean fields are included where available.",
          )),
  };
}

function takeFailed() {
  void window.showWarningMessage(
    t("Could not load template inputs. Check the connection and try again."),
  );
  return undefined;
}

// Sample values from a run that Home Assistant recorded.
export const takeSamples = (origin: Origin, source: RunSource) =>
  takingItsTime(samplesFrom(origin, source)).catch(takeFailed);
