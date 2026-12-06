<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { EChartsOption } from 'echarts';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { ResolvedTheme } from '../composables/useTheme.js';
import { windowStartIndex, type ChartData } from '../lib/series.js';

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  MarkAreaComponent,
  LegendComponent,
  CanvasRenderer,
]);

const props = defineProps<{ data: ChartData; theme: ResolvedTheme }>();

const { t, locale } = useI18n();

const el = ref<HTMLDivElement | null>(null);
let chart: echarts.ECharts | null = null;

function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === '' ? fallback : value;
}

function buildOption(): EChartsOption {
  const text = cssVar('--text', '#1f2328');
  const muted = cssVar('--text-muted', '#656d76');
  const border = cssVar('--border', '#d0d7de');
  const bar = cssVar('--accent', '#2563eb');
  const line = cssVar('--chart-line', '#d97706');
  const area = cssVar('--chart-area', 'rgba(37, 99, 235, 0.12)');
  const d = props.data;
  const last = d.dates[d.dates.length - 1];
  const startIdx = windowStartIndex(d.dates, d.windowStart);
  const startDate = startIdx >= 0 ? d.dates[startIdx] : undefined;
  const markArea: [{ xAxis: string }, { xAxis: string }][] = [];
  if (startDate !== undefined && last !== undefined) {
    markArea.push([{ xAxis: startDate }, { xAxis: last }]);
  }

  return {
    animation: false,
    grid: { left: 56, right: 60, top: 40, bottom: 72 },
    tooltip: { trigger: 'axis' },
    legend: {
      data: [t('drawer.chartDaily'), t('drawer.chartCum')],
      textStyle: { color: text },
    },
    xAxis: {
      type: 'category',
      data: d.dates,
      axisLabel: { color: muted, hideOverlap: true },
      axisLine: { lineStyle: { color: border } },
    },
    yAxis: [
      {
        type: 'value',
        name: t('drawer.chartDaily'),
        nameTextStyle: { color: muted },
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: border } },
      },
      {
        type: 'value',
        name: t('drawer.chartCum'),
        nameTextStyle: { color: muted },
        axisLabel: { color: muted },
        splitLine: { show: false },
      },
    ],
    dataZoom: [
      { type: 'slider', start: 0, end: 100, textStyle: { color: muted } },
      { type: 'inside', start: 0, end: 100 },
    ],
    series: [
      {
        name: t('drawer.chartDaily'),
        type: 'bar',
        data: d.daily,
        itemStyle: { color: bar },
        markArea: { silent: true, itemStyle: { color: area }, data: markArea },
      },
      {
        name: t('drawer.chartCum'),
        type: 'line',
        yAxisIndex: 1,
        data: d.cumulative,
        symbol: 'none',
        itemStyle: { color: line },
        lineStyle: { color: line },
      },
    ],
  };
}

function render(): void {
  if (el.value === null) return;
  // 主题变化时配色来自 CSS 变量，必须重建图表才能取到新值。
  if (chart !== null) chart.dispose();
  chart = echarts.init(el.value);
  chart.setOption(buildOption());
}

function onResize(): void {
  chart?.resize();
}

onMounted(() => {
  render();
  window.addEventListener('resize', onResize);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize);
  chart?.dispose();
  chart = null;
});

watch(
  // locale 一并监听：抽屉打开时切换语言，legend 与 yAxis 名称必须重建。
  () => [props.data, props.theme, locale.value] as const,
  () => {
    render();
  },
);
</script>

<template>
  <div
    ref="el"
    class="star-chart"
    role="img"
    :aria-label="t('drawer.chartDaily') + ' / ' + t('drawer.chartCum')"
  />
</template>
