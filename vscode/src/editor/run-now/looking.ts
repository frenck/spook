import { window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { listText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import type { DryRunAnswer, DryRunQuestion, Kind } from "../dry-run/facts.ts";
import { dryRunAnswer } from "../dry-run/read-answer.ts";
import type { RunAnswer } from "../dry-run/story.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import type { HomeData } from "../home/home-data.ts";
import { takingItsTime } from "../taking-its-time.ts";
import {
  askFields,
  type CallValues,
  type EarlierInput,
  forgetOthers,
} from "./ask-fields.ts";
import { type ScriptField, scriptField } from "./fields.ts";
import { delaysOf } from "./lines.ts";
import { openInHomeAssistant, refuse } from "./not-run.ts";
import { type Conditions, effects, question } from "./question.ts";
import type { Host } from "./register.ts";

export type Item = { home: string; ref: DocumentRef; key: string; kind: Kind };

// One in a YAML file. What runs is what Home Assistant has loaded of it.
export type FileItem = Item & {
  name: string;
  // The text of it now, where Home Assistant would read the same in it.
  config: () => Record<string, unknown> | undefined;
};

// What there is to ask about: the version that runs, and what it does now.
type Preview = {
  revision: string;
  detail: string;
  // The same with the exact actions and IDs.
  exactly: string;
  // What it says without its times, what it does to what, and how long each of
  // its delays takes.
  says: string;
  does: string;
  delays: number[];
  at: number;
};

// Whether what was asked about is still what happens. A delay until a moment of
// the clock gets shorter while the question is read. That is no change, and
// asking again for it would never end.
export function same(asked: Preview, now: Preview) {
  const passed = (now.at - asked.at) / 1000 + 1;
  return (
    now.revision === asked.revision &&
    now.says === asked.says &&
    now.does === asked.does &&
    now.delays.length === asked.delays.length &&
    now.delays.every(
      (seconds, index) => Math.abs(seconds - asked.delays[index]) <= passed,
    )
  );
}

type LookHost = Pick<
  Host,
  "current" | "homeData" | "nameOf" | "hasLocalChanges"
>;

async function dryRun(remote: Remote, asked: DryRunQuestion) {
  return dryRunAnswer(
    await takingItsTime(remote.client.request("spook/editor/dry_run", asked)),
    asked.kind,
  );
}

// Home Assistant checks what a device needs by setting it up. That is not for
// Spook to decide, also when it is only to look.
async function mayCheck(names: string[], name: string) {
  const go = t("Continue");
  return (
    (await window.showWarningMessage(
      t("Let Home Assistant set up what {0} needs?", name),
      {
        modal: true,
        detail: t(
          "To tell what this does, Home Assistant has to check it. That can set up or install: {0}.",
          listText(names),
        ),
      },
      go,
    )) === go
  );
}

function conditionsOf(answer: DryRunAnswer): Conditions | undefined {
  if (answer.told !== "run") return "unknown";
  const says = answer.run.conditions?.says;
  return says === "skipped" ? "unknown" : says;
}

// The fields of a script, as Home Assistant tells everybody who can call it.
// The walk has them in the order of the script. Without one, they are asked
// for all the same.
async function fieldsOf(
  home: HomeData,
  key: string,
  name: string,
  answer: RunAnswer | undefined,
): Promise<ScriptField[]> {
  function cannotRead(): never {
    throw new Error(
      t("Spook could not read the fields of {0}. Try again.", name),
    );
  }

  const { services } = await home.actions();
  const found = actionMetadata(services, "script." + key)?.fields;
  // Not knowing them is something else than a script without fields.
  if (!answer && !mapping(found)) return cannotRead();
  const known = mapping(found) ? found : {};
  const keys = answer?.fields.map((field) => field.key) ?? Object.keys(known);
  return keys.map((field) => {
    const metadata = known[field];
    if (!mapping(metadata)) return cannotRead();
    return scriptField(field, metadata);
  });
}

// Looks at one item, as often as it takes before it runs. What was answered on
// the way stays for the next look: what may be set up, and what was filled in.
export class ItemLook {
  // The item and its name, as Home Assistant told them in the last look.
  item: Item | FileItem;
  name: string;

  private readonly remote: Remote;
  private readonly host: LookHost;
  private readonly inFile: FileItem | undefined;
  // The integrations Home Assistant may set up, and no others.
  private checkDevices: string[] = [];
  // What the script gets. It is about the fields that were asked for, and gone
  // when this is over.
  private values: (CallValues & { fields: ScriptField[] }) | undefined;
  private readonly earlier = new Map<string, EarlierInput>();

  constructor(remote: Remote, picked: Item | FileItem, host: LookHost) {
    this.remote = remote;
    this.host = host;
    this.item = picked;
    this.inFile = "config" in picked ? picked : undefined;
    this.name =
      this.inFile?.name ?? host.nameOf(picked.ref.id) ?? picked.ref.id;
  }

  get variables() {
    return this.values?.variables;
  }

  // What it does now. Nothing when it cannot run, after a message that says why,
  // or when one of the questions on the way was closed.
  async look(): Promise<Preview | undefined> {
    const answers = await this.unlessLost(this.askHome());
    if (!answers) return;
    const [answer, conditions] = answers;
    if (answer.id) {
      const { kind } = this.item;
      this.name = answer.name ?? this.host.nameOf(answer.id) ?? answer.id;
      this.item = { ...this.item, ref: { kind, id: answer.id } };
    }

    if (answer.told === "asks")
      return (await this.mayCheck(answer.integrations))
        ? this.look()
        : undefined;
    if (answer.told === "nothing" && answer.why.code !== "too_slow")
      return this.refuse(answer.why.code);
    const revision = this.revisionOf(answer);
    if (revision === undefined) return;

    const run = answer.told === "run" ? answer : undefined;
    if (
      this.item.kind === "script" &&
      (this.values || run?.fields.length !== 0)
    ) {
      const values = await this.askValues(run);
      if (values === "cancelled") return;
      if (values === "changed") return this.look();
    }
    return this.preview(revision, run, conditions, answer.loaded?.same);
  }

  private get lost() {
    return this.host.current() !== this.remote;
  }

  // Without the home there is nothing to say about what went wrong.
  private async unlessLost<Value>(asked: Promise<Value>) {
    try {
      const value = await asked;
      if (!this.lost) return value;
    } catch (error) {
      if (!this.lost) throw error;
    }
  }

  private refuse(because: string) {
    refuse(this.remote, this.item, this.name, because);
    return undefined;
  }

  private askHome() {
    const { remote, inFile, checkDevices: check_devices } = this;
    const { kind, key } = this.item;
    const about = { kind, key, ...(inFile && { loaded: true }) };
    const config = inFile?.config();
    return Promise.all([
      dryRun(remote, {
        ...about,
        ...(config && { config }),
        trigger: { by_hand: true },
        skip_conditions: true,
        check_devices,
        ...(this.values && { variables: this.values.variables }),
      }),
      // Run skips the conditions at the top. Only what they say now is
      // of use, and only an automation has them.
      kind === "automation"
        ? dryRun(remote, { ...about, check_devices }).then(
            conditionsOf,
            (): Conditions => "unknown",
          )
        : undefined,
    ]);
  }

  private async mayCheck(integrations: { domain: string; name: string }[]) {
    // It asks for the same again, so saying yes did not help.
    if (integrations.every(({ domain }) => this.checkDevices.includes(domain)))
      return false;
    const names = integrations.map(({ name }) => name);
    if (!(await mayCheck(names, this.name))) return false;
    this.checkDevices = integrations.map(({ domain }) => domain);
    return true;
  }

  private revisionOf({ saved, loaded }: DryRunAnswer) {
    if (this.inFile) return loaded ? loaded.revision : this.refuse("");
    if (!saved?.there) return this.refuse(saved?.why.code ?? "");
    if (!saved.loaded) return this.refuse("not_loaded");
    return saved.revision;
  }

  // Asks for the fields of a script, unless what was filled in is still about
  // the same fields.
  private async askValues(answer: RunAnswer | undefined) {
    const { remote, host, name, item, values, earlier } = this;
    const home = host.homeData();
    const fields =
      home && (await this.unlessLost(fieldsOf(home, item.key, name, answer)));
    if (!fields) return "cancelled";

    // One that lost all its fields has to let go of what was filled in too.
    const isOther = values
      ? JSON.stringify(values.fields) !== JSON.stringify(fields)
      : fields.length > 0;
    if (!isOther) return "same";

    forgetOthers(earlier, values?.fields ?? [], fields);
    const filled = await askFields({
      name,
      fields,
      home,
      before: earlier,
      lost: () => this.lost,
      elsewhere: this.inFile
        ? undefined
        : () => void openInHomeAssistant(remote, item),
    });
    if (!filled) return "cancelled";
    this.values = { ...filled, fields };
    return "changed";
  }

  private async preview(
    revision: string,
    answer: RunAnswer | undefined,
    conditions: Conditions | undefined,
    sameAsLoaded: boolean | undefined,
  ): Promise<Preview> {
    const { item, inFile, host } = this;
    const edited = !inFile && (await host.hasLocalChanges(item));
    let runs: "loaded" | "without_edits" | undefined;
    if (edited) runs = "without_edits";
    // Left out only when Home Assistant itself says that they are the same.
    if (inFile && !sameAsLoaded) runs = "loaded";

    const about = {
      kind: item.kind,
      answer,
      conditions,
      values: this.values?.lines,
      runs,
    };
    return {
      revision,
      detail: question(about),
      exactly: question({ ...about, exact: true }),
      says: question({ ...about, clock: false }),
      does: answer ? effects(answer) : "",
      delays: answer ? delaysOf(answer.run.steps) : [],
      at: Date.now(),
    };
  }
}
