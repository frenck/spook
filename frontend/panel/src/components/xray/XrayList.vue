<script setup lang="ts">
/**
 * The home as a list: floors, areas and devices, as a tree in words. The
 * same home as the picture, for a screen reader, a phone, or anyone who
 * would rather read.
 *
 * A tree the way the ARIA Authoring Practices draw one: one row takes Tab,
 * arrow keys walk the rest. Which branches are open, and which row has
 * focus, is kept by key, so both survive the home changing underneath.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, nextTick, provide, ref, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { Home } from "../../xray";
import { focusPath } from "../../xray-focus";
import {
  isBranch,
  listHome,
  nameOf,
  visibleRows,
  walk,
  type ListBranch,
  type ListNode,
} from "../../xray-list";
import SpookGhost from "../SpookGhost.vue";
import XrayListItem from "./XrayListItem.vue";
import { LIST, type ListContext } from "./xray-list-context";

const props = defineProps<{ home: Home; overview: XrayOverview }>();
const t = useStrings();
const hass = useHass();
const router = useRouter();

const tree = computed(() => listHome(props.home, props.overview));

// The floors start open, so the areas show; everything else starts closed.
// What someone opened or closed is kept as a flip of that, so a floor that
// is new starts open too.
const flipped = ref(new Set<string>());
const unfolded = ref(new Set<string>());

const opensByDefault = (node: ListBranch) =>
  node.kind === "floor" || node.kind === "loose";

const isOpen = (node: ListBranch) =>
  opensByDefault(node) !== flipped.value.has(node.key);

const rows = computed(() => visibleRows(tree.value, isOpen, unfolded.value));
const rowOf = (key: string) => rows.value.find((row) => row.node.key === key);

// The row that takes Tab. When it goes, like a device that was removed, or
// a branch that closed over it, the branch it was in takes over.
const active = ref<string>();
const activeParent = ref<string>();
const focusable = computed(() => {
  if (active.value && rowOf(active.value)) {
    return active.value;
  }
  if (activeParent.value && rowOf(activeParent.value)) {
    return activeParent.value;
  }
  return rows.value[0]?.node.key;
});

const treeElement = useTemplateRef<HTMLElement>("tree");
const elementOf = (key: string) =>
  treeElement.value?.querySelector<HTMLElement>(
    `[data-key="${CSS.escape(key)}"]`,
  );

const focus = async (key: string) => {
  active.value = key;
  activeParent.value = rowOf(key)?.parent;
  await nextTick();
  elementOf(key)?.focus();
};

const setOpen = (key: string, open: boolean) => {
  const node = rowOf(key)?.node;
  if (!node || !isBranch(node) || isOpen(node) === open) {
    return;
  }
  const next = new Set(flipped.value);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  flipped.value = next;
};

const activate = (key: string) => {
  const node = rowOf(key)?.node;
  if (!node) {
    return;
  }

  switch (node.kind) {
    case "area":
      void router.push(`/xray/area/${encodeURIComponent(node.id)}`);
      return;
    case "device":
      // Its walk, which keeps the way back to this list and has its page
      // in Home Assistant one select away.
      void router.push({ path: focusPath(node.id), query: { view: "list" } });
      return;
    case "more": {
      unfolded.value = new Set(unfolded.value).add(node.key);
      // The first of the devices that unfolded takes the place of the row.
      const [first] = node.devices;
      if (first) {
        void focus(first.key);
      }
      return;
    }
    default:
      setOpen(key, !isOpen(node));
  }
};

const name = (node: ListNode) => nameOf(node, t);

const onKeydown = (event: KeyboardEvent) => {
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return;
  }
  const from = (event.target as HTMLElement).closest<HTMLElement>(
    "[role=treeitem]",
  )?.dataset.key;
  if (!from) {
    return;
  }

  const step = walk(rows.value, from, event.key, name);
  if (!step) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();

  if ("focus" in step) {
    void focus(step.focus);
  } else if ("open" in step) {
    setOpen(step.open, true);
  } else if ("close" in step) {
    setOpen(step.close, false);
  } else if ("activate" in step) {
    activate(step.activate);
  } else {
    for (const key of step.openAll) {
      setOpen(key, true);
    }
  }
};

// Focus in the tree stays in the tree when the home changes. A row that
// had it and went takes it to the row that takes Tab now. Leaving the tree
// on purpose is leaving: a later change pulls nothing back.
let focusInside = false;
const onFocusin = (event: FocusEvent) => {
  focusInside = true;
  const key = (event.target as HTMLElement).dataset.key;
  if (key) {
    active.value = key;
    activeParent.value = rowOf(key)?.parent;
  }
};
const onFocusout = (event: FocusEvent) => {
  const left = event.target as HTMLElement;
  setTimeout(() => {
    if (left.isConnected) {
      focusInside =
        treeElement.value?.contains(document.activeElement) ?? false;
    }
  });
};

watch(
  rows,
  () => {
    const key = focusable.value;
    if (
      !focusInside ||
      !key ||
      treeElement.value?.contains(document.activeElement)
    ) {
      return;
    }
    elementOf(key)?.focus();
  },
  { flush: "post" },
);

const list = (names: string[]) =>
  new Intl.ListFormat(hass.value.language || "en", {
    type: "conjunction",
  }).format(names);

const number = computed(
  () => new Intl.NumberFormat(hass.value.language || "en"),
);

provide(LIST, {
  isOpen,
  unfolded,
  focusable,
  setOpen,
  activate,
  focus,
  list,
  format: (count: number) => number.value.format(count),
} satisfies ListContext);

/** On a phone, the home in one line, before the tree. */
const summary = computed(() =>
  [
    t("xray.list.summary", {
      devices: props.home.counts.devices,
      areas: props.home.counts.areas,
    }),
    props.home.unreachable.length > 0 &&
      `${t("xray.side.unreachable", { count: props.home.unreachable.length })}.`,
    props.home.low.length > 0 &&
      `${t("xray.side.low", { count: props.home.low.length })}.`,
    props.home.noRoom.length > 0 &&
      `${t("xray.side.no_room", { count: props.home.noRoom.length })}.`,
  ]
    .filter(Boolean)
    .join(" "),
);
</script>

