<script setup lang="ts">
/**
 * A field for an icon: type to search the icons Home Assistant has, by name
 * or by what they show, and see each one. Or type any set and name, like
 * `phu:hue-go` from a set that lists none: the field holds what is typed,
 * the list only suggests.
 *
 * The list loads when the menu opens, and is virtual: there are thousands.
 * Attributes go to the input, like `data-icon-field`.
 */
import { computed, ref, shallowRef } from "vue";
import { useStrings } from "../composables/strings";
import {
  loadIconOptions,
  searchIcons,
  type IconOption,
} from "../home-assistant-icons";
import HomeAssistantIcon from "./HomeAssistantIcon.vue";

defineProps<{
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
}>();
const icon = defineModel<string>({ required: true });

const t = useStrings();

const options = shallowRef<IconOption[]>([]);
const loading = ref(false);

// Whether somebody typed since the menu opened. Until then it shows
// everything, not only the icon that is already in the field.
const typed = ref(false);

// While the menu is open, what is typed is a search: `ghost` is no icon,
// and not a mistake either. Only once it closes is it a value to judge.
// The dialog reads it too, for the help below the field.
const searching = defineModel<boolean>("searching", { default: false });

const onOpen = async (open: boolean) => {
  searching.value = open;
  if (!open) {
    typed.value = false;
    return;
  }

  loading.value = options.value.length === 0;
  options.value = await loadIconOptions();
  loading.value = false;
};

const items = computed(() =>
  searchIcons(options.value, typed.value ? icon.value : "").map(
    (option) => option.icon,
  ),
);
</script>

<template>
  <UInputMenu
    v-model="icon"
    mode="autocomplete"
    :items="items"
    ignore-filter
    virtualize
    open-on-focus
    :placeholder="placeholder"
    :color="invalid && !searching ? 'error' : undefined"
    :highlight="invalid && !searching"
    :disabled="disabled"
    autocomplete="off"
    spellcheck="false"
    class="font-mono"
    @update:open="onOpen"
    @input="typed = true"
  >
    <template #leading>
      <HomeAssistantIcon :icon="icon.trim()" class="size-5 text-muted" />
    </template>
    <template #item-leading="{ item }">
      <HomeAssistantIcon :icon="item" class="size-5" />
    </template>
    <template #empty>
      <span class="font-sans" data-icon-empty>
        {{ loading ? t("icon_picker.loading") : t("icon_picker.no_match") }}
      </span>
    </template>
  </UInputMenu>
</template>
