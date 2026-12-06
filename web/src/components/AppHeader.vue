<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useTheme } from '../composables/useTheme.js';
import { currentLocale, setLocale } from '../i18n/index.js';
import DatePicker from './DatePicker.vue';

const props = defineProps<{
  asOf: string | null;
  generatedAt: string | null;
  dates: string[];
  date: string | null;
}>();
const emit = defineEmits<{ (e: 'update:date', value: string | null): void }>();

const { t } = useI18n();
const { mode, resolved, cycleMode } = useTheme();

const updatedText = computed(() => {
  if (props.generatedAt === null) return '—';
  return props.generatedAt.replace('T', ' ').replace('Z', ' UTC');
});

function toggleLocale(): void {
  setLocale(currentLocale() === 'zh-CN' ? 'en' : 'zh-CN');
}
</script>

<template>
  <header class="app-header">
    <div class="header-main">
      <h1 class="site-name">
        {{ t('siteName') }}
      </h1>
      <p class="header-meta">
        <span>{{ t('asOf') }}：{{ asOf ?? '—' }}</span>
        <span class="sep">·</span>
        <span>{{ t('updated') }}：{{ updatedText }}</span>
      </p>
    </div>
    <div class="header-controls">
      <DatePicker
        :dates="dates"
        :date="date"
        @update:date="emit('update:date', $event)"
      />
      <button
        type="button"
        class="ghost"
        @click="toggleLocale"
      >
        {{ t('locale.switch') }}
      </button>
      <button
        type="button"
        class="ghost"
        :title="t('theme.label')"
        @click="cycleMode"
      >
        {{ t('theme.label') }}：{{ t('theme.' + mode) }}（{{ resolved }}）
      </button>
      <a
        class="ghost"
        href="https://github.com/XBear0112/GithubTrend"
        target="_blank"
        rel="noopener noreferrer"
      >
        {{ t('source') }}
      </a>
    </div>
  </header>
</template>