<template>
  <div
    class="xray-list mx-auto w-full max-w-300 px-3 pt-4 pb-14 sm:px-8 sm:pt-6"
  >
    <!--
      The bar on a row of its own, where the other lists have it, so it does
      not jump when you switch lens. Beside it, the intro got what the bar
      left over: a word or two a line. What it says keeps a width you read.
    -->
    <div class="mb-4 flex flex-col gap-3 sm:mb-5 sm:gap-4">
      <slot name="views" />
      <div class="flex max-w-230 items-center gap-4 max-sm:hidden">
        <SpookGhost
          :light="!hass.themes.darkMode"
          mood="waving"
          :size="44"
          class="shrink-0"
        />
        <p class="text-[13.5px] leading-snug text-muted">
          <strong class="font-semibold text-highlighted">
            {{ t("xray.list.title") }}
          </strong>
          {{ t("xray.list.intro") }}
        </p>
      </div>
      <p class="px-1 text-[12.5px] leading-snug text-muted sm:hidden">
        {{ summary }}
      </p>
    </div>

    <ul
      ref="tree"
      role="tree"
      class="flex max-w-230 flex-col"
      :aria-label="t('xray.list.label')"
      data-xray-list
      @keydown="onKeydown"
      @focusin="onFocusin"
      @focusout="onFocusout"
    >
      <XrayListItem
        v-for="(node, index) in tree"
        :key="node.key"
        :node="node"
        :level="1"
        :position="index + 1"
        :set-size="tree.length"
      />
    </ul>

    <p
      v-if="home.counts.services > 0"
      class="mt-5 max-w-230 border-t border-default px-1 pt-4 text-[12px] text-dimmed"
      data-xray-services
    >
      {{ t("xray.side.services_text", { count: home.counts.services }) }}
    </p>
  </div>
</template>
