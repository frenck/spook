/**
 * The sidebar page's data: Home Assistant's sidebar items, and Spook's
 * shortcuts.
 *
 * The items need nothing of Spook. They are `hass.panels`, which Home
 * Assistant keeps up to date by itself, and `frontend/update_panel` changes
 * them: Home Assistant's own command, the one its screen for dashboards
 * uses. What it changes is for everybody, not for one user.
 *
 * The shortcuts are Spook's, asked with `spook/sidebar_shortcuts/list`.
 * Every change answers with all of them, so it shows at once. One made
 * elsewhere, by an assistant or in another tab, is a panel too: Home
 * Assistant sends new `hass.panels` for it, and they are asked again. One
 * out of the sidebar has no panel, so Spook tells Home Assistant to send
 * them all the same.
 */
import {
  fetchSpookSidebarShortcuts,
  type SpookSidebarShortcut,
} from "@spook/shared/websocket/sidebar-shortcuts-list";
import {
  createSpookSidebarShortcut,
  type SpookSidebarShortcutFields,
} from "@spook/shared/websocket/sidebar-shortcuts-create";
import { deleteSpookSidebarShortcut } from "@spook/shared/websocket/sidebar-shortcuts-delete";
import { updateSpookSidebarShortcut } from "@spook/shared/websocket/sidebar-shortcuts-update";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useHass } from "../hass";
import { sidebarItems } from "../sidebar";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

/**
 * What `frontend/update_panel` takes. Null puts that part back to what the
 * panel came with; a part left out stays as it is.
 */
export interface SidebarItemChanges {
  title?: string | null;
  icon?: string | null;
  require_admin?: boolean | null;
  show_in_sidebar?: boolean | null;
}

/** Every part back to what the panel came with. */
export const RESET_ITEM: Required<SidebarItemChanges> = {
  title: null,
  icon: null,
  require_admin: null,
  show_in_sidebar: null,
};

export const useSidebar = () => {
  const hass = useHass();
  const shortcuts = shallowRef<SpookSidebarShortcut[]>([]);
  const loaded = ref(false);
  const problem = ref<RulesProblem>();

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // Counts up for every ask and every change, so an answer that arrives
  // after a newer one is dropped.
  let generation = 0;

  const items = computed(() => sidebarItems(hass.value));

  const read = async () => {
    const current = ++generation;
    clearTimeout(retryTimer);
    retryTimer = undefined;

    try {
      const answer = await fetchSpookSidebarShortcuts(hass.value);
      if (current !== generation || stopped) {
        return;
      }
      shortcuts.value = answer.shortcuts;
      problem.value = undefined;
    } catch (error) {
      if (current !== generation || stopped) {
        return;
      }
      problem.value = problemOf(error);
      // Spook on its way, like while it reloads: asked again in a moment.
      if (problem.value !== "failed") {
        retryTimer = setTimeout(() => void read(), RETRY_AFTER);
      }
    } finally {
      if (current === generation && !stopped) {
        loaded.value = true;
      }
    }
  };

  /**
   * Shows what a change answered. A read under way is older: dropped, and
   * so is the problem of one before it, since Spook just answered.
   */
  const take = (answer: { shortcuts: SpookSidebarShortcut[] }) => {
    if (stopped) {
      return;
    }
    ++generation;
    shortcuts.value = answer.shortcuts;
    problem.value = undefined;
  };

  const createShortcut = async (fields: SpookSidebarShortcutFields) =>
    take(await createSpookSidebarShortcut(hass.value, fields));

  const updateShortcut = async (
    shortcutId: string,
    fields: Partial<SpookSidebarShortcutFields>,
  ) => take(await updateSpookSidebarShortcut(hass.value, shortcutId, fields));

  const deleteShortcut = async (shortcutId: string) =>
    take(await deleteSpookSidebarShortcut(hass.value, shortcutId));

  /**
   * Changes one of Home Assistant's sidebar items. Home Assistant tells
   * every open frontend, this panel's `hass` too, so there is nothing to
   * read back.
   */
  const updateItem = (urlPath: string, changes: SidebarItemChanges) =>
    hass.value.callWS<null>({
      type: "frontend/update_panel",
      url_path: urlPath,
      ...changes,
    });

  void read();

  // Home Assistant sends new panels when one comes, goes or changes, and
  // after the connection is back. A shortcut is a panel, so that is when
  // one may have been made, changed or removed somewhere else. Any other
  // `hass` keeps the same panels, and asks nothing.
  watch(
    () => hass.value.panels,
    () => void read(),
  );

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
  });

  return {
    items,
    shortcuts,
    loaded,
    problem,
    createShortcut,
    updateShortcut,
    deleteShortcut,
    updateItem,
  };
};
