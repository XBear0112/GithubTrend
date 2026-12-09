<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { NONE_LANG, SORT_KEYS, STAR_BUCKETS, type SortKey, type StarBucket } from '../lib/query.js';
import type { LangCount, TopicCount } from '../lib/view.js';

const props = defineProps<{
  sort: SortKey;
  lang: string | null;
  q: string;
  onlyNew: boolean;
  langs: LangCount[];
  resultCount: number;
  stars: StarBucket | null;
  topics: string[];
  topTopics: TopicCount[];
}>();

const emit = defineEmits<{
  (e: 'update:sort', value: SortKey): void;
  (e: 'update:lang', value: string | null): void;
  (e: 'update:q', value: string): void;
  (e: 'update:onlyNew', value: boolean): void;
  (e: 'update:stars', value: StarBucket | null): void;
  (e: 'update:topics', value: string[]): void;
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

function onStars(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  emit('update:stars', value === '' ? null : (value as StarBucket));
}

function onOnlyNew(event: Event): void {
  emit('update:onlyNew', (event.target as HTMLInputElement).checked);
}

/** 高频 topic + 已选中但不在高频列表里的 topic（分享链接/抽屉带入的冷门 topic）。 */
const chips = computed(() => {
  const seen = new Set<string>();
  const out: { topic: string; count: number | null }[] = [];
  for (const item of props.topTopics) {
    if (seen.has(item.topic)) continue;
    seen.add(item.topic);
    out.push({ topic: item.topic, count: item.count });
  }
  for (const topic of props.topics) {
    if (seen.has(topic)) continue;
    seen.add(topic);
    out.push({ topic, count: null });
  }
  return out;
});

function isSelected(topic: string): boolean {
  return props.topics.includes(topic);
}

function toggleTopic(topic: string): void {
  const next = isSelected(topic)
    ? props.topics.filter((item) => item !== topic)
    : [...props.topics, topic];
  emit('update:topics', next);
}

function clearTopics(): void {
  emit('update:topics', []);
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

    <div class="field">
      <label
        class="field-label"
        for="stars-select"
      >
        {{ t('stars.label') }}
      </label>
      <select
        id="stars-select"
        :value="stars ?? ''"
        @change="onStars"
      >
        <option value="">
          {{ t('stars.all') }}
        </option>
        <option
          v-for="bucket in STAR_BUCKETS"
          :key="bucket"
          :value="bucket"
        >
          {{ t('stars.' + bucket) }}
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

  <section
    v-if="chips.length > 0"
    class="topic-chips"
    :aria-label="t('topics.label')"
  >
    <span class="topic-chips-label">{{ t('topics.label') }}</span>
    <button
      v-for="chip in chips"
      :key="chip.topic"
      type="button"
      class="topic-chip"
      :class="{ 'is-selected': isSelected(chip.topic) }"
      :aria-pressed="isSelected(chip.topic)"
      @click="toggleTopic(chip.topic)"
    >
      {{ chip.topic }}<span
        v-if="chip.count !== null"
        class="topic-chip-count"
      >（{{ chip.count }}）</span>
    </button>
    <button
      v-if="topics.length > 0"
      type="button"
      class="ghost topic-chips-clear"
      @click="clearTopics"
    >
      {{ t('topics.clear') }}
    </button>
  </section>
</template>
