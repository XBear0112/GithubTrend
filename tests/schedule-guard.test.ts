import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_COOLDOWN_HOURS,
  appendSkipSummary,
  decideForRun,
  evaluateScheduleGuard,
  isDirectRun,
  parseGuardArgs,
  readMetaFile,
  writeGithubOutputs,
} from '../collector/schedule-guard.js';
import type { ScheduleGuardDecision } from '../collector/schedule-guard.js';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'schedule-guard-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function meta(asOf: string, generatedAt: string): Record<string, unknown> {
  return { asOf, generatedAt };
}

describe('evaluateScheduleGuard', () => {
  it('非 schedule 事件永不跳过，即使刚刚采集过', () => {
    for (const eventName of ['workflow_dispatch', 'push', '']) {
      const decision = evaluateScheduleGuard({
        eventName,
        meta: meta('2026-12-09', '2026-12-10T02:23:00Z'),
        now: new Date('2026-12-10T02:30:00Z'),
      });
      expect(decision.skip).toBe(false);
      expect(decision.reason).toContain('non-schedule event');
    }
  });

  it('非 schedule 事件不要求 meta 合法', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'workflow_dispatch',
      meta: { asOf: 'not-a-date' },
      now: new Date('2026-12-10T02:30:00Z'),
    });
    expect(decision.skip).toBe(false);
  });

  it('冷启动缺少 meta.json 时不跳过', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: null,
      now: new Date('2026-12-10T18:07:00Z'),
    });
    expect(decision).toEqual({
      skip: false,
      reason: 'meta.json missing (cold start)',
      asOf: null,
      ageHours: null,
    });
  });

  it('Case 1：主槽 18:40Z 跑完后，8 小时后的备援槽 02:23Z 命中冷却跳过', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-08', '2026-12-09T18:40:00Z'),
      now: new Date('2026-12-10T02:23:00Z'),
    });
    expect(decision.skip).toBe(true);
    expect(decision.asOf).toBe('2026-12-08');
    expect(decision.ageHours).toBeCloseTo(7.7167, 3);
    expect(decision.reason).toContain('cooldown');
  });

  it('Case 2：次日主槽 18:07Z 已过 23.5h 且 asOf 落后，正常执行', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-08', '2026-12-09T18:40:00Z'),
      now: new Date('2026-12-10T18:07:00Z'),
    });
    expect(decision.skip).toBe(false);
    expect(decision.ageHours).toBeCloseTo(23.45, 3);
    expect(decision.reason).toContain('due:');
  });

  it('Case 3：手动补跑产出 asOf=2026-12-09 后，同 UTC 日 18:07Z 命中 asOf 覆盖跳过', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-09', '2026-12-10T02:23:00Z'),
      now: new Date('2026-12-10T18:07:00Z'),
    });
    expect(decision.skip).toBe(true);
    expect(decision.reason).toContain('already covers yesterday UTC');
  });

  it('Case 4：备援槽补跑仅产出旧一天 asOf=2026-12-09，15.2h 后主槽不跳过以便补齐 12-10', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-09', '2026-12-11T02:55:00Z'),
      now: new Date('2026-12-11T18:07:00Z'),
    });
    expect(decision.skip).toBe(false);
    expect(decision.ageHours).toBeCloseTo(15.2, 3);
  });

  it('Case 5：主槽延迟 10h 晚到，距备援完成仅 1.2h 命中冷却跳过', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-08', '2026-12-10T16:55:00Z'),
      now: new Date('2026-12-10T18:07:00Z'),
    });
    expect(decision.skip).toBe(true);
    expect(decision.ageHours).toBeCloseTo(1.2, 3);
    expect(decision.reason).toContain('cooldown');
  });

  it('临界：ageHours === 12 不跳过，11.99 跳过，负值（时钟微偏）跳过', () => {
    const now = new Date('2026-12-10T18:07:00Z');
    const exactly = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-08', new Date(now.getTime() - 12 * 3_600_000).toISOString()),
      now,
    });
    expect(exactly.skip).toBe(false);

    const justInside = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-08', new Date(now.getTime() - 11.99 * 3_600_000).toISOString()),
      now,
    });
    expect(justInside.skip).toBe(true);

    const clockSkew = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-08', new Date(now.getTime() + 60_000).toISOString()),
      now,
    });
    expect(clockSkew.skip).toBe(true);
    expect(clockSkew.ageHours).toBeLessThan(0);
  });

  it('默认冷却为 12 小时，且可被覆盖', () => {
    expect(DEFAULT_COOLDOWN_HOURS).toBe(12);
    const now = new Date('2026-12-10T18:07:00Z');
    const withShortCooldown = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2026-12-08', new Date(now.getTime() - 6 * 3_600_000).toISOString()),
      now,
      cooldownHours: 1,
    });
    expect(withShortCooldown.skip).toBe(false);
  });

  it('非法 cooldownHours 抛 RangeError', () => {
    const base = { eventName: 'schedule', meta: null, now: new Date('2026-12-10T18:07:00Z') };
    expect(() => evaluateScheduleGuard({ ...base, cooldownHours: 0 })).toThrow(RangeError);
    expect(() => evaluateScheduleGuard({ ...base, cooldownHours: -1 })).toThrow(RangeError);
    expect(() => evaluateScheduleGuard({ ...base, cooldownHours: Number.NaN })).toThrow(RangeError);
  });

  it('非法 now 抛 RangeError', () => {
    expect(() =>
      evaluateScheduleGuard({ eventName: 'schedule', meta: null, now: new Date('nope') }),
    ).toThrow(RangeError);
  });

  it('meta 非法时抛 TypeError（绝不静默当成不跳过）', () => {
    const now = new Date('2026-12-10T18:07:00Z');
    const bad: Array<[string, unknown]> = [
      ['非对象', [] as unknown],
      ['缺 asOf', { generatedAt: '2026-12-09T18:07:00Z' }],
      ['asOf 非字符串', { asOf: 20261209, generatedAt: '2026-12-09T18:07:00Z' }],
      ['asOf 溢出日期', { asOf: '2026-02-30', generatedAt: '2026-12-09T18:07:00Z' }],
      ['asOf 格式错', { asOf: '2026/12/09', generatedAt: '2026-12-09T18:07:00Z' }],
      ['缺 generatedAt', { asOf: '2026-12-09' }],
      ['generatedAt 不可解析', { asOf: '2026-12-09', generatedAt: 'not-a-timestamp' }],
      ['generatedAt 非字符串', { asOf: '2026-12-09', generatedAt: 1 }],
    ];
    for (const [label, value] of bad) {
      expect(
        () =>
          evaluateScheduleGuard({
            eventName: 'schedule',
            meta: value as Record<string, unknown> | null,
            now,
          }),
        label,
      ).toThrow(TypeError);
    }
  });

  it('接受闰年合法日期', () => {
    const decision = evaluateScheduleGuard({
      eventName: 'schedule',
      meta: meta('2024-02-29', '2024-03-01T18:07:00Z'),
      now: new Date('2024-03-02T18:07:00Z'),
    });
    expect(decision.skip).toBe(false);
  });
});

