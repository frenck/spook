<script setup lang="ts">
/**
 * Outside, as a tag beside the name of an area or a floor marked outside,
 * in every list of X-ray: the same words and the same look as in Rooms.
 */
import { useStrings } from "../../composables/strings";

const t = useStrings();
</script>

<template>
  <span class="xray-tag" data-tone="plain" data-xray-list-outside>
    <UIcon name="i-mdi-tree-outline" class="size-3" />
    {{ t("xray.outside.title") }}
  </span>
</template>
