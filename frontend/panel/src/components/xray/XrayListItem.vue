<script setup lang="ts">
/**
 * One row of X-ray's list, and the rows under it while it is open: a floor,
 * an area, a device, or the quiet devices of a long room, folded.
 *
 * A row says it all in its name: what it is, and in a sentence what needs
 * saying. The badges on the right say the same for the eye, with an icon
 * and a word or a number, never a colour alone.
 */
import { computed, inject } from "vue";
import { areaIcon, AREA_ICON_FALLBACK } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import {
  childrenOf,
  floorIcon,
  isBranch,
  labelOf,
  nameOf,
  sentenceOf,
  type ListCounts,
  type ListNode,
} from "../../xray-list";
import { LIST } from "./xray-list-context";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  node: ListNode;
  level: number;
  position: number;
  setSize: number;
}>();
const t = useStrings();
const list = inject(LIST)!;

const branch = computed(() => isBranch(props.node));
const open = computed(() =>
  isBranch(props.node) ? list.isOpen(props.node) : undefined,
);
const children = computed(() =>
  open.value ? childrenOf(props.node, list.unfolded.value) : [],
);

const name = computed(() => nameOf(props.node, t));
const sentence = computed(() => sentenceOf(props.node, t, list.list));
const label = computed(() => labelOf(props.node, t, list.list));

const icon = computed((): string | undefined => {
  const node = props.node;
  switch (node.kind) {
    case "floor": {
      const own = areaIcon(node.icon);
      return floorIcon(
        node.level,
        own === AREA_ICON_FALLBACK ? undefined : own,
      );
    }
    case "area":
      return areaIcon(node.icon);
    case "loose":
    case "no_room":
      return "i-mdi-help-circle-outline";
    default:
      return undefined;
  }
});

interface Badge {
  key: string;
  tone: "bad" | "warn" | "plain" | "hub";
  icon: string;
  text: string;
}

const counted = (counts: ListCounts): Badge[] =>
  [
    counts.unreachable > 0 && {
      key: "unreachable",
      tone: "bad" as const,
      icon: "i-mdi-lan-disconnect",
      text: list.format(counts.unreachable),
    },
    counts.low > 0 && {
      key: "low",
      tone: "warn" as const,
      icon: "i-mdi-battery-alert-variant-outline",
      text: list.format(counts.low),
    },
    counts.off > 0 && {
      key: "off",
      tone: "plain" as const,
      icon: "i-mdi-power-plug-off-outline",
      text: list.format(counts.off),
    },
  ].filter((badge) => badge !== false);

const badges = computed((): Badge[] => {
  const node = props.node;
  if (isBranch(node)) {
    return counted(node.counts);
  }
  if (node.kind !== "device") {
    return [];
  }

  const said: Badge[] = [];
  if (node.through) {
    said.push({
      key: "hub",
      tone: "hub",
      icon: "i-mdi-access-point",
      text: list.format(node.through.count),
    });
  }
  if (node.mark === "unreachable") {
    said.push({
      key: "unreachable",
      tone: "bad",
      icon: "i-mdi-lan-disconnect",
      text: t("xray.list.badge.unreachable"),
    });
  } else if (node.mark === "low") {
    said.push({
      key: "low",
      tone: "warn",
      icon: "i-mdi-battery-alert-variant-outline",
      text:
        node.battery === null
          ? t("xray.list.badge.low")
          : t("xray.list.badge.level", { level: node.battery }),
    });
  } else if (node.mark === "off") {
    said.push({
      key: "off",
      tone: "plain",
      icon: "i-mdi-power-plug-off-outline",
      text: t("xray.list.badge.off"),
    });
  }
  if (node.seenBy.length > 0) {
    said.push({
      key: "twin",
      tone: "plain",
      icon: "i-mdi-content-duplicate",
      text: list.format(node.seenBy.length),
    });
  }
  return said;
});

/** How many devices are under a branch. */
const count = computed(() =>
  isBranch(props.node) ? props.node.counts.devices : undefined,
);

const select = () => {
  void list.focus(props.node.key);
  list.activate(props.node.key);
};

const toggle = () => {
  void list.focus(props.node.key);
  if (isBranch(props.node)) {
    list.setOpen(props.node.key, !open.value);
  }
};
</script>

<template>
  <li
    role="treeitem"
    class="xray-item"
    :data-kind="node.kind"
    :data-level="level"
    :style="{ '--level': level }"
    :data-key="node.key"
    :aria-label="label"
    :aria-level="level"
    :aria-setsize="setSize"
    :aria-posinset="position"
    :aria-expanded="open"
    :tabindex="list.focusable.value === node.key ? 0 : -1"
  >
    <div class="xray-row" @click.stop="select">
      <span
        v-if="branch"
        class="xray-chevron"
        aria-hidden="true"
        data-xray-toggle
        @click.stop="toggle"
      >
        <UIcon
          :name="open ? 'i-mdi-chevron-down' : 'i-mdi-chevron-right'"
          class="size-4.5"
        />
      </span>
      <span v-if="icon" class="xray-row-icon" aria-hidden="true">
        <XrayIcon :name="icon" />
      </span>
      <span
        v-else-if="node.kind === 'device'"
        class="xray-row-dot"
        :data-twin="node.seenBy.length > 0 || undefined"
        aria-hidden="true"
      >
        <span class="xray-square" :data-mark="node.mark" />
      </span>
      <span v-else class="xray-row-dot" aria-hidden="true">
        <span class="xray-square" data-mark="device" />
      </span>

      <span class="xray-row-words" aria-hidden="true">
        <span class="xray-row-name">{{ name }}</span>
        <span v-if="sentence" class="xray-row-sentence">{{ sentence }}</span>
      </span>

      <span class="xray-row-end" aria-hidden="true">
        <span
          v-if="(node.kind === 'floor' || node.kind === 'area') && node.outside"
          class="xray-tag"
          data-tone="plain"
          data-xray-list-outside
        >
          <UIcon name="i-mdi-tree-outline" class="size-3" />
          {{ t("xray.outside.title") }}
        </span>
        <span
          v-for="badge in badges"
          :key="badge.key"
          class="xray-tag"
          :data-tone="badge.tone"
          :data-badge="badge.key"
        >
          <UIcon :name="badge.icon" class="size-3" />
          {{ badge.text }}
        </span>
        <span v-if="count !== undefined" class="xray-row-count">
          {{ list.format(count) }}
        </span>
      </span>
    </div>

    <ul v-if="open" role="group">
      <XrayListItem
        v-for="(child, index) in children"
        :key="child.key"
        :node="child"
        :level="level + 1"
        :position="index + 1"
        :set-size="children.length"
      />
    </ul>
  </li>
</template>
