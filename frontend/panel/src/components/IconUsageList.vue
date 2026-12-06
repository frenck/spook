<script setup lang="ts">
/**
 * The places an icon is used in, each with a way there: the dashboard's
 * view in edit mode, the settings of an entity, the automation, the
 * Sidebar page of this panel. Only shows, never changes any of them.
 */
import type { IconUsage } from "@spook/shared/websocket/icons-usages";
import { useStrings } from "../composables/strings";
import {
  navigateInHomeAssistant,
  openEntitySettingsInHomeAssistant,
  useHass,
} from "../hass";
import { ICON_USAGE_ICONS, usageName, wayToUsage } from "../icon-usages";

defineProps<{
  usages: IconUsage[];
}>();

const t = useStrings();
const hass = useHass();

const isPlainClick = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

const open = (event: MouseEvent, usage: IconUsage) => {
  const way = wayToUsage(usage);
  // A click with a modifier is somebody opening a new tab: leave it be.
  if (!way || "panel" in way || !isPlainClick(event)) {
    return;
  }

  const opened =
    "entity" in way
      ? openEntitySettingsInHomeAssistant(way.entity)
      : navigateInHomeAssistant(way.path);
  if (opened) {
    event.preventDefault();
  }
};

const linkOf = (usage: IconUsage) => {
  const way = wayToUsage(usage);
  if (!way) {
    return {};
  }
  return "panel" in way
    ? { to: way.panel }
    : { href: way.path, external: true };
};
</script>

<template>
  <ul class="divide-y divide-muted rounded-lg border border-default">
    <li
      v-for="(usage, index) in usages"
      :key="`${usage.kind}:${usage.id}:${usage.where ?? ''}:${index}`"
      class="flex items-start gap-3 px-3 py-2"
      :data-usage="usage.kind"
    >
      <UIcon
        :name="ICON_USAGE_ICONS[usage.kind]"
        class="mt-0.5 size-5 shrink-0 text-muted"
      />
      <div class="min-w-0 flex-1">
        <p class="text-sm break-words text-highlighted">
          {{ usageName(hass, usage) }}
        </p>
        <p class="text-xs break-words text-muted">
          {{ t(`icons_page.usages.kinds.${usage.kind}`) }}
          <template v-if="usage.kind === 'dashboard' && usage.where">
            · {{ t("icons_page.usages.view", { view: usage.where }) }}
          </template>
          <template v-else-if="usage.where">· {{ usage.where }}</template>
          <template v-if="usage.as">
            ·
            <span class="font-mono" data-as>{{
              t("icons_page.usages.as", { icon: usage.as })
            }}</span>
          </template>
        </p>
      </div>
      <UButton
        v-if="linkOf(usage).to || linkOf(usage).href"
        v-bind="linkOf(usage)"
        size="xs"
        color="neutral"
        variant="ghost"
        trailing-icon="i-mdi-arrow-top-right"
        :aria-label="
          t('icons_page.usages.open_named', { name: usageName(hass, usage) })
        "
        data-open
        @click="(event: MouseEvent) => open(event, usage)"
      >
        {{ t("icons_page.usages.open") }}
      </UButton>
    </li>
  </ul>
</template>
