import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const workflowFile = path.resolve(process.cwd(), '.github', 'workflows', 'pipeline.yml');
const yaml = readFileSync(workflowFile, 'utf8');

/** YAML 块标量指示符：|、|-、|2、>、>- … 后面不带脚本内容。 */
const BLOCK_SCALAR = /^[|>][+-]?\d*$/;

/**
 * 取出所有 run: 脚本块：单行写法与块标量（`run: |` / `|-` / `>` 等）都要覆盖。
 * 块标量必须继续读取后续缩进行——否则多行脚本内部会完全逃过检查。
 */
function runBlocks(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const m = /^(\s*)run:\s*(.*)$/.exec(line);
    if (m === null) continue;
    const indent = (m[1] ?? '').length;
    const inline = (m[2] ?? '').trim();
    if (inline !== '' && !BLOCK_SCALAR.test(inline)) {
      blocks.push(inline);
      continue;
    }
    const buf: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j] ?? '';
      if (next.trim() === '') {
        buf.push('');
        continue;
      }
      const nextIndent = next.length - next.trimStart().length;
      if (nextIndent <= indent) break;
      buf.push(next);
    }
    blocks.push(buf.join('\n'));
  }
  return blocks;
}

/** 取出 jobs: 下的单个 job 文本块，用于 job 级隔离断言。 */
function jobBlock(text: string, jobName: string): string {
  const lines = text.split(/\r?\n/);
  const header = new RegExp(`^  ${jobName}:\\s*$`);
  const start = lines.findIndex((l) => header.test(l));
  if (start === -1) return '';
  const buf: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() !== '' && !line.startsWith('    ')) break;
    buf.push(line);
  }
  return buf.join('\n');
}

