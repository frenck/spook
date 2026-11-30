<script setup lang="ts">
/**
 * Exclusions: everything Spook keeps out of its repairs, by kind. Spook's
 * own list, changed right here, and what carries its label, which comes on
 * and off in Home Assistant's own label pickers. Changed there, it shows up
 * here by itself.
 */
import { fetchSpookRules } from "@spook/shared/websocket/rules-list";
import { computed, ref, shallowRef, watch } from "vue";
import ExclusionRow from "../components/ExclusionRow.vue";
import KeepOutDialog from "../components/KeepOutDialog.vue";
import PanelCard from "../components/PanelCard.vue";
import SpookGhost from "../components/SpookGhost.vue";
import { busyKey, useSpookExclusions } from "../composables/exclusions";
import { useStrings } from "../composables/strings";
import {
  groupExclusions,
  KIND_ICONS,
  LABELS_PATH,
  reachOf,
  type Candidate,
  type ExcludedKind,
  type ExcludedThing,
} from "../exclusions";
import { navigateInHomeAssistant, useHass } from "../hass";

const hass = useHass();
const t = useStrings();
const toast = useToast();
const {
  loaded,
  problem,
  exclusions,
  names,
  busy,
  makingLabel,
  add,
  remove,
  makeLabel,
  loadAllNames,
} = useSpookExclusions();

// How many rules each kind reaches. The rules say so themselves, and that
// does not change while Spook runs: asked until it is known, along with the
// list, which waits for the rules the same way. Without an answer, no
// counts, and nothing else missing.
const reach = shallowRef<Record<ExcludedKind, number>>();
let askingReach = false;
watch(exclusions, async () => {
  if (reach.value || askingReach) {
    return;
  }

  askingReach = true;
  try {
    reach.value = reachOf((await fetchSpookRules(hass.value)).rules);
  } catch {
    // Asked again with the next answer of the list.
  } finally {
    askingReach = false;
  }
});

const gone = computed(() => exclusions.value?.label_id === null);
const labelName = computed(() => {
  const labelId = exclusions.value?.label_id;
  return labelId ? (names.value.label?.get(labelId)?.name ?? labelId) : "";
});

const groups = computed(() =>
  exclusions.value
    ? groupExclusions(exclusions.value, hass.value, names.value)
    : [],
);

// A string with the label in it, split around where the name goes, so the
// name shows as the label it is.
const MARK = "\u0000";
const labelIntro = computed(() =>
  t("exclusions_page.label.intro", { label: MARK }).split(MARK),
);

const picking = ref(false);
const opening = ref(false);
const adding = ref(false);

// The names first, then the dialog. Nuxt UI keeps the things of a kind
// from the moment it is opened, so a dashboard made since the page asked
// would stay missing in a kind opened before the names came.
const startPicking = async () => {
  opening.value = true;
  try {
    await loadAllNames();
  } finally {
    opening.value = false;
  }
  picking.value = true;
};

const refused = (error: unknown) =>
  toast.add({
    color: "error",
    icon: "i-mdi-alert-circle-outline",
    title: t("exclusions_page.refused"),
    description: (error as { message?: string } | undefined)?.message,
  });

const pick = async (candidate: Candidate) => {
  // The palette takes a second select while the first is on its way.
  if (adding.value) {
    return;
  }

  adding.value = true;
  try {
    await add(candidate.kind, candidate.id);
    picking.value = false;
  } catch (error) {
    refused(error);
  } finally {
    adding.value = false;
  }
};

const takeOff = async (thing: ExcludedThing) => {
  try {
    await remove(thing.kind, thing.id);
  } catch (error) {
    refused(error);
  }
};

const labelBack = async () => {
  try {
    await makeLabel();
  } catch (error) {
    refused(error);
  }
};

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

    <template v-if="loaded && !problem && exclusions">
      <PanelCard
        :title="t('exclusions_page.title')"
        icon="i-mdi-ghost-off-outline"
      >
        <template #aside>
          <UButton
            size="xs"
            icon="i-mdi-plus"
            :loading="opening"
            loading-icon="i-mdi-loading"
            :disabled="opening"
            data-keep-out-open
            @click="startPicking"
          >
            {{ t("exclusions_page.keep_out.button") }}
          </UButton>
        </template>

        <div class="flex flex-col gap-2 px-4 py-3.5 text-sm text-muted sm:px-5">
          <p data-intro>{{ t("exclusions_page.intro") }}</p>
          <p data-limits>{{ t("exclusions_page.limits") }}</p>
        </div>
      </PanelCard>

      <div
        v-if="groups.length === 0"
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
            {{ t("exclusions_page.left_out", { count: group.things.length })
            }}<template v-if="reach"
              >&nbsp;·
              <span data-reach>{{
                t("exclusions_page.reaches", { count: reach[group.kind] })
              }}</span></template
            >
          </span>
        </template>

        <ExclusionRow
          v-for="thing in group.things"
          :key="thing.id"
          :thing="thing"
          :busy="busy.has(busyKey(thing.kind, thing.id))"
          @remove="takeOff(thing)"
        />
      </PanelCard>

      <PanelCard
        :title="t('exclusions_page.label.title')"
        icon="i-mdi-label-outline"
        data-label-card
      >
        <template #aside>
          <UButton
            v-if="gone"
            size="xs"
            variant="soft"
            color="neutral"
            icon="i-mdi-label-outline"
            :loading="makingLabel"
            loading-icon="i-mdi-loading"
            :disabled="makingLabel"
            data-make-label
            @click="labelBack"
          >
            {{ t("exclusions_page.label.make") }}
          </UButton>
          <UButton
            v-else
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
          <p v-if="gone" data-gone>{{ t("exclusions_page.label.gone") }}</p>
          <template v-else>
            <p>
              {{ labelIntro[0]
              }}<UBadge
                color="neutral"
                variant="outline"
                size="sm"
                icon="i-mdi-ghost-off"
                class="mx-0.5 align-text-bottom"
                data-label
                >{{ labelName }}</UBadge
              >{{ labelIntro[1] }}
            </p>
            <p>{{ t("exclusions_page.how") }}</p>
          </template>
        </div>
      </PanelCard>

      <KeepOutDialog
        v-model:open="picking"
        :answer="exclusions"
        :names="names"
        :reach="reach"
        :busy="adding"
        @pick="pick"
      />
    </template>
  </div>
</template>
