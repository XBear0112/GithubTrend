<script setup lang="ts">
import { useI18n } from 'vue-i18n';

defineProps<{ dates: string[]; date: string | null }>();
const emit = defineEmits<{ (e: 'update:date', value: string | null): void }>();
const { t } = useI18n();

function onChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  emit('update:date', value === '' ? null : value);
}
</script>

<template>
  <div class="date-picker">
    <label
      class="field-label"
      for="snapshot-date"
    >
      {{ t('date.label') }}
    </label>
    <select
      id="snapshot-date"
      :value="date ?? ''"
      @change="onChange"
    >
      <option value="">
        {{ t('date.latest') }}
      </option>
      <option
        v-for="d in dates"
        :key="d"
        :value="d"
      >
        {{ d }}
      </option>
    </select>
  </div>
</template>
