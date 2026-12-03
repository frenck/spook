<script setup lang="ts">
// Under the heading of a group of icons: shows that group in the icon
// browser higher up the page, without what was searched for. A real link
// too, so a middle click opens the page on that group.
const props = defineProps<{ group: string }>();

const { t } = useI18n();
const selected = useState("icon-browser-group", () => "all");
const search = useState("icon-browser-search", () => "");

function show(event: MouseEvent): void {
  // With a modifier, the link opens a new tab or window, as links do.
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
    return;
  }

  event.preventDefault();
  selected.value = props.group;
  search.value = "";
  const grid = document.getElementById("icon-browser-grid");
  document
    .getElementById("icon-browser")
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
  grid?.focus({ preventScroll: true });
}
</script>

<template>
  <p class="not-prose my-4 text-left not-italic">
    <UButton
      :href="`?group=${group}#icon-browser`"
      color="neutral"
      variant="outline"
      size="sm"
      icon="i-mdi-magnify"
      @click="show"
    >
      {{ t("icons.showGroup") }}
    </UButton>
  </p>
</template>
