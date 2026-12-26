import type { SavedPlace } from "../../connection/handoff.ts";
import type { Remote } from "../../connection/session.ts";
import { registerConfiguration } from "../configuration/configuration-editor.ts";
import { registerConfigurationFolders } from "../configuration-folder/register.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import type { HomeFollower } from "../live-home.ts";
import { showSaved } from "../navigation/saved-place.ts";
import type { registerChecks } from "./checks.ts";
import type { Shared } from "./shared.ts";
import type { registerTargets } from "./targets.ts";
import type { registerTemplates } from "./templates.ts";
import type { registerYaml } from "./yaml.ts";

type Groups = {
  targets: ReturnType<typeof registerTargets>;
  checks: ReturnType<typeof registerChecks>;
  yaml: ReturnType<typeof registerYaml>;
  templates: ReturnType<typeof registerTemplates>;
};

// The configuration files, on this computer or in the home itself, and what
// Home Assistant opens here.
export function registerConfigurationFiles(
  {
    context,
    home: { current },
    projects,
    linked,
    relinked,
    filesChanged,
    opening: { openReference },
    contextKeys,
    handoff,
    startup,
    select,
    connectLinked,
  }: Shared,
  { targets, checks, yaml, templates }: Groups,
) {
  const files = registerConfiguration(context, projects, {
    onChange() {
      yaml.yaml.refreshFileTemplates();
      filesChanged.fire();
    },
    async onRefresh() {
      // Another file can follow from an edit. The one that is typed in moves
      // its names along by itself, so they wait for a pause.
      targets.names.refresh();
      await linked.refreshStatus();
      contextKeys.updateTemplate();
      await checks.fileValidation.refresh();
    },
    onConfigurationCreated: linked.configurationCreated,
    live: linked.resolve,
    current,
  });
  relinked.event(files.recheck);

  // The person typing selected Open in VS Code in Home Assistant.
  async function openSaved(
    remote: Remote,
    ref: DocumentRef,
    key: string,
    place?: SavedPlace,
  ) {
    const doc = await openReference(remote, ref, { key, reveal: false });
    if (doc) await showSaved(doc, place);
  }
  const updateHandoff = handoff?.(
    context,
    current,
    openSaved,
    templates.scratchpad.openText,
    { startup, connect: select },
  );

  const folders = registerConfigurationFolders(
    context,
    current,
    startup,
    connectLinked,
    files.onFilesChanged,
  );
  projects.readHomesWith(folders.home);

  const follower: HomeFollower = {
    changeHome({ remote, away, data }) {
      updateHandoff?.(remote);
      folders.update(remote, away);
      linked.changeHome(data);
      files.recheck();
    },
  };

  return { follower, folders };
}
