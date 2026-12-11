<script setup lang="ts">
/**
 * The groups of the docs, as a row of tabs under the header. The sidebar
 * then only has to show the group you are in.
 *
 * On a phone the row scrolls sideways instead of wrapping: it is the quick
 * switch there. The menu behind the header button stays the full map.
 */
const { t } = useI18n();
const { tabs } = useDocsNavigation();

// The tab you are in can be off screen on a phone, at the end of the row.
// Scrolled within the row only: the page itself stays where it is.
const list = useTemplateRef<HTMLElement>("list");

async function showActive() {
  await nextTick();
  const active = list.value?.querySelector<HTMLElement>("[data-active]");
  if (!list.value || !active) {
    return;
  }

  list.value.scrollLeft =
    active.offsetLeft - (list.value.clientWidth - active.offsetWidth) / 2;
}

// Again when the row changes under it: another page, another language
// with longer names, or a narrower screen. The tabs carry both the page
// and the names, so watching them covers the first two.
watch(tabs, showActive);

let resizing: ResizeObserver | undefined;

onMounted(() => {
  showActive();
  if (list.value) {
    resizing = new ResizeObserver(() => showActive());
    resizing.observe(list.value);
  }
});

onBeforeUnmount(() => resizing?.disconnect());
</script>

<template>
  <nav :aria-label="t('nav.docs')" class="border-t border-default">
    <UContainer>
      <!-- Pulled out by the padding of the tabs, so the text of the first
           one lines up with the logo above it. Down by one pixel, so the
           line under the active tab sits on the line under the header. -->
      <ul
        ref="list"
        class="relative -mx-2.5 -mb-px flex h-11 overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
      >
        <li v-for="tab in tabs" :key="tab.key" class="flex shrink-0">
          <ULink
            :to="tab.to"
            raw
            :aria-current="
              tab.current ? 'page' : tab.active ? 'true' : undefined
            "
            :data-active="tab.active || undefined"
            class="relative flex items-center rounded-md px-2.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            :class="
              tab.active ? 'text-primary' : 'text-muted hover:text-highlighted'
            "
          >
            {{ tab.title }}
            <span
              v-if="tab.active"
              aria-hidden="true"
              class="absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-primary"
            />
          </ULink>
        </li>
      </ul>
    </UContainer>
  </nav>
</template>
