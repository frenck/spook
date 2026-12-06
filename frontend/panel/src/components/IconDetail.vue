<script setup lang="ts">
/**
 * One icon of the Icons tab, opened: big, on light and on dark, at the
 * sizes Home Assistant draws it, with its full name to copy, its keywords,
 * and where in your home it is used. Only one of your own `my:` icons can
 * change, in its file: keywords, name, delete. Every other set is only to
 * look at.
 *
 * One taken from another set, like from Iconify, says where it came from:
 * the source, its licence and who made it, the way its file has them.
 */
import type { IconUsages } from "@spook/shared/websocket/icons-usages";
import { computed, onScopeDispose, ref, watch } from "vue";
import { useStrings } from "../composables/strings";
import { LOCAL_PREFIX, type BrowsedIcon } from "../icon-browser";
import { usagesOf } from "../icon-usages";
import HomeAssistantIcon from "./HomeAssistantIcon.vue";
import IconUsageList from "./IconUsageList.vue";
import LocalIconEditor from "./LocalIconEditor.vue";

const props = defineProps<{
  icon?: BrowsedIcon;
  /** What the set is called, for its line below the name. */
  setName?: string;
  /** Where your own icons are, like `spook/icons`. */
  folder: string;
  /** Where every icon is used, once Spook said so. */
  usages?: IconUsages;
  /** Whether Spook could not say where icons are used. */
  usagesFailed?: boolean;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{
  changed: [];
  renamed: [name: string];
  deleted: [];
}>();

// Yours, from your files: those can change. Every other set is read only.
const mine = computed(() => props.icon?.prefix === LOCAL_PREFIX);

const t = useStrings();
const toast = useToast();

const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
const copy = async () => {
  if (!props.icon) {
    return;
  }

  try {
    await navigator.clipboard.writeText(props.icon.icon);
  } catch {
    // No clipboard outside a secure page, like Home Assistant over plain
    // http on another device. The name is there to select.
    toast.add({
      color: "warning",
      icon: "i-mdi-content-copy",
      title: t("icons_page.detail.copy_failed"),
    });
    return;
  }

  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copied.value = false), 2000);
};
watch(
  () => props.icon?.icon,
  () => {
    copied.value = false;
  },
);
onScopeDispose(() => clearTimeout(copiedTimer));

const usedIn = computed(() =>
  props.icon ? usagesOf(props.usages, props.icon.icon) : [],
);

// Small next to big: 24 is what a tile or a row draws, 48 a big button.
const SIZES = [
  { pixels: 24, class: "size-6" },
  { pixels: 48, class: "size-12" },
];

// Spook's set lists `heat pump` twice, the second time as `heat-pump`, so
// the picker finds it when typed as words. A person reads it once.
const keywords = computed(() => {
  const all = props.icon?.keywords ?? [];
  return all.filter(
    (keyword) =>
      !keyword.includes("-") || !all.includes(keyword.replace(/-/g, " ")),
  );
});
</script>

