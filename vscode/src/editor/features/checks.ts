import type { lineEnds } from "../live/line-ends.ts";
import { registerLiveEditor } from "../live/live-editor.ts";
import type { HomeFollower } from "../live-home.ts";
import { registerFileValidation } from "../validation/file-validation.ts";
import { registerValidation } from "../validation/validation-editor.ts";
import type { Shared } from "./shared.ts";

// What the home says about the YAML: whether it is valid, and how it is now.
export function registerChecks(
  {
    context,
    home: { current, dataFor },
    files: { lookup },
    linked,
    relinked,
    filesChanged,
  }: Shared,
  ends: ReturnType<typeof lineEnds>,
) {
  const live = registerLiveEditor(context, lookup, linked.resolve, ends);
  const fileValidation = registerFileValidation(
    context,
    current,
    linked.resolve,
  );
  const validation = registerValidation(context, lookup, current, dataFor);

  relinked.event(() => {
    fileValidation.reset();
    live.stopFiles();
  });
  filesChanged.event(live.refreshFiles);

  const follower: HomeFollower = {
    changeHome() {
      validation.refresh();
      fileValidation.reset();
    },
    homeChanged: ({ remote, away }) => live.changeHome(remote, !!away),
    homeStarted() {
      validation.refreshScriptNotes();
      live.homeStarted();
    },
    saved(script) {
      if (script) validation.refreshScriptNotes();
    },
  };

  return { follower, live, fileValidation, validation };
}
