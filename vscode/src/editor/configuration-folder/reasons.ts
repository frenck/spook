import { FileSystemError, type Uri } from "vscode";

import { t } from "../../i18n.ts";
import { nameOf } from "./listings.ts";
import type { Refused } from "./protocol.ts";

// Why the home keeps something closed, for the person looking at it.
export function closedReason(why: string | undefined) {
  switch (why) {
    case "settings":
      return t(
        "Closed: Home Assistant keeps its own settings and sign-ins here.",
      );
    case "database":
      return t("Closed: this is the database of Home Assistant.");
    case "backup":
      return t("Closed: a backup has a copy of everything, sign-ins included.");
    case "keys":
      return t("Closed: an integration keeps a sign-in or a key here.");
    case "outside":
      return t("Closed: this link leads out of the configuration folder.");
    case "broken":
      return t("Closed: this link leads nowhere.");
    case "second_name":
      return t(
        "Closed: this file has another name on the disk, and Spook cannot tell where.",
      );
    case "special":
      return t("Closed: this is not a file or a folder.");
    case "name":
      return t("Closed: this name cannot be shown as text.");
    default:
      return t("Closed: this stays on the home.");
  }
}

export function reasonText({ reason, why }: Refused, home: string) {
  switch (reason) {
    case "busy":
      return t("{0} is busy with other files. Try again in a moment.", home);
    case "changed":
    case "gone":
      return t(
        "This file changed on {0} in the meantime, so nothing was changed there. Look at how it is now and try again.",
        home,
      );
    case "closed":
      return closedReason(why);
    case "denied":
      return t("Home Assistant on {0} has no permission for this.", home);
    case "exists":
      return t("There is something with this name on {0} already.", home);
    case "holds_closed":
      return t(
        "Something in this folder stays closed, so the folder cannot be moved, copied or deleted.",
      );
    case "inside_itself":
      return t("A folder cannot go into itself.");
    case "name":
      return t("{0} cannot use this name.", home);
    case "not_empty":
      return t("This folder is not empty.");
    case "no_space":
      return t("There is not enough space left on {0}.", home);
    case "other_disk":
      return t(
        "Part of this is on another disk, like a network share. Do this on the home itself.",
      );
    case "too_large":
      return t(
        "This is too large to do from here. One file can be up to 256 MB, one copy up to 20,000 files.",
      );
    default:
      return t("{0} could not read or write its disk.", home);
  }
}

// The same refusal, the way VS Code reads errors of a file system.
export function fileError(refused: Refused, home: string, uri: Uri) {
  switch (refused.reason) {
    case "missing":
      return FileSystemError.FileNotFound(uri);
    case "not_a_file":
      return FileSystemError.FileIsADirectory(uri);
    case "not_a_folder":
      return FileSystemError.FileNotADirectory(uri);
    case "exists":
      return FileSystemError.FileExists(reasonText(refused, home));
    case "busy":
      return FileSystemError.Unavailable(reasonText(refused, home));
    default:
      return FileSystemError.NoPermissions(reasonText(refused, home));
  }
}

export const unsavedText = (path: string) =>
  FileSystemError.NoPermissions(
    t(
      "{0} has unsaved changes in an editor, so nothing was replaced or deleted. Save or revert those first, and try again.",
      nameOf(path),
    ),
  );

export const changedMeanwhile = (home: string) =>
  FileSystemError.NoPermissions(
    t(
      "This file changed on {0} after you opened it, so nothing was written.",
      home,
    ),
  );

export const notSeen = (path: string, home: string) =>
  FileSystemError.NoPermissions(
    t(
      "Spook cannot tell whether you have seen what {0} is now on {1}, so nothing was deleted. Look at it and try again.",
      path,
      home,
    ),
  );
