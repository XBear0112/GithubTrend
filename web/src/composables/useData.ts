import { computed, ref, shallowRef } from 'vue';
import { WINDOW_KEYS, type Meta, type RepoMeta, type SeriesFile, type Snapshot } from '../../../shared/types.js';
import { createDataClient, type DataClient } from '../lib/data.js';

const client: DataClient = createDataClient(`${import.meta.env.BASE_URL}data/`);

export function dataUrl(path: string): string {
  return client.url(path);
}

const meta = shallowRef<Meta | null>(null);
const dates = ref<string[]>([]);
const repos = shallowRef<Record<string, RepoMeta> | null>(null);
const snapshot = shallowRef<Snapshot | null>(null);
const loading = ref(false);
const snapshotLoading = ref(false);
const error = ref<string | null>(null);

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 加载一次性的全局文件：meta / snapshots 索引 / repos。成功返回 true，失败返回 false。 */
async function loadBase(): Promise<boolean> {
  loading.value = true;
  error.value = null;
  try {
    const [m, index, repoMap] = await Promise.all([
      client.load<Meta>('meta.json'),
      client.load<string[]>('snapshots/index.json'),
      client.load<Record<string, RepoMeta>>('repos.json'),
    ]);
    if (m === null) throw new Error('meta.json not found');
    if (index === null) throw new Error('snapshots/index.json not found');
    meta.value = m;
    dates.value = [...index].sort().reverse();
    repos.value = repoMap ?? {};
    return true;
  } catch (err) {
    error.value = message(err);
    return false;
  } finally {
    loading.value = false;
  }
}

let snapSeq = 0;

/**
 * date 为 null 时取 latest.json，否则取历史快照。
 * 快速切换日期时旧请求可能晚于新请求返回，用单调递增序号丢弃过期响应。
 */
async function loadSnapshot(date: string | null): Promise<void> {
  const seq = ++snapSeq;
  snapshotLoading.value = true;
  error.value = null;
  try {
    const path = date === null ? 'latest.json' : `snapshots/${date}.json`;
    const snap = await client.load<Snapshot>(path);
    if (snap === null) throw new Error(`${path} not found`);
    if (seq !== snapSeq) return;
    snapshot.value = snap;
  } catch (err) {
    if (seq !== snapSeq) return;
    snapshot.value = null;
    error.value = message(err);
  } finally {
    if (seq === snapSeq) snapshotLoading.value = false;
  }
}

async function loadSeries(id: number): Promise<SeriesFile | null> {
  return client.load<SeriesFile>(`series/${id}.json`);
}

const latestDate = computed(() => dates.value[0] ?? null);

export function useData() {
  return {
    meta,
    dates,
    latestDate,
    repos,
    snapshot,
    loading,
    snapshotLoading,
    error,
    windowKeys: WINDOW_KEYS,
    loadBase,
    loadSnapshot,
    loadSeries,
  };
}