<template>
  <USlideover
    v-model:open="open"
    :title="icon?.icon ?? ''"
    :description="setName"
    :ui="{
      // Over the panel's bar, which stays on top of the page while it scrolls.
      overlay: 'z-20',
      content: 'z-20',
      title: 'font-mono break-words',
      body: 'flex flex-col gap-5',
    }"
  >
    <template v-if="icon" #body>
      <div class="grid grid-cols-2 gap-3">
        <figure
          class="flex flex-col items-center gap-3 rounded-lg border border-default bg-ink-50 p-4 text-ink-950"
          data-on-light
        >
          <HomeAssistantIcon
            :icon="icon.icon"
            :drawn="icon.drawn"
            class="size-24"
          />
          <div class="flex items-end gap-3">
            <HomeAssistantIcon
              v-for="size in SIZES"
              :key="size.pixels"
              :icon="icon.icon"
              :drawn="icon.drawn"
              :class="size.class"
            />
          </div>
          <figcaption class="text-xs font-medium text-ink-700">
            {{ t("icons_page.detail.light") }}
          </figcaption>
        </figure>
        <figure
          class="flex flex-col items-center gap-3 rounded-lg border border-default bg-ink-950 p-4 text-white"
          data-on-dark
        >
          <HomeAssistantIcon
            :icon="icon.icon"
            :drawn="icon.drawn"
            class="size-24"
          />
          <div class="flex items-end gap-3">
            <HomeAssistantIcon
              v-for="size in SIZES"
              :key="size.pixels"
              :icon="icon.icon"
              :drawn="icon.drawn"
              :class="size.class"
            />
          </div>
          <figcaption class="text-xs font-medium text-ink-200">
            {{ t("icons_page.detail.dark") }}
          </figcaption>
        </figure>
      </div>

      <div class="flex items-center gap-2">
        <code
          class="min-w-0 flex-1 truncate rounded-md border border-default bg-muted px-3 py-2 font-mono text-sm text-highlighted select-all"
          data-icon-name
        >
          {{ icon.icon }}
        </code>
        <UButton
          :icon="copied ? 'i-mdi-check' : 'i-mdi-content-copy'"
          color="neutral"
          variant="outline"
          :label="
            copied ? t('icons_page.detail.copied') : t('icons_page.detail.copy')
          "
          data-copy
          @click="copy"
        />
      </div>
      <p class="text-sm text-muted">{{ t("icons_page.detail.use") }}</p>

      <section v-if="icon.origin" data-origin>
        <h3 class="mb-2 text-sm font-semibold text-highlighted">
          {{ t("icons_page.detail.origin") }}
        </h3>
        <p class="font-mono text-sm break-all text-default" data-origin-source>
          {{ icon.origin.source }}
        </p>
        <dl class="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <template v-if="icon.origin.license">
            <dt class="text-muted">{{ t("icons_page.detail.license") }}</dt>
            <dd data-origin-license>
              <ULink
                v-if="icon.origin.license_url"
                :href="icon.origin.license_url"
                target="_blank"
                rel="noopener noreferrer"
                class="font-medium text-primary underline underline-offset-2"
              >
                {{ icon.origin.license }}
              </ULink>
              <template v-else>{{ icon.origin.license }}</template>
            </dd>
          </template>
          <template v-if="icon.origin.author">
            <dt class="text-muted">{{ t("icons_page.detail.author") }}</dt>
            <dd data-origin-author>
              <ULink
                v-if="icon.origin.author_url"
                :href="icon.origin.author_url"
                target="_blank"
                rel="noopener noreferrer"
                class="font-medium text-primary underline underline-offset-2"
              >
                {{ icon.origin.author }}
              </ULink>
              <template v-else>{{ icon.origin.author }}</template>
            </dd>
          </template>
        </dl>
      </section>

      <section data-usages>
        <h3 class="mb-2 text-sm font-semibold text-highlighted">
          {{ t("icons_page.usages.title") }}
        </h3>
        <p v-if="usagesFailed" class="text-sm text-muted" data-usages-failed>
          {{ t("icons_page.usages.failed") }}
        </p>
        <p v-else-if="!usages" class="text-sm text-muted">
          {{ t("icons_page.usages.loading") }}
        </p>
        <p
          v-else-if="usedIn.length === 0"
          class="text-sm text-muted"
          data-not-used
        >
          {{ t("icons_page.usages.none") }}
        </p>
        <template v-else>
          <p class="mb-2 text-sm text-muted" data-usage-count>
            {{ t("icons_page.usages.count", { count: usedIn.length }) }}
          </p>
          <IconUsageList :usages="usedIn" />
        </template>
        <p
          v-if="usages?.not_read.length"
          class="mt-2 text-[13px]/snug text-muted"
          data-not-read
        >
          {{
            t("icons_page.usages.not_read", {
              dashboards: usages.not_read.join(", "),
            })
          }}
        </p>
      </section>

      <LocalIconEditor
        v-if="mine"
        :icon="icon"
        :folder="folder"
        :usages="usages ? usedIn : undefined"
        @changed="emit('changed')"
        @renamed="(name) => emit('renamed', name)"
        @deleted="emit('deleted')"
      />
      <section v-else>
        <h3 class="mb-2 text-sm font-semibold text-highlighted">
          {{ t("icons_page.detail.keywords") }}
        </h3>
        <ul v-if="keywords.length" class="flex flex-wrap gap-1.5" data-keywords>
          <li v-for="keyword in keywords" :key="keyword">
            <UBadge color="neutral" variant="soft" size="md" :label="keyword" />
          </li>
        </ul>
        <p v-else class="text-sm text-muted" data-no-keywords>
          {{ t("icons_page.detail.no_keywords") }}
        </p>
      </section>
    </template>
  </USlideover>
</template>
