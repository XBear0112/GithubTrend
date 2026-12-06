<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { WINDOW_KEYS, type WindowKey } from '../../../shared/types.js';

defineProps<{ modelValue: WindowKey }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: WindowKey): void }>();
const { t } = useI18n();
</script>

<template>
  <div
    class="window-tabs"
    role="group"
    :aria-label="t('window.label')"
  >
    <button
      v-for="w in WINDOW_KEYS"
      :key="w"
      type="button"
      class="tab"
      :aria-pressed="modelValue === w"
      :class="{ active: modelValue === w }"
      @click="emit('update:modelValue', w)"
    >
      {{ t('window.days', { n: w }) }}
    </button>
  </div>
</template>
