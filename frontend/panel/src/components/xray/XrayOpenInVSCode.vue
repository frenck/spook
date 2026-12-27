<script setup lang="ts">
/**
 * Open in VS Code, on the page of an automation or a script. Not there for
 * one VS Code cannot open, like one written in YAML files.
 */
import { computed, ref } from "vue";
import { useSavedDocuments } from "../../composables/saved-documents";
import { useStrings } from "../../composables/strings";
import OpenInVSCode from "../OpenInVSCode.vue";

const props = defineProps<{ entityId: string }>();
const t = useStrings();

const { documentOf } = useSavedDocuments(() => [props.entityId]);
const document = computed(() => documentOf(props.entityId));
const open = ref(false);
</script>

<template>
  <UButton
    v-if="document"
    color="neutral"
    variant="outline"
    icon="i-mdi-microsoft-visual-studio-code"
    :label="t('code_editor.vscode.label')"
    data-xray-in-vscode
    @click="open = true"
  />
  <OpenInVSCode v-model:open="open" :document="document" />
</template>
