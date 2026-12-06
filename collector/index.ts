import { run } from './run.js';
import { isDateStr } from './windows.js';

interface CliArgs {
  out: string;
  limit?: number;
  dryRun?: boolean;
  today?: string;
}

function parseArgs(argv: readonly string[]): CliArgs {
  let out: string | undefined;
  let limit: number | undefined;
  let dryRun = false;
  let today: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') {
      out = argv[++i];
    } else if (arg === '--limit') {
      const raw = argv[++i];
      const value = Number(raw);
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`--limit must be a positive integer, got ${String(raw)}`);
      }
      limit = value;
    } else if (arg === '--today') {
      const raw = argv[++i];
      if (!isDateStr(raw)) throw new Error(`--today must be a YYYY-MM-DD date, got ${String(raw)}`);
      today = raw;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else {
      throw new Error(`unknown argument: ${String(arg)}`);
    }
  }

  if (out === undefined || out.length === 0) throw new Error('--out <dir> is required');
  return { out, limit, dryRun, today };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const meta = await run({
    ...args,
    token: process.env.GH_PAT || process.env.GITHUB_TOKEN,
  });
  process.stdout.write(`${JSON.stringify(meta, null, 2)}\n`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`collect failed: ${message}\n`);
  process.exitCode = 1;
});
