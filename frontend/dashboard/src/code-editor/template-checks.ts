/**
 * What Spook's template repairs would say about the text in the editor,
 * while it is typed. Home Assistant answers it: Spook's command
 * `spook/template/check` reads the text with the same readers the
 * repairs use, and says where each finding goes.
 *
 * A Home Assistant without the command, an older Spook, or an answer that
 * does not come: nothing is said, and the editor works as it did. Spook
 * reloading: the editor asks again in a while.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  checkTemplate,
  type TemplateCheckContext,
  type TemplateCheckFinding,
} from "@spook/shared/websocket/template-check";

// An answer that takes longer is not waited for: the hints of the text go
// out without it.
const ANSWER_TIMEOUT_IN_MS = 5000;

// The editors of Home Assistant that hold a template that has to pass, by
// the element around them, and the field of their form that holds it. The
// same form holds a duration as a template too, like the `timeout` of a
// wait and the `for` of a trigger: those do not have to pass.
const ROLES: Record<string, { role: string; field: string }> = {
  "ha-automation-condition-template": {
    role: "condition",
    field: "value_template",
  },
  "ha-automation-trigger-template": {
    role: "trigger",
    field: "value_template",
  },
  "ha-automation-action-wait_template": {
    role: "wait",
    field: "wait_template",
  },
};

// How far up the page to look for one of those.
const MOST_ANCESTORS = 30;

// The kinds of page an editor can say it is on, by its
// `data-spook-check-kind`. The preview on Spook's Settings page holds an
// automation, while the path of the page says Spook's panel.
const CHECK_KINDS = new Set([
  "automation",
  "script",
  "template",
  "dashboard",
  "tools",
]);

// Once Home Assistant said it does not know the command, it is not asked
// again on this page.
let commandMissing = false;

/** What `askChecks` answers while Spook reloads: ask again later. */
export const NOT_LOADED = "not_loaded";

// Spook reloads. Not with `isNotLoaded` of the shared code: the main bundle
// has that, and this chunk importing it would split it off into one more
// file every page loads.
const isNotLoaded = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === NOT_LOADED;

/**
 * Where an editor sits: the page by its path, or by what the editor says
 * itself, the role by its ancestors.
 */
export function checkContext(
  editor: HTMLElement,
  path = location.pathname,
): TemplateCheckContext {
  const context: TemplateCheckContext = {};
  const said = editor.dataset.spookCheckKind;
  if (said && CHECK_KINDS.has(said)) {
    context.kind = said;
  } else if (path.startsWith("/config/automation")) {
    context.kind = "automation";
  } else if (path.startsWith("/config/script")) {
    context.kind = "script";
  } else if (path.startsWith("/config/helpers")) {
    context.kind = "template";
  } else if (
    // The tools moved from their own page into the settings.
    path.startsWith("/config/tools") ||
    path.startsWith("/developer-tools")
  ) {
    context.kind = "tools";
  } else if (!path.startsWith("/config/")) {
    context.kind = "dashboard";
  }

  // Up through the shadow roots: each element sits in the one of the
  // element around it. A field of a form is a `ha-selector` with its name;
  // one inside another, like the choice of the `for` of a trigger, is part
  // of the outer one, so the outermost decides.
  let field: unknown;
  let node: Node | null = editor;
  for (let depth = 0; node && depth < MOST_ANCESTORS; depth++) {
    if (node instanceof Element && node.localName === "ha-selector") {
      field = (node as Element & { name?: unknown }).name;
    }
    const host = node instanceof Element ? ROLES[node.localName] : undefined;
    if (host) {
      // An editor straight in the element, without a form, is its template.
      if (field === undefined || field === host.field) {
        context.role = host.role;
      }
      break;
    }
    node = node instanceof ShadowRoot ? node.host : node.parentNode;
  }

  return context;
}

/**
 * Asks Home Assistant what is wrong with the text. Never rejects.
 * `NOT_LOADED` while Spook reloads: nothing to say yet, ask again later.
 */
export async function askChecks(
  hass: HomeAssistant,
  text: string,
  yaml: boolean,
  context: TemplateCheckContext,
): Promise<TemplateCheckFinding[] | typeof NOT_LOADED> {
  if (commandMissing) {
    return [];
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      checkTemplate(hass, text, yaml ? "yaml" : "jinja2", context),
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => resolve(undefined), ANSWER_TIMEOUT_IN_MS);
      }),
    ]);
    return Array.isArray(answer?.findings) ? answer.findings : [];
  } catch (error) {
    if (isNotLoaded(error)) {
      return NOT_LOADED;
    }
    if ((error as { code?: string } | undefined)?.code === "unknown_command") {
      commandMissing = true;
    }
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * The findings that can be shown, each with its message. One that points
 * past the text, or has no string yet, is left out.
 */
export function checkMessages(
  findings: TemplateCheckFinding[],
  length: number,
  localize: LocalizeFunc,
  stringKey: (key: string) => string,
): (TemplateCheckFinding & { message: string })[] {
  return findings.flatMap((finding) => {
    const message = localize(
      stringKey(`check.${finding.key}`),
      finding.placeholders,
    );
    const placed =
      Number.isInteger(finding.from) &&
      Number.isInteger(finding.to) &&
      finding.from >= 0 &&
      finding.from <= finding.to &&
      finding.to <= length;
    return message && placed ? [{ ...finding, message }] : [];
  });
}

/** Only for the tests: forget that the command was missing. */
export function resetChecks(): void {
  commandMissing = false;
}