describe('.github/workflows/pipeline.yml', () => {
  it('declares the three triggers and the daily cron', () => {
    expect(yaml).toMatch(/^\s*schedule:\s*$/m);
    expect(yaml).toMatch(/cron:\s*'30 0 \* \* \*'/);
    expect(yaml).toMatch(/^\s*workflow_dispatch:\s*$/m);
    expect(yaml).toMatch(/^\s*push:\s*$/m);
    expect(yaml).toMatch(/paths-ignore:/);
    expect(yaml).toContain("'**.md'");
  });

  it('keeps the top-level guards', () => {
    expect(yaml).toMatch(/^permissions:\s*\n\s*contents: read\s*$/m);
    expect(yaml).toMatch(/group: pipeline/);
    expect(yaml).toMatch(/cancel-in-progress: false/);
  });

  it('collect skips push events and is time-boxed', () => {
    expect(yaml).toMatch(/^\s*collect:\s*$/m);
    expect(yaml).toMatch(/if: github\.event_name != 'push'/);
    expect(yaml).toMatch(/timeout-minutes: 180/);
  });

  it('uses the GH_PAT secret through env only', () => {
    expect(yaml).toContain('secrets.GH_PAT');
    expect(yaml).toMatch(/GH_PAT: \$\{\{ secrets\.GH_PAT \}\}/);
  });

  it('force-pushes a single orphan commit to the data branch', () => {
    expect(yaml).toContain('git init -q -b data');
    expect(yaml).toMatch(/git push -f [^\n]*\bdata\b/);
  });

  it('deploy never copies collector state', () => {
    expect(yaml).toMatch(/^\s*deploy:\s*$/m);
    expect(yaml).not.toMatch(/\.data\/state/);
    const copyLines = yaml.split(/\r?\n/).filter((l) => l.includes('cp -r '));
    expect(copyLines.length).toBeGreaterThan(0);
    for (const line of copyLines) expect(line).not.toMatch(/state/);
  });

  it('deploys to GitHub Pages with a repository-scoped base', () => {
    expect(yaml).toContain('actions/deploy-pages@v5');
    expect(yaml).toContain('actions/upload-pages-artifact@v3');
    expect(yaml).toContain('actions/configure-pages@v5');
    expect(yaml).toMatch(/VITE_BASE: \/\$\{\{ github\.event\.repository\.name \}\}\//);
    expect(yaml).toMatch(/needs\.collect\.result == 'skipped'/);
  });

  it('separates build/upload from deploy-pages into distinct jobs', () => {
    const buildJob = jobBlock(yaml, 'build');
    const deployJob = jobBlock(yaml, 'deploy');

    // 正向断言：确认两个 job 块确实被正确抽取
    expect(buildJob).toMatch(/^\s*needs: collect\s*$/m);
    expect(buildJob).toMatch(/needs\.collect\.result == 'skipped'/);
    expect(buildJob).toContain('actions/upload-pages-artifact@v3');
    expect(buildJob).toContain('npm run build');

    expect(deployJob).toMatch(/^\s*needs: build\s*$/m);
    expect(deployJob).toMatch(/!cancelled\(\)\s*&&\s*needs\.build\.result == 'success'/);
    expect(deployJob).toContain('actions/configure-pages@v5');
    expect(deployJob).toContain('actions/deploy-pages@v5');
    expect(deployJob).toMatch(/pages: write/);
    expect(deployJob).toMatch(/id-token: write/);

    // 负向断言：禁止 upload-pages-artifact 与 deploy-pages 合并到同一 job，且 build 不持部署写权限
    expect(buildJob).not.toContain('actions/deploy-pages');
    expect(buildJob).not.toMatch(/pages: write/);
    expect(buildJob).not.toMatch(/id-token: write/);
    expect(deployJob).not.toContain('actions/upload-pages-artifact');
    expect(deployJob).not.toContain('npm ci');
  });

  it('never echoes the token', () => {
    expect(yaml).not.toContain('echo $GH_PAT');
    expect(yaml).not.toContain('echo ${{ secrets');
  });

  it('extracts multi-line run blocks, not just their indicators', () => {
    const blocks = runBlocks(yaml);
    // 回归防线：曾经的实现把 `run: |` 的指示符当单行脚本推入后 continue，
    // 导致多行块内部从未被检查。这里断言确实取到了多行内容。
    expect(blocks.filter((b) => b.includes('\n')).length).toBeGreaterThan(0);
    expect(blocks.some((b) => b.includes('git push -f'))).toBe(true);
    expect(blocks.some((b) => b.includes('dist/data/'))).toBe(true);
    for (const block of blocks) expect(block.trim()).not.toMatch(BLOCK_SCALAR);
  });

  it('keeps untrusted expressions out of shell scripts', () => {
    const blocks = runBlocks(yaml);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.some((b) => b.includes('git push -f'))).toBe(true);
    for (const block of blocks) expect(block).not.toContain('${{');
  });

  it('upgrades deploy-pages to v5 (Node 24 runtime)', () => {
    expect(yaml).toContain('actions/deploy-pages@v5');
    expect(yaml).not.toContain('actions/deploy-pages@v4');
    expect(jobBlock(yaml, 'deploy')).toContain('actions/deploy-pages@v5');
  });

  it('build job runs lint/typecheck/test before npm run build', () => {
    const buildJob = jobBlock(yaml, 'build');
    const lint = buildJob.indexOf('npm run lint');
    const typecheck = buildJob.indexOf('npm run typecheck');
    const test = buildJob.indexOf('npm test');
    const build = buildJob.indexOf('npm run build');
    expect(lint).toBeGreaterThan(-1);
    expect(typecheck).toBeGreaterThan(lint);
    expect(test).toBeGreaterThan(typecheck);
    expect(build).toBeGreaterThan(test);
  });

  it('collect 与 build 写出 step summary，且摘要脚本不含表达式插值', () => {
    const collectJob = jobBlock(yaml, 'collect');
    const buildJob = jobBlock(yaml, 'build');
    expect(collectJob).toContain('Write collection summary');
    expect(collectJob).toContain('.data/meta.json');
    expect(buildJob).toContain('Write build summary');
    expect(buildJob).toContain('dist/data');

    const summaryBlocks = runBlocks(yaml).filter((b) => b.includes('GITHUB_STEP_SUMMARY'));
    expect(summaryBlocks.length).toBe(2);
    expect(summaryBlocks.some((b) => b.includes('apiCalls.core'))).toBe(true);
    for (const block of summaryBlocks) expect(block).not.toContain('${{');
  });

  it('collection summary 仅在 ENOENT 时降级，其余错误原样抛出', () => {
    const block = runBlocks(yaml).find((b) => b.includes('.data/meta.json'));
    expect(block).toBeDefined();
    expect(block).toContain("err.code !== 'ENOENT'");
    expect(block).toContain('throw err');
    expect(block).not.toContain('${{');
  });
});
