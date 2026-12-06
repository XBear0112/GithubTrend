<script setup lang="ts">
import { useI18n } from 'vue-i18n';

defineProps<{ ledgerDays: number; show: boolean }>();
const { t } = useI18n();
</script>

<template>
  <p
    v-if="show && ledgerDays < 30"
    class="banner banner-info"
    role="status"
  >
    {{ t('coldStart', { n: ledgerDays }) }}
  </p>
</template>