describe('readMetaFile', () => {
  it('ENOENT 返回 null（冷启动）', () => {
    expect(readMetaFile(path.join(tmpDir(), 'missing.json'))).toBeNull();
  });

  it('读取合法对象', () => {
    const file = path.join(tmpDir(), 'meta.json');
    writeFileSync(file, JSON.stringify({ asOf: '2026-12-09', generatedAt: '2026-12-09T18:07:00Z' }));
    expect(readMetaFile(file)).toEqual({ asOf: '2026-12-09', generatedAt: '2026-12-09T18:07:00Z' });
  });

  it('JSON 损坏抛 SyntaxError（不得静默吞掉）', () => {
    const file = path.join(tmpDir(), 'meta.json');
    writeFileSync(file, '{ not json');
    expect(() => readMetaFile(file)).toThrow(SyntaxError);
  });

  it('顶层非对象抛 TypeError', () => {
    const dir = tmpDir();
    const nullFile = path.join(dir, 'null.json');
    writeFileSync(nullFile, 'null');
    expect(() => readMetaFile(nullFile)).toThrow(TypeError);

    const arrayFile = path.join(dir, 'array.json');
    writeFileSync(arrayFile, '[]');
    expect(() => readMetaFile(arrayFile)).toThrow(TypeError);

    const scalarFile = path.join(dir, 'scalar.json');
    writeFileSync(scalarFile, '42');
    expect(() => readMetaFile(scalarFile)).toThrow(TypeError);
  });
});

