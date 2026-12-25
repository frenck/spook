import { window } from "vscode";
import type { Remote } from "../../connection/session.ts";
import { listText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import type { DryRunAnswer, DryRunQuestion, Kind } from "../dry-run/facts.ts";
import { dryRunAnswer } from "../dry-run/read-answer.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import type { HomeData } from "../home/home-data.ts";
import { takingItsTime } from "../taking-its-time.ts";
import {
  askFields,
  forgetOthers,
  type Before,
  type Filled,
} from "./ask-fields.ts";
import { scriptField, type ScriptField } from "./fields.ts";
import { delaysOf } from "./lines.ts";
import { openInHomeAssistant, refuse } from "./not-run.ts";
import { effects, question, type Conditions, type Told } from "./question.ts";
import type { Host } from "./register.ts";

export type Item = { home: string; ref: DocumentRef; key: string; kind: Kind };

// One in a YAML file. What runs is what Home Assistant has loaded of it.
export type FileItem = Item & {
  name: string;
  // The text of it now, where Home Assistant would read the same in it.
  config: () => Record<string, unknown> | undefined;
};

// What there is to ask about: the version that runs, and what it does now.
export type Asked = {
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

// Whether what somebody said yes to is still what happens. A delay until a
// moment of the clock gets shorter while they read. That is no change, and
// asking again for it would never end.
export function same(asked: Asked, now: Asked) {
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

async function dryRun(remote: Remote, asked: DryRunQuestion) {
  return dryRunAnswer(
    await takingItsTime(remote.client.request("spook/editor/dry_run", asked)),
    asked.kind,
  );
}

// Home Assistant checks what a device needs by setting it up. That is
// somebody else's decision, also when it is only to look.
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
  told: Told | undefined,
): Promise<ScriptField[]> {
  function cannotRead(): never {
    throw new Error(
      t("Spook could not read the fields of {0}. Try again.", name),
    );
  }

  const { services } = await home.actions();
  const found = actionMetadata(services, "script." + key)?.fields;
  // Not knowing them is something else than a script without fields.
  if (!told && !mapping(found)) return cannotRead();
  const known = mapping(found) ? found : {};
  const keys = told?.fields.map((field) => field.key) ?? Object.keys(known);
  return keys.map((field) => {
    const metadata = known[field];
    if (!mapping(metadata)) return cannotRead();
    return scriptField(field, metadata);
  });
}

// Looks at one item, as often as it takes before it runs. What somebody said on
// the way stays for the next look: what may be set up, and what they filled in.
export function lookAt(
  remote: Remote,
  picked: Item | FileItem,
  host: Pick<Host, "current" | "homeData" | "nameOf" | "hasLocalChanges">,
) {
  let item = picked;
  const { kind, key } = item;
  const inFile = "config" in item ? item : undefined;
  const lost = () => host.current() !== remote;
  let name = inFile?.name ?? host.nameOf(item.ref.id) ?? item.ref.id;
  // The integrations somebody said Home Assistant may set up, and no others.
  let check_devices: string[] = [];
  // What the script gets. It is about the fields somebody was asked for, and
  // gone when this is over.
  let filled: (Filled & { fields: ScriptField[] }) | undefined;
  const before = new Map<string, Before>();

  // What it does now. Nothing back means that somebody was told why not.
  async function look(): Promise<Asked | undefined> {
    const about = { kind, key, ...(inFile && { loaded: true }) };
    const config = inFile?.config();
    const answers = await Promise.all([
      dryRun(remote, {
        ...about,
        ...(config && { config }),
        trigger: { by_hand: true },
        skip_conditions: true,
        check_devices,
        ...(filled && { variables: filled.variables }),
      }),
      // Run skips the conditions at the top. Only what they say now is
      // of use, and only an automation has them.
      kind === "automation"
        ? dryRun(remote, { ...about, check_devices }).then(
            conditionsOf,
            (): Conditions => "unknown",
          )
        : undefined,
    ]).catch((error) => {
      if (!lost()) throw error;
    });
    if (!answers || lost()) return;
    const [answer, checked] = answers;
    if (answer.id) {
      name = answer.name ?? host.nameOf(answer.id) ?? answer.id;
      item = { ...item, ref: { kind, id: answer.id } };
    }

    if (answer.told === "asks") {
      const { integrations } = answer;
      if (integrations.every(({ domain }) => check_devices.includes(domain)))
        return;
      const names = integrations.map((needed) => needed.name);
      if (!(await mayCheck(names, name))) return;
      check_devices = integrations.map(({ domain }) => domain);
      return look();
    }

    if (answer.told === "nothing" && answer.why.code !== "too_slow")
      return void refuse(remote, item, name, answer.why.code);
    const { saved, loaded } = answer;
    let revision: string;
    if (inFile) {
      if (!loaded) return void refuse(remote, item, name, "");
      revision = loaded.revision;
    } else {
      if (!saved?.there)
        return void refuse(remote, item, name, saved?.why.code ?? "");
      if (!saved.loaded) return void refuse(remote, item, name, "not_loaded");
      revision = saved.revision;
    }

    const told = answer.told === "run" ? answer : undefined;
    if (kind === "script" && (filled || told?.fields.length !== 0)) {
      const home = host.homeData();
      const fields =
        home &&
        (await fieldsOf(home, key, name, told).catch((error) => {
          if (!lost()) throw error;
        }));
      if (!fields || lost()) return;

      // One that lost all its fields has to let go of what was filled in too.
      const others = filled
        ? JSON.stringify(filled.fields) !== JSON.stringify(fields)
        : fields.length > 0;
      if (others) {
        forgetOthers(before, filled?.fields ?? [], fields);
        const answers = await askFields({
          name,
          fields,
          home,
          before,
          lost,
          elsewhere: inFile
            ? undefined
            : () => void openInHomeAssistant(remote, item),
        });
        if (!answers) return;
        filled = { ...answers, fields };
        return look();
      }
    }

    const edited = !inFile && (await host.hasLocalChanges(item));
    const shown = {
      kind,
      answer: told,
      conditions: checked,
      values: filled?.lines,
      // Left out only when Home Assistant itself says that they are the same.
      runs:
        inFile && !loaded?.same
          ? ("loaded" as const)
          : edited
            ? ("without_edits" as const)
            : undefined,
    };
    return {
      revision,
      detail: question(shown),
      exactly: question({ ...shown, exact: true }),
      says: question({ ...shown, clock: false }),
      does: told ? effects(told) : "",
      delays: told ? delaysOf(told.run.steps) : [],
      at: Date.now(),
    };
  }

  return {
    look,
    // As Home Assistant told them in the last look.
    get item() {
      return item;
    },
    get name() {
      return name;
    },
    get variables() {
      return filled?.variables;
    },
  };
}
