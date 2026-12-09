<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RepoMeta, RepoRow } from '../../../shared/types.js';
import { descriptionOf } from '../lib/desc.js';
import type { DescZhMap } from '../lib/descMap.js';
import { compact, percent, ratio, signed } from '../lib/format.js';
import type { SortKey } from '../lib/query.js';

const props = defineProps<{
  rows: RepoRow[];
  repos: Record<string, RepoMeta> | null;
  sort: SortKey;
  descZh: DescZhMap;
}>();

const emit = defineEmits<{ (e: 'select', row: RepoRow): void }>();

const { t, locale } = useI18n();

const PAGE = 50;
const limit = ref(PAGE);

watch(
  () => props.rows,
  () => {
    limit.value = PAGE;
  },
);

const visible = computed(() => props.rows.slice(0, limit.value));

function metaOf(row: RepoRow): RepoMeta | null {
  return props.repos?.[String(row.id)] ?? null;
}

/** 中文界面优先中文映射；title 悬停显示完整描述。返回 undefined 以匹配 title 属性类型。 */
function descOf(row: RepoRow): string | undefined {
  return descriptionOf(metaOf(row), locale.value === 'en' ? 'en' : 'zh-CN', props.descZh) ?? undefined;
}

function initial(row: RepoRow): string {
  return row.name.slice(0, 1).toUpperCase();
}

function deltaClass(row: RepoRow): string {
  if (row.rankDelta === 'NEW') return 'badge badge-new';
  if (typeof row.rankDelta === 'number') {
    return row.rankDelta > 0 ? 'badge badge-up' : row.rankDelta < 0 ? 'badge badge-down' : 'badge badge-flat';
  }
  return 'badge badge-flat';
}

function deltaText(row: RepoRow): string {
  if (row.rankDelta === 'NEW') return t('table.new');
  if (typeof row.rankDelta === 'number') {
    if (row.rankDelta > 0) return '▲' + row.rankDelta;
    if (row.rankDelta < 0) return '▼' + Math.abs(row.rankDelta);
  }
  return t('table.none');
}

function relText(row: RepoRow): string {
  return row.rel === null ? '—' : percent(row.rel);
}

function accelText(row: RepoRow): string {
  if (row.prevGain === null) return '—';
  const diff = signed(row.gain - row.prevGain);
  const r = ratio(row.gain, row.prevGain);
  return r === null ? diff : diff + ' / ' + r;
}

function gainText(row: RepoRow): string {
  return '+' + compact(row.gain);
}

function showMore(): void {
  limit.value += PAGE;
}
</script>

<template>
  <div class="table-wrap">
    <table class="repo-table">
      <caption class="sr-only">
        {{ t('table.caption') }}
      </caption>
      <thead>
        <tr>
          <th scope="col">
            {{ t('table.rank') }}
          </th>
          <th
            v-if="sort === 'gain'"
            scope="col"
          >
            {{ t('table.delta') }}
          </th>
          <th scope="col">
            {{ t('table.repo') }}
          </th>
          <th
            scope="col"
            class="col-wide"
          >
            {{ t('table.desc') }}
          </th>
          <th scope="col">
            {{ t('table.lang') }}
          </th>
          <th
            scope="col"
            class="num"
          >
            {{ t('table.stars') }}
          </th>
          <th
            scope="col"
            class="num"
          >
            {{ t('table.gain') }}
          </th>
          <th
            scope="col"
            class="num col-wide"
          >
            {{ t('table.rel') }}
          </th>
          <th
            scope="col"
            class="num col-wide"
          >
            {{ t('table.accel') }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, index) in visible"
          :key="row.id"
          class="row"
          tabindex="0"
          @click="emit('select', row)"
          @keydown.enter.prevent="emit('select', row)"
        >
          <td class="num rank">
            {{ index + 1 }}
          </td>
          <td v-if="sort === 'gain'">
            <span :class="deltaClass(row)">{{ deltaText(row) }}</span>
          </td>
          <td class="repo-cell">
            <div class="repo-line">
              <img
                v-if="metaOf(row)?.avatar"
                class="avatar"
                :src="metaOf(row)?.avatar"
                :alt="''"
                loading="lazy"
                width="20"
                height="20"
              >
              <span
                v-else
                class="avatar avatar-fallback"
                aria-hidden="true"
              >{{ initial(row) }}</span>
              <a
                class="repo-link"
                :href="'https://github.com/' + row.name"
                target="_blank"
                rel="noopener"
                @click.stop
              >{{ row.name }}</a>
            </div>
            <p class="repo-sub">
              <span
                v-if="descOf(row)"
                :title="descOf(row)"
              >{{ descOf(row) }}</span>
              <span>{{ t('table.rel') }}：{{ relText(row) }}</span>
              <span>{{ t('table.accel') }}：{{ accelText(row) }}</span>
            </p>
          </td>
          <td class="col-wide desc">
            <span
              v-if="descOf(row)"
              :title="descOf(row)"
            >{{ descOf(row) }}</span>
            <span
              v-else
              class="muted"
            >{{ t('table.noDesc') }}</span>
          </td>
          <td>{{ row.lang ?? '—' }}</td>
          <td class="num">
            {{ compact(row.stars) }}
          </td>
          <td class="num gain">
            {{ gainText(row) }}
          </td>
          <td class="num col-wide">
            {{ relText(row) }}
          </td>
          <td class="num col-wide">
            {{ accelText(row) }}
          </td>
        </tr>
      </tbody>
    </table>

    <div class="table-more">
      <p class="muted">
        {{ t('table.showing', { shown: visible.length, total: rows.length }) }}
      </p>
      <button
        v-if="visible.length < rows.length"
        type="button"
        class="ghost"
        @click="showMore"
      >
        {{ t('table.showMore') }}
      </button>
    </div>
  </div>
</template>