describe('writeGithubOutputs / appendSkipSummary', () => {
  const skipDecision: ScheduleGuardDecision = {
    skip: true,
    reason: 'idempotent skip: line1\nline2\r\ninjected',
    asOf: '2026-12-09',
    ageHours: 8.5,
  };

  it('写出 skip 与单行 reason，剥离换行防注入', () => {
    const file = path.join(tmpDir(), 'out.txt');
    writeGithubOutputs(file, skipDecision);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('skip=true\n');
    expect(text).toContain('reason=idempotent skip: line1 line2 injected');
    const reasonLine = text.split('\n').find((l) => l.startsWith('reason='));
    expect(reasonLine).toBeDefined();
    expect(reasonLine).not.toContain('\r');
  });

  it('skip=false 也如实写出', () => {
    const file = path.join(tmpDir(), 'out.txt');
    writeGithubOutputs(file, { skip: false, reason: 'due', asOf: null, ageHours: null });
    expect(readFileSync(file, 'utf8')).toContain('skip=false');
  });

  it('仅在 skip 时追加 summary', () => {
    const dir = tmpDir();
    const skipFile = path.join(dir, 'summary.md');
    appendSkipSummary(skipFile, skipDecision);
    const text = readFileSync(skipFile, 'utf8');
    expect(text).toContain('## Collection summary');
    expect(text).toContain('2026-12-09');

    const runFile = path.join(dir, 'summary2.md');
    appendSkipSummary(runFile, { skip: false, reason: 'due', asOf: null, ageHours: null });
    expect(() => readFileSync(runFile, 'utf8')).toThrow();
  });
});

describe('parseGuardArgs', () => {
  it('默认值（env 显式注入，不读写全局 process.env）', () => {
    const options = parseGuardArgs([], {});
    expect(options.meta).toBe(path.join('.data', 'meta.json'));
    expect(options.event).toBe('');
    expect(options.cooldownHours).toBe(12);
    expect(options.githubActions).toBe(false);
  });

  it('解析全部受支持参数', () => {
    const options = parseGuardArgs([
      '--meta',
      'x/meta.json',
      '--event',
      'schedule',
      '--cooldown-hours',
      '6',
      '--github-actions',
    ]);
    expect(options).toEqual({
      meta: 'x/meta.json',
      event: 'schedule',
      cooldownHours: 6,
      githubActions: true,
    });
  });

  it('未给 --event 时读取注入的 env.GITHUB_EVENT_NAME，显式 --event 优先', () => {
    expect(parseGuardArgs([], { GITHUB_EVENT_NAME: 'schedule' }).event).toBe('schedule');
    expect(parseGuardArgs(['--event', 'push'], { GITHUB_EVENT_NAME: 'schedule' }).event).toBe('push');
  });

  it('未知参数与非法值抛错', () => {
    expect(() => parseGuardArgs(['--nope'], {})).toThrow(Error);
    expect(() => parseGuardArgs(['--meta'], {})).toThrow(Error);
    expect(() => parseGuardArgs(['--meta', ''], {})).toThrow(Error);
    expect(() => parseGuardArgs(['--meta', '--github-actions'], {})).toThrow(Error);
    expect(() => parseGuardArgs(['--event', ''], {})).toThrow(Error);
    expect(() => parseGuardArgs(['--event', '--meta', 'x'], {})).toThrow(Error);
    expect(() => parseGuardArgs(['--cooldown-hours', '--github-actions'], {})).toThrow(Error);
    expect(() => parseGuardArgs(['--cooldown-hours', '0'], {})).toThrow(RangeError);
    expect(() => parseGuardArgs(['--cooldown-hours', 'abc'], {})).toThrow(RangeError);
  });
});

