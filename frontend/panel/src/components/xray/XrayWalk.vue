<script setup lang="ts">
/**
 * The walk: only the rooms on the way home, one card each, the picked thing
 * on the right and Home Assistant's side on the left. A badge between two
 * cards says how they link. On a phone the row is a stack, the picked thing
 * on top and home at the bottom.
 *
 * An ordered list in the order a screen reader hears it, from the picked
 * thing home, each card with its sentences. The picture only turns the row
 * around.
 */
import { keptQuery } from "../../composables/xray-lens";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { focusPath, type FocusRead, type FocusStop } from "../../xray-focus";
import {
  stopSentence,
  stopWords,
  type FocusNames,
} from "../../xray-focus-words";
import XrayFocusTile from "./XrayFocusTile.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  read: FocusRead;
  names: FocusNames;
  /** Writes a moment the way the person looking reads it. */
  when: (at: string) => string;
}>();
const t = useStrings();
const route = useRoute();

const picked = computed(() => props.read.stops[0]);

/** The index of a stop in the whole walk, for its sentence. */
const indexOf = (stop: FocusStop) => props.read.stops.indexOf(stop);

const sentence = (stop: FocusStop) =>
  stopSentence(props.read.stops, indexOf(stop), props.names, t);

/** Another walk, in the view the person came from. */
const toFocus = (id: string) => ({
  path: focusPath(id),
  query: keptQuery(route.query),
});

/** What the badge between a stop and the one before it says. */
const badgeOf = (stop: FocusStop): string =>
  stop.via === "part_of"
    ? t("xray.focus.link.part_of")
    : (stop.over ?? t("xray.focus.link.through"));

const words = (stop: FocusStop) => stopWords(stop, props.when, t);

const beyondIntegration = computed(() => {
  const twin = props.read.beyond?.twin;
  return twin?.integration_name ?? twin?.integration ?? "";
});

const hub = computed(
  () => props.read.stops[props.read.stops.length - 1] ?? picked.value,
);
</script>

<template>
  <ol
    v-if="picked"
    class="xray-walk"
    :aria-label="t('xray.focus.walk.label', { device: picked.name })"
    data-xray-walk
  >
    <li
      v-for="(card, index) in read.walk"
      :key="`${index}-${card.area ?? ''}`"
      class="xray-walk-step"
      data-xray-walk-card
    >
      <span v-if="index > 0" class="xray-walk-link" aria-hidden="true">
        <span class="xray-walk-badge">
          <UIcon name="i-mdi-arrow-left" class="size-3.5 max-md:hidden" />
          <UIcon name="i-mdi-arrow-down" class="size-3.5 md:hidden" />
          <span>{{ badgeOf(card.stops[0]!) }}</span>
        </span>
      </span>

      <section
        class="xray-walk-card"
        :data-picked="index === 0 || undefined"
        :data-no-room="card.area === null || undefined"
      >
        <header class="xray-walk-head" aria-hidden="true">
          <XrayIcon
            :name="
              card.area === null
                ? 'i-mdi-help-circle-outline'
                : areaIcon(names.iconOf(card.area))
            "
            class="size-4.5 shrink-0 text-(--xray-muted)"
          />
          <span
            class="min-w-0 font-semibold break-words text-(--xray-highlighted)"
          >
            {{ names.area(card.area) }}
          </span>
          <span
            v-if="names.floorOf(card.area)"
            class="ms-auto text-[12px] text-(--xray-dimmed)"
          >
            {{ names.floorOf(card.area) }}
          </span>
        </header>

        <p v-for="stop in card.stops" :key="`said-${stop.id}`" class="sr-only">
          {{ sentence(stop) }}
        </p>

        <div class="xray-walk-tiles">
          <template v-for="(stop, inCard) in card.stops" :key="stop.id">
            <span v-if="inCard > 0" class="xray-walk-badge" aria-hidden="true">
              <UIcon name="i-mdi-arrow-left" class="size-3.5 max-md:hidden" />
              <UIcon name="i-mdi-arrow-down" class="size-3.5 md:hidden" />
              <span>{{ badgeOf(stop) }}</span>
            </span>
            <XrayFocusTile
              :stop="stop"
              :sub="words(stop).sub"
              :label="words(stop).label"
              :to="indexOf(stop) === 0 ? undefined : toFocus(stop.id)"
              :picked="indexOf(stop) === 0"
            />
          </template>
        </div>
      </section>
    </li>

    <li v-if="read.beyond" class="xray-walk-step" data-xray-walk-beyond>
      <span class="xray-walk-link" aria-hidden="true">
        <span class="xray-walk-badge" data-kind="beyond">
          <UIcon name="i-mdi-arrow-left" class="size-3.5 max-md:hidden" />
          <UIcon name="i-mdi-arrow-down" class="size-3.5 md:hidden" />
          <span>{{ beyondIntegration }}</span>
        </span>
      </span>
      <section class="xray-walk-card" data-kind="beyond">
        <header class="xray-walk-head">
          <UIcon
            name="i-mdi-swap-horizontal"
            class="size-4.5 shrink-0 text-(--xray-muted)"
          />
          <span class="font-semibold text-(--xray-highlighted)">
            {{ t("xray.focus.beyond.title") }}
          </span>
        </header>
        <p class="text-[12.5px] leading-snug text-(--xray-muted)">
          {{
            read.beyond.stops.length > 0
              ? t("xray.focus.beyond.text", {
                  device: hub!.name,
                  integration: beyondIntegration,
                })
              : t("xray.focus.beyond.text_end", {
                  device: hub!.name,
                  integration: beyondIntegration,
                })
          }}
        </p>
        <ul
          v-if="read.beyond.stops.length > 0"
          class="mt-2 flex flex-col gap-1"
        >
          <li v-for="stop in read.beyond.stops" :key="stop.id">
            <RouterLink
              :to="toFocus(stop.id)"
              class="xray-walk-further"
              :data-mark="stop.mark"
            >
              <UIcon
                v-if="stop.mark === 'unreachable'"
                name="i-mdi-lan-disconnect"
                class="size-4 shrink-0 text-(--xray-bad)"
              />
              <UIcon
                v-else
                name="i-mdi-arrow-left"
                class="size-4 shrink-0 text-(--xray-dimmed)"
              />
              <span class="min-w-0">
                <strong class="block font-semibold break-words">
                  {{ stop.name }}
                </strong>
                <span class="block text-(--xray-dimmed)">
                  {{
                    [names.area(stop.area), words(stop).sub]
                      .filter(Boolean)
                      .join(" · ")
                  }}
                </span>
              </span>
            </RouterLink>
          </li>
        </ul>
      </section>
    </li>

    <li v-else class="xray-walk-step" data-xray-walk-home>
      <span class="xray-walk-link" aria-hidden="true" />
      <div class="xray-walk-home">
        <span class="xray-walk-home-mark" aria-hidden="true">
          <UIcon name="i-mdi-home-assistant" class="size-5" />
        </span>
        <span class="sr-only">
          {{ t("xray.focus.walk.home", { device: hub!.name }) }}
        </span>
        <span aria-hidden="true">{{ t("xray.focus.walk.home_short") }}</span>
      </div>
    </li>
  </ol>
</template>
