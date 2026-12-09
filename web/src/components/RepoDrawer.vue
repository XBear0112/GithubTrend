<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RepoMeta, RepoRow, SeriesFile, WindowKey } from '../../../shared/types.js';
import type { ResolvedTheme } from '../composables/useTheme.js';
import { descriptionOf } from '../lib/desc.js';
import type { DescZhMap } from '../lib/descMap.js';
import { compact } from '../lib/format.js';
import { toChartData } from '../lib/series.js';
import { safeHttpUrl } from '../lib/url.js';

// ECharts 体积远大于首屏其余代码：按需异步加载，让打包器拆出独立 chunk。
const StarChart = defineAsyncComponent(() => import('./StarChart.vue'));

const props = defineProps<{
  row: RepoRow | null;
  meta: RepoMeta | null;
  series: SeriesFile | null;
  seriesLoading: boolean;
  asOf: string;
  w: WindowKey;
  windows: { w: WindowKey; gain: number | null }[];
  theme: ResolvedTheme;
  descZh: DescZhMap;
}>();

const emit = defineEmits<{ (e: 'close'): void; (e: 'select-topic', topic: string): void }>();

const { t, locale } = useI18n();

const description = computed(() =>
  descriptionOf(props.meta, locale.value === 'en' ? 'en' : 'zh-CN', props.descZh),
);

const panel = ref<HTMLElement | null>(null);

const chartData = computed(() => {
  if (props.row === null || props.series === null || props.asOf === '') return null;
  return toChartData(props.series, props.asOf, props.w);
});

/** 仅 http/https 链接可渲染，非安全协议与非法值一律 null（不渲染条目）。 */
const homepageUrl = computed(() => safeHttpUrl(props.meta?.homepage));

function onKeydown(event: KeyboardEvent): void {
  // 监听常驻全局，抽屉关闭（row === null）时不得再响应 Esc。
  if (props.row !== null && event.key === 'Escape') emit('close');
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
});

// 组件常驻挂载、内容由 v-if 控制：必须在 row 变为非空且 DOM 更新后焦点才移入。
// 只监听 id：同一仓库打开期间切换其他 query 参数时不得重复抢焦点；immediate 保证 ?repo= 直达也能聚焦。
watch(
  () => props.row?.id ?? null,
  (id) => {
    if (id === null) return;
    void nextTick(() => {
      panel.value?.focus();
    });
  },
  { immediate: true },
);
</script>

<template>
  <div
    v-if="row"
    class="drawer-root"
  >
    <div
      class="drawer-mask"
      @click="emit('close')"
    />
    <aside
      ref="panel"
      class="drawer"
      role="dialog"
      aria-modal="true"
      :aria-label="t('drawer.title')"
      tabindex="-1"
    >
      <header class="drawer-head">
        <h2 class="drawer-title">
          <a
            :href="'https://github.com/' + row.name"
            target="_blank"
            rel="noopener"
          >{{ row.name }}</a>
        </h2>
        <button
          type="button"
          class="ghost"
          @click="emit('close')"
        >
          {{ t('drawer.close') }}
        </button>
      </header>

      <div class="drawer-body">
        <p v-if="description">
          {{ description }}
        </p>
        <p
          v-else-if="meta === null"
          class="muted"
        >
          {{ t('drawer.noMeta') }}
        </p>

        <ul
          v-if="meta && meta.topics.length > 0"
          class="topics"
        >
          <li
            v-for="topic in meta.topics"
            :key="topic"
          >
            <button
              type="button"
              class="topic"
              @click="emit('select-topic', topic)"
            >
              {{ topic }}
            </button>
          </li>
        </ul>

        <dl class="kv">
          <dt>{{ t('table.lang') }}</dt>
          <dd>{{ row.lang ?? '—' }}</dd>
          <dt>{{ t('table.stars') }}</dt>
          <dd class="num">
            {{ compact(row.stars) }}
          </dd>
          <dt>{{ t('drawer.license') }}</dt>
          <dd>{{ meta?.license ?? '—' }}</dd>
          <dt>{{ t('drawer.created') }}</dt>
          <dd>{{ meta?.createdAt ?? row.createdAt }}</dd>
          <dt>{{ t('drawer.pushed') }}</dt>
          <dd>{{ meta?.pushedAt ?? '—' }}</dd>
          <template v-if="homepageUrl !== null">
            <dt>{{ t('drawer.homepage') }}</dt>
            <dd>
              <a
                :href="homepageUrl"
                target="_blank"
                rel="noopener noreferrer"
              >{{ homepageUrl }}</a>
            </dd>
          </template>
        </dl>

        <h3 class="drawer-sub">
          {{ t('drawer.windows') }}
        </h3>
        <table class="mini-table">
          <tbody>
            <tr
              v-for="item in windows"
              :key="item.w"
            >
              <th scope="row">
                {{ t('drawer.windowDays', { n: item.w }) }}
              </th>
              <td class="num">
                {{ item.gain === null ? '—' : '+' + compact(item.gain) }}
              </td>
            </tr>
          </tbody>
        </table>

        <p
          v-if="seriesLoading"
          class="muted"
        >
          {{ t('state.loading') }}
        </p>
        <p
          v-else-if="chartData === null || chartData.dates.length === 0"
          class="muted"
        >
          {{ t('drawer.noSeries') }}
        </p>
        <StarChart
          v-else
          :data="chartData"
          :theme="theme"
        />
      </div>
    </aside>
  </div>
</template>