describe('isDirectRun', () => {
  it('win32 下盘符与路径大小写不敏感（两个参数都是文件路径）', () => {
    const self = 'D:/repo/collector/schedule-guard.ts';
    expect(isDirectRun('D:\\repo\\collector\\schedule-guard.ts', self, 'win32')).toBe(true);
    expect(isDirectRun('d:/repo/collector/schedule-guard.ts', self, 'win32')).toBe(true);
    expect(isDirectRun('D:\\repo\\collector\\other.ts', self, 'win32')).toBe(false);
  });

  it('非 Windows 原样比对（大小写敏感）', () => {
    const self = '/home/runner/collector/schedule-guard.ts';
    expect(isDirectRun('/home/runner/collector/schedule-guard.ts', self, 'linux')).toBe(true);
    expect(isDirectRun('/HOME/runner/collector/schedule-guard.ts', self, 'linux')).toBe(false);
  });

  it('空 entry / 空 self 返回 false', () => {
    expect(isDirectRun(undefined, '/a/b.ts', 'linux')).toBe(false);
    expect(isDirectRun('', '/a/b.ts', 'linux')).toBe(false);
    expect(isDirectRun('/a/b.ts', '', 'linux')).toBe(false);
  });
});

describe('decideForRun', () => {
  it('非 schedule 事件不读磁盘：meta.json 损坏也照常返回 skip=false', () => {
    const dir = tmpDir();
    const broken = path.join(dir, 'meta.json');
    writeFileSync(broken, '{ not json');
    const options = parseGuardArgs(['--meta', broken, '--event', 'workflow_dispatch'], {});
    const decision = decideForRun(options, new Date('2026-12-10T18:07:00Z'));
    expect(decision.skip).toBe(false);
    expect(decision.reason).toContain('non-schedule event');
  });

  it('非 schedule 事件完全不调用 readMeta（注入桩验证）', () => {
    let called = 0;
    const options = parseGuardArgs(['--meta', 'whatever.json', '--event', 'push'], {});
    const decision = decideForRun(options, new Date('2026-12-10T18:07:00Z'), () => {
      called += 1;
      return null;
    });
    expect(called).toBe(0);
    expect(decision.skip).toBe(false);
  });

  it('schedule 事件仍读取 meta.json，损坏时抛 SyntaxError（不静默吞掉）', () => {
    const dir = tmpDir();
    const broken = path.join(dir, 'meta.json');
    writeFileSync(broken, '{ not json');
    const options = parseGuardArgs(['--meta', broken, '--event', 'schedule'], {});
    expect(() => decideForRun(options, new Date('2026-12-10T18:07:00Z'))).toThrow(SyntaxError);
  });

  it('schedule 事件读取真实 meta.json 并按冷却判定', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'meta.json');
    writeFileSync(file, JSON.stringify({ asOf: '2026-12-08', generatedAt: '2026-12-09T18:40:00Z' }));
    const options = parseGuardArgs(['--meta', file, '--event', 'schedule'], {});
    const decision = decideForRun(options, new Date('2026-12-10T02:23:00Z'));
    expect(decision.skip).toBe(true);
  });
});
