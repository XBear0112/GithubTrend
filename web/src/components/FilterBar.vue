<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { NONE_LANG, SORT_KEYS, type SortKey } from '../lib/query.js';
import type { LangCount } from '../lib/view.js';

const props = defineProps<{
  sort: SortKey;
  lang: string | null;
  q: string;
  onlyNew: boolean;
  langs: LangCount[];
  resultCount: number;
}>();

const emit = defineEmits<{
  (e: 'update:sort', value: SortKey): void;
  (e: 'update:lang', value: string | null): void;
  (e: 'update:q', value: string): void;
  (e: 'update:onlyNew', value: boolean): void;
}>();

const { t } = useI18n();

const draft = ref(props.q);
let timer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => props.q,
  (value) => {
    if (value !== draft.value) draft.value = value;
  },
);

function onInput(event: Event): void {
  const value = (event.target as HTMLInputElement).value;
  draft.value = value;
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    emit('update:q', draft.value.trim());
  }, 200);
}

onBeforeUnmount(() => {
  // 卸载时必须清理防抖定时器，否则回调会在组件销毁后触发 emit。
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
});

function onLang(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  emit('update:lang', value === '' ? null : value);
}

function onSort(event: Event): void {
  emit('update:sort', (event.target as HTMLSelectElement).value as SortKey);
}

function onOnlyNew(event: Event): void {
  emit('update:onlyNew', (event.target as HTMLInputElement).checked);
}
</script>

<template>
  <section class="filter-bar">
    <div class="field">
      <label
        class="field-label"
        for="sort-select"
      >
        {{ t('sort.label') }}
      </label>
      <select
        id="sort-select"
        :value="sort"
        @change="onSort"
      >
        <option
          v-for="key in SORT_KEYS"
          :key="key"
          :value="key"
        >
          {{ t('sort.' + key) }}
        </option>
      </select>
    </div>

    <div class="field">
      <label
        class="field-label"
        for="lang-select"
      >
        {{ t('lang.label') }}
      </label>
      <select
        id="lang-select"
        :value="lang ?? ''"
        @change="onLang"
      >
        <option value="">
          {{ t('lang.all') }}
        </option>
        <option
          v-for="item in langs"
          :key="item.lang ?? NONE_LANG"
          :value="item.lang ?? NONE_LANG"
        >
          {{ item.lang ?? t('lang.none') }}（{{ item.count }}）
        </option>
      </select>
    </div>

    <div class="field field-grow">
      <label
        class="field-label"
        for="keyword-input"
      >
        {{ t('search.label') }}
      </label>
      <input
        id="keyword-input"
        type="search"
        :value="draft"
        :placeholder="t('search.placeholder')"
        @input="onInput"
      >
    </div>

    <label class="checkbox">
      <input
        type="checkbox"
        :checked="onlyNew"
        @change="onOnlyNew"
      >
      <span>{{ t('onlyNew') }}</span>
    </label>

    <p class="result-count">
      {{ t('resultCount', { n: resultCount }) }}
    </p>
  </section>
</template>
