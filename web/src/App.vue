<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { config } from '../../shared/config.js';
import { WINDOW_KEYS, type RepoRow, type SeriesFile } from '../../shared/types.js';
import AppFooter from './components/AppFooter.vue';
import AppHeader from './components/AppHeader.vue';
import ColdStartBanner from './components/ColdStartBanner.vue';
import FilterBar from './components/FilterBar.vue';
import RepoDrawer from './components/RepoDrawer.vue';
import RepoTable from './components/RepoTable.vue';
import WindowTabs from './components/WindowTabs.vue';
import { useData } from './composables/useData.js';
import { useDescZh } from './composables/useDescZh.js';
import { useTheme } from './composables/useTheme.js';
import { findRepoRow, normalizeTopics, parseQuery, toQuery, type ViewState } from './lib/query.js';
import { languages, selectRows, topTopics } from './lib/view.js';

const route = useRoute();
const router = useRouter();
const { t, locale } = useI18n();
// 中文描述词典按需加载：仅 zh-CN 界面才请求异步 chunk。
const { descZh } = useDescZh(locale);
const { meta, dates, repos, snapshot, loading, snapshotLoading, error, loadBase, loadSnapshot, loadSeries } =
  useData();
const { resolved } = useTheme();

const state = computed<ViewState>(() => parseQuery(route.query as Record<string, unknown>));

function update(patch: Partial<ViewState>): void {
  void router.replace({ query: toQuery({ ...state.value, ...patch }) });
}

const asOf = computed(() => snapshot.value?.asOf ?? meta.value?.asOf ?? '');

const windowRows = computed(() => snapshot.value?.windows[state.value.w] ?? []);

const rows = computed(() =>
  selectRows(windowRows.value, state.value, {
    asOf: asOf.value,
    repos: repos.value,
    topN: config.topN,
    descZh: descZh.value,
  }),
);

const popularTopics = computed(() => topTopics(windowRows.value, repos.value));

const langs = computed(() => languages(windowRows.value));

const busy = computed(() => loading.value || snapshotLoading.value);
const isHistory = computed(() => state.value.date !== null);
const showColdStart = computed(() => state.value.date === null && meta.value !== null);

// 选中行由 URL 派生：?repo=<id> 即可直达详情，刷新与分享都能复现。
const selected = computed<RepoRow | null>(() =>
  findRepoRow(snapshot.value, state.value.w, state.value.repo),
);
const series = ref<SeriesFile | null>(null);
const seriesLoading = ref(false);
let seriesSeq = 0;

watch(
  () => selected.value?.id ?? null,
  (id) => {
    // 每次切换都自增序号：旧仓库的慢响应晚到时不得覆盖当前仓库的曲线，
    // 关闭抽屉（id === null）同样要作废在途请求。
    const seq = ++seriesSeq;
    series.value = null;
    if (id === null) {
      seriesLoading.value = false;
      return;
    }
    seriesLoading.value = true;
    void loadSeries(id)
      .then((file) => {
        if (seq === seriesSeq) series.value = file;
      })
      .catch(() => {
        if (seq === seriesSeq) series.value = null;
      })
      .finally(() => {
        if (seq === seriesSeq) seriesLoading.value = false;
      });
  },
  { immediate: true },
);

const drawerMeta = computed(() =>
  selected.value === null ? null : (repos.value?.[String(selected.value.id)] ?? null),
);

const drawerWindows = computed(() =>
  WINDOW_KEYS.map((w) => ({
    w,
    gain: snapshot.value?.windows[w].find((r) => r.id === selected.value?.id)?.gain ?? null,
  })),
);

function onSelectTopic(topic: string): void {
  // 复用 query.ts 的规范化：去空白、转小写、去重，避免两处口径漂移。
  update({ topics: normalizeTopics([...state.value.topics, topic]), repo: null });
}

async function retry(): Promise<void> {
  // loadBase 失败时保留其错误状态，不能再被 loadSnapshot 清空。
  const ok = await loadBase();
  if (ok) await loadSnapshot(state.value.date);
}

onMounted(async () => {
  const ok = await loadBase();
  if (ok) await loadSnapshot(state.value.date);
});

watch(
  () => state.value.date,
  (date) => {
    void loadSnapshot(date);
  },
);
</script>

<template>
  <div class="app">
    <AppHeader
      :as-of="asOf === '' ? null : asOf"
      :generated-at="meta?.generatedAt ?? null"
      :dates="dates"
      :date="state.date"
      @update:date="update({ date: $event })"
    />

    <div
      v-if="isHistory"
      class="banner banner-history"
      role="status"
    >
      <span>{{ t('date.history', { date: state.date }) }}</span>
      <button
        type="button"
        class="ghost"
        @click="update({ date: null })"
      >
        {{ t('date.backToLatest') }}
      </button>
    </div>

    <ColdStartBanner
      :ledger-days="meta?.ledgerDays ?? 0"
      :show="showColdStart"
    />

    <section class="controls">
      <WindowTabs
        :model-value="state.w"
        @update:model-value="update({ w: $event })"
      />
      <FilterBar
        :sort="state.sort"
        :lang="state.lang"
        :q="state.q"
        :only-new="state.onlyNew"
        :langs="langs"
        :result-count="rows.length"
        :stars="state.stars"
        :topics="state.topics"
        :top-topics="popularTopics"
        @update:sort="update({ sort: $event })"
        @update:lang="update({ lang: $event })"
        @update:q="update({ q: $event })"
        @update:only-new="update({ onlyNew: $event })"
        @update:stars="update({ stars: $event })"
        @update:topics="update({ topics: $event })"
      />
    </section>

    <main class="content">
      <div
        v-if="error !== null"
        class="state state-error"
        role="alert"
      >
        <p>{{ t('state.errorTitle') }}：{{ error }}</p>
        <button
          type="button"
          class="ghost"
          @click="retry"
        >
          {{ t('state.retry') }}
        </button>
      </div>
      <p
        v-else-if="busy"
        class="state"
      >
        {{ t('state.loading') }}
      </p>
      <p
        v-else-if="rows.length === 0"
        class="state"
      >
        {{ t('state.empty') }}
      </p>
      <RepoTable
        v-else
        :rows="rows"
        :repos="repos"
        :sort="state.sort"
        :desc-zh="descZh"
        @select="update({ repo: $event.id })"
      />
    </main>

    <AppFooter />

    <RepoDrawer
      :row="selected"
      :meta="drawerMeta"
      :series="series"
      :series-loading="seriesLoading"
      :as-of="asOf"
      :w="state.w"
      :windows="drawerWindows"
      :theme="resolved"
      :desc-zh="descZh"
      @close="update({ repo: null })"
      @select-topic="onSelectTopic"
    />
  </div>
</template>
