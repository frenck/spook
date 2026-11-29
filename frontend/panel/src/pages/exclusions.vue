<script setup lang="ts">
/**
 * Exclusions: what Spook's label is, and what carries it now. Putting the
 * label on something happens in Home Assistant's own label pickers, which
 * this links to. Taken off there, or put on, it shows up here by itself.
 */
import { computed } from "vue";
import ExclusionRow from "../components/ExclusionRow.vue";
import PanelCard from "../components/PanelCard.vue";
import SpookGhost from "../components/SpookGhost.vue";
import { useSpookExclusions } from "../composables/exclusions";
import { useStrings } from "../composables/strings";
import { groupExclusions, KIND_ICONS, LABELS_PATH } from "../exclusions";
import { navigateInHomeAssistant, useHass } from "../hass";

const hass = useHass();
const t = useStrings();
const { loaded, problem, exclusions, labelName } = useSpookExclusions();

const gone = computed(() => exclusions.value?.label_id === null);

const groups = computed(() =>
  exclusions.value ? groupExclusions(exclusions.value, hass.value) : [],
);

// A string with the label in it, split around where the name goes, so the
// name shows as the label it is.
const MARK = "\u0000";
const around = (key: string, placeholder: string): string[] =>
  t(key, { [placeholder]: MARK }).split(MARK);

const intro = computed(() => around("exclusions_page.intro", "label"));
const back = computed(() => around("exclusions_page.gone.back", "name"));

// The name Spook gives its label in this language. A label made again by
// the name it had gets the ID it had.
const defaultName = computed(() => t("exclusions.label.name"));

const manageLabels = (event: MouseEvent) => {
  // A click with a modifier is somebody opening a new tab: leave it be.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(LABELS_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`exclusions_page.problems.${problem}`)"
      data-problem
    />

    <template v-if="loaded && !problem">
      <PanelCard
        :title="t('exclusions_page.title')"
        icon="i-mdi-ghost-off-outline"
      >
        <template #aside>
          <UButton
            :href="LABELS_PATH"
            external
            size="xs"
            variant="soft"
            color="neutral"
            icon="i-mdi-label-outline"
            data-manage-labels
            @click="manageLabels"
          >
            {{ t("exclusions_page.manage_labels") }}
          </UButton>
        </template>

        <div class="flex flex-col gap-2 px-4 py-3.5 text-sm text-muted sm:px-5">
          <UAlert
            v-if="gone"
            color="warning"
            variant="soft"
            icon="i-mdi-label-off-outline"
            :title="t('exclusions_page.gone.title')"
            class="mb-1"
            data-gone
          >
            <template #description>
              <p>{{ t("exclusions_page.gone.text") }}</p>
              <p class="mt-1">
                {{ back[0]
                }}<span class="font-semibold text-highlighted">{{
                  defaultName
                }}</span
                >{{ back[1] }}
              </p>
            </template>
          </UAlert>

          <p v-if="gone">{{ t("exclusions_page.intro_gone") }}</p>
          <p v-else data-intro>
            {{ intro[0]
            }}<UBadge
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-mdi-ghost-off"
              class="mx-0.5 align-text-bottom"
              data-label
              >{{ labelName ?? exclusions?.label_id }}</UBadge
            >{{ intro[1] }}
          </p>
          <p>{{ t("exclusions_page.how") }}</p>
          <p data-limits>{{ t("exclusions_page.limits") }}</p>
        </div>
      </PanelCard>

      <div
        v-if="!gone && groups.length === 0"
        class="rounded-lg border border-default bg-default px-5 py-9 text-center shadow-xs"
        data-empty
      >
        <SpookGhost
          mood="happy"
          :size="56"
          :light="!hass.themes.darkMode"
          class="mb-3"
        />
        <div class="mb-1 text-sm font-semibold text-highlighted">
          {{ t("exclusions_page.empty.title") }}
        </div>
        <div class="text-[13px] text-muted">
          {{ t("exclusions_page.empty.text") }}
        </div>
      </div>

      <PanelCard
        v-for="group in groups"
        :key="group.kind"
        :title="t(`exclusions_page.kinds.${group.kind}`)"
        :icon="KIND_ICONS[group.kind]"
        :data-kind="group.kind"
      >
        <template #aside>
          <span
            class="font-mono text-[11px] whitespace-nowrap text-dimmed"
            data-count
          >
            {{ t("exclusions_page.count", { count: group.things.length }) }}
          </span>
        </template>

        <ExclusionRow
          v-for="thing in group.things"
          :key="thing.id"
          :thing="thing"
        />
      </PanelCard>
    </template>
  </div>
</template>
