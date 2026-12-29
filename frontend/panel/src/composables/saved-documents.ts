/**
 * Which things on a page VS Code can open, for the pages that offer Open in
 * VS Code: automations and scripts made in Home Assistant's own editor, and
 * the dashboards it stores.
 *
 * Spook says which, in one question for the whole page. Only for an
 * administrator, only while Spook helps in the code editor of this user
 * (that switch hides the same button there), and only while the home takes
 * VS Code from somewhere.
 */
import { codeEditorOn } from "@spook/shared/user-data";
import {
  fetchSpookSavedDocuments,
  type SpookSavedDocument,
} from "@spook/shared/websocket/editor-saved-documents";
import { computed, onScopeDispose, shallowRef, watch } from "vue";
import { useHass } from "../hass";
import { useSpookSettings } from "./settings";
import { useSpookUserData } from "./user-data";

/** `ids` are entity IDs and paths of dashboards; the rest is left out. */
export const useSavedDocuments = (ids: () => readonly string[]) => {
  const hass = useHass();
  const { data: userData } = useSpookUserData();
  const { settings } = useSpookSettings();

  const documents = shallowRef<
    Readonly<Record<string, SpookSavedDocument | undefined>>
  >({});
  const offered = computed(
    () =>
      hass.value.user?.is_admin === true &&
      userData.value !== undefined &&
      codeEditorOn(userData.value) &&
      settings.value?.vscode_access !== "nowhere",
  );

  // Findings come and go while a page is open. Only a thing not asked about
  // yet is a reason to ask again.
  let asked = new Set<string>();
  // Counts up for every ask, so a late answer to an older one is dropped.
  let generation = 0;
  let stopped = false;

  watch(
    [offered, ids],
    async ([mayAsk, wanted]) => {
      if (!mayAsk) {
        // Once it is offered again, what was asked before is asked again.
        asked = new Set();
        return;
      }
      if (wanted.every((id) => asked.has(id))) {
        return;
      }

      const current = ++generation;
      asked = new Set(wanted);
      try {
        const answer = await fetchSpookSavedDocuments(hass.value, [...asked]);
        if (current === generation && !stopped) {
          documents.value = answer.documents;
        }
      } catch {
        // No button then: the page works without. A next change asks again.
        if (current === generation) {
          asked = new Set();
        }
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    stopped = true;
  });

  /** What VS Code can open for this thing, if it can. */
  const documentOf = (id: string): SpookSavedDocument | undefined =>
    offered.value ? documents.value[id] : undefined;

  return { documentOf };
};
