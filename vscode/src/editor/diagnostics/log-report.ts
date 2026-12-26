import { type LogEntry, logSeverity } from "./diagnostics-model.ts";
import { type Integration, versionText } from "./integrations.ts";
import { type ReportPlace, reportPlace } from "./report-place.ts";
import { copilotText, reportText } from "./shared-text.ts";

// What can be done with one log entry, now that it is known or chosen where it
// comes from.
export class LogReport {
  readonly entry: LogEntry;
  integration: Integration | undefined;

  private readonly homeassistant: string | undefined;

  constructor(entry: LogEntry, homeassistant: unknown) {
    this.entry = entry;
    this.homeassistant = versionText(homeassistant);
    if (entry.origin?.certainty === "sure")
      [this.integration] = entry.origin.integrations;
  }

  choose(domain: unknown) {
    this.integration = this.entry.origin?.integrations.find(
      (integration) => integration.domain === domain,
    );
  }

  // Nobody can do anything with a new report without one.
  get hasTraceback() {
    return !!this.entry.exception;
  }

  // A warning without a traceback is mostly about the home, and not a mistake
  // in an integration.
  get worthReporting() {
    return this.hasTraceback || logSeverity(this.entry.level) !== "warning";
  }

  get place(): ReportPlace | undefined {
    if (!this.integration || !this.worthReporting) return;
    return reportPlace(this.integration, this.entry.raised, this.homeassistant);
  }

  get text() {
    return reportText(this.entry, this.candidates, this.homeassistant);
  }

  get textForCopilot() {
    return copilotText(this.entry, this.candidates, this.homeassistant);
  }

  private get candidates() {
    if (this.integration) return [this.integration];
    return this.entry.origin?.integrations ?? [];
  }
}
