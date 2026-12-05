<script setup lang="ts">
/**
 * Puts something on Spook's own list, without anybody typing an ID: first
 * the kind, then the thing, both searchable. Entities start with what the
 * rules report on, automations and the like, with the rest one step further.
 */
import type { CommandPaletteGroup, CommandPaletteItem } from "@nuxt/ui";
import type { SpookExclusionsAnswer } from "@spook/shared/websocket/exclusions-list";
import { shallowRef, watch } from "vue";
import { useStrings } from "../composables/strings";
import {
  candidatesOf,
  isReported,
  KIND_ICONS,
  PICKABLE_KINDS,
  type Candidate,
  type ExcludedKind,
  type Names,
  type PickableKind,
} from "../exclusions";
import { useHass } from "../hass";

const props = defineProps<{
  answer: SpookExclusionsAnswer;
  names: Names;
  /** How many rules each kind reaches, once Spook said so. */
  reach?: Record<ExcludedKind, number>;
  /** Whether a pick is on its way to Home Assistant. */
  busy: boolean;
}>();
const emit = defineEmits<{ pick: [candidate: Candidate] }>();
const open = defineModel<boolean>("open", { required: true });

const hass = useHass();
const t = useStrings();

// Enough to scroll through, few enough to stay quick. Search reaches the
// rest.
const FUSE = { resultLimit: 500 };

const itemOf = (candidate: Candidate): CommandPaletteItem => ({
  label: candidate.name,
  description: candidate.detail,
  icon: KIND_ICONS[candidate.kind],
  onSelect: () => emit("pick", candidate),
});

const childrenOf = (kind: PickableKind): CommandPaletteItem[] => {
  const candidates = candidatesOf(kind, props.answer, hass.value, props.names);
  if (kind !== "entity") {
    return candidates.map(itemOf);
  }

  const rest = candidates.filter((candidate) => !isReported(candidate.id));
  const everyOther: CommandPaletteItem[] =
    rest.length > 0
      ? [
          {
            label: t("exclusions_page.keep_out.every_entity"),
            icon: "i-mdi-dots-horizontal",
            placeholder: t("exclusions_page.keep_out.search"),
            children: rest.map(itemOf),
          },
        ]
      : [];
  return [
    ...everyOther,
    ...candidates.filter((candidate) => isReported(candidate.id)).map(itemOf),
  ];
};

const groupsNow = (): CommandPaletteGroup[] => [
  {
    id: "kinds",
    items: PICKABLE_KINDS.map((kind) => {
      const children = childrenOf(kind);
      return {
        label: t(`exclusions_page.kinds.${kind}`),
        icon: KIND_ICONS[kind],
        placeholder: t("exclusions_page.keep_out.search"),
        // A kind with nothing left to keep out says so, and goes nowhere.
        // The rest say how far they reach.
        description:
          children.length === 0
            ? t("exclusions_page.keep_out.nothing_left")
            : props.reach
              ? t("exclusions_page.keep_out.reaches", {
                  count: props.reach[kind],
                })
              : undefined,
        disabled: children.length === 0,
        children,
      };
    }),
  },
];

// Built when the dialog opens, and again only when Spook's answer, the names,
// the reach or the words change. Not on every `hass`: Home Assistant sends a
// new one for every state that changes, and Nuxt UI jumps back to the first
// item on new groups. A busy sensor made the list impossible to scroll. Its
// `localize` stays the same until the strings or the language change.
const groups = shallowRef<CommandPaletteGroup[]>([]);
watch(
  [
    open,
    () => props.answer,
    () => props.names,
    () => props.reach,
    () => hass.value.localize,
    () => hass.value.language,
  ],
  () => {
    if (open.value) {
      groups.value = groupsNow();
    }
  },
  { immediate: true },
);
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('exclusions_page.keep_out.title')"
    :description="t('exclusions_page.keep_out.description')"
  >
    <template #content>
      <UCommandPalette
        :groups="groups"
        :fuse="FUSE"
        :loading="busy"
        :placeholder="t('exclusions_page.keep_out.pick_kind')"
        close
        class="h-96"
        data-keep-out
        @update:open="open = $event"
      />
    </template>
  </UModal>
</template>
