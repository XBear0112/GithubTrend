<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
  <footer class="app-footer">
    <p>{{ t('footer.source') }}</p>
    <p>{{ t('footer.pool') }}</p>
    <p class="muted">
      {{ t('footer.unofficial') }}
    </p>
  </footer>
</template>
