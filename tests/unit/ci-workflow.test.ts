import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const workflowPath = join(process.cwd(), '.github', 'workflows', 'ci.yml');
const text = readFileSync(workflowPath, 'utf8');

type Job = {
  needs?: string | string[];
  if?: string;
  runs_on?: string;
  'timeout-minutes'?: number;
  strategy?: { 'fail-fast'?: boolean; matrix?: { shard?: number[] } };
  steps?: Array<{
    name?: string;
    if?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
  }>;
};

type Workflow = {
  permissions?: Record<string, string>;
  concurrency?: Record<string, unknown>;
  jobs?: Record<string, Job>;
};

function parseWorkflow(): Workflow {
  const parsed = spawnSync(
    'bun',
    [
      '-e',
      'const text = await Bun.file(process.argv[1]).text(); console.log(JSON.stringify(Bun.YAML.parse(text)));',
      workflowPath,
    ],
    { encoding: 'utf8' },
  );
  if (parsed.status !== 0) throw new Error(parsed.stderr || 'workflow YAML parse failed');
  return JSON.parse(parsed.stdout) as Workflow;
}

const workflow = parseWorkflow();
const jobs = workflow.jobs ?? {};

function job(name: string): Job {
  const found = jobs[name];
  if (!found) throw new Error(`missing job ${name}`);
  return found;
}

function needsOf(value: string | string[] | undefined): string[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function steps(jobName: string) {
  return job(jobName).steps ?? [];
}

function runs(jobName: string): string[] {
  return steps(jobName).flatMap((step) => (step.run ? [step.run] : []));
}

function uses(jobName: string): string[] {
  return steps(jobName).flatMap((step) => (step.uses ? [step.uses] : []));
}

describe('ci workflow', () => {
  it('parses as YAML and keeps the required verify aggregate job', () => {
    expect(jobs).toBeTruthy();
    expect(Object.keys(jobs).sort()).toEqual(['e2e', 'e2e-report', 'static', 'verify']);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(needsOf(job('verify').needs).sort()).toEqual(['e2e', 'e2e-report', 'static']);
    expect(job('verify').if).toBe('always()');
    expect(needsOf(job('e2e').needs)).toEqual(['static']);
    expect(needsOf(job('e2e-report').needs).sort()).toEqual(['e2e', 'static']);
  });

  it('pins every action to a full commit SHA and adds no masking flags', () => {
    const allUses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1] ?? '');
    expect(allUses.length).toBeGreaterThan(0);
    for (const action of allUses) {
      expect(action).toMatch(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/);
    }
    expect(allUses).toContain('actions/checkout@11d5960a326750d5838078e36cf38b85af677262');
    expect(allUses).toContain('oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6');
    expect(allUses).toContain('actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9');
    expect(allUses).toContain('actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02');
    expect(allUses).toContain('actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093');
    expect(text).not.toContain('continue-on-error');
    expect(text).not.toMatch(/\|\|\s*true/);
    for (const checkout of [
      ...steps('static'),
      ...steps('e2e'),
      ...steps('e2e-report'),
      ...steps('verify'),
    ].filter((step) => step.uses?.startsWith('actions/checkout@'))) {
      expect(checkout.with?.['persist-credentials']).toBe(false);
    }
  });

  it('runs static verification, uploads the verified build artifact and writes inventory', () => {
    const staticRuns = runs('static');
    for (const command of [
      'bun install --frozen-lockfile',
      'bun run tokens:check',
      'bun run lint',
      'bun run test',
      'bun run build',
      'bun run budget',
    ]) {
      expect(staticRuns).toContain(command);
    }
    expect(staticRuns.join('\n')).toContain('scripts/ci-inventory.ts write');
    expect(staticRuns.join('\n')).toContain('scripts/ci-inventory.ts build-info');
    expect(job('static')['timeout-minutes']).toBeLessThanOrEqual(15);

    const upload = steps('static').find((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with).toMatchObject({
      name: 'web-dist-${{ github.sha }}',
      'include-hidden-files': true,
      overwrite: true,
      'if-no-files-found': 'error',
    });
    expect(text).toContain('actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9');
  });

  it('runs two fail-fast e2e shards from the shared artifact without rebuilding', () => {
    const e2e = job('e2e');
    expect(e2e.strategy?.['fail-fast']).toBe(false);
    expect(e2e.strategy?.matrix?.shard).toEqual([1, 2]);
    expect(e2e['timeout-minutes']).toBeGreaterThanOrEqual(10);
    expect(e2e['timeout-minutes']).toBeLessThanOrEqual(20);

    const e2eRuns = runs('e2e');
    const e2eText = e2eRuns.join('\n');
    expect(e2eText).toContain('scripts/ci-inventory.ts verify-build');
    expect(e2eText).toContain('--shard=${{ matrix.shard }}/2');
    expect(e2eText).toContain('--add-reporter=blob');
    expect(e2eText).toContain('--workers=2');
    expect(e2eText).not.toContain('bun run build');
    expect(e2eText).not.toContain('playwright install --with-deps');

    expect(steps('e2e').some((step) => step.uses?.startsWith('actions/download-artifact@'))).toBe(true);
    const cache = steps('e2e').find(
      (step) => step.uses?.startsWith('actions/cache@') && step.with?.path === '~/.cache/ms-playwright',
    );
    expect(cache?.with?.path).toBe('~/.cache/ms-playwright');
    expect(String(cache?.with?.key)).toContain('playwright');
    expect(String(cache?.with?.key)).toContain('steps.pw-ver.outputs.version');
    expect(e2eText).toContain('install-deps chromium');
    expect(e2eText).toContain('playwright install chromium --only-shell');

    const shardRun = steps('e2e').find(
      (step) => typeof step.run === 'string' && step.run.includes('--shard='),
    );
    expect(shardRun?.env).toMatchObject({
      PLAYWRIGHT_BLOB_OUTPUT_DIR: 'blob-reports/shard-${{ matrix.shard }}',
      PLAYWRIGHT_BLOB_OUTPUT_NAME: 'shard-${{ matrix.shard }}.zip',
    });

    const uploads = steps('e2e').filter((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(uploads.length).toBeGreaterThanOrEqual(2);
    for (const upload of uploads) expect(upload.with?.overwrite).toBe(true);
    expect(uploads[0].with).toMatchObject({
      name: 'e2e-blob-${{ matrix.shard }}',
      'if-no-files-found': 'error',
    });
    expect(uploads[1].if).toBe('failure()');
    expect(uploads[1].with).toMatchObject({ name: 'playwright-failure-shard-${{ matrix.shard }}' });
  });

  it('merges shard blobs, validates exact inventory and gates through verify', () => {
    const report = job('e2e-report');
    expect(report.if).toBe('always() && needs.static.result == \'success\'');
    expect(report['timeout-minutes']).toBeLessThanOrEqual(5);
    const reportRuns = runs('e2e-report').join('\n');
    expect(reportRuns).toContain('scripts/ci-inventory.ts verify-build');
    expect(reportRuns).toContain('scripts/ci-inventory.ts verify-shards');
    expect(reportRuns).toContain('playwright merge-reports --reporter=list,json');
    expect(reportRuns).toContain('scripts/ci-inventory.ts validate');
    expect(reportRuns).not.toContain('bun run build');

    const merge = steps('e2e-report').find(
      (step) => typeof step.run === 'string' && step.run.includes('merge-reports'),
    );
    expect(merge?.env).toMatchObject({
      PLAYWRIGHT_JSON_OUTPUT_FILE: 'ci-artifacts/merged-report.json',
    });
    const downloads = steps('e2e-report').filter((step) =>
      step.uses?.startsWith('actions/download-artifact@'),
    );
    expect(downloads.length).toBeGreaterThanOrEqual(2);
    expect(downloads.some((step) => step.with?.pattern === 'e2e-blob-*')).toBe(true);
    expect(downloads.some((step) => step.with?.name === 'web-dist-${{ github.sha }}')).toBe(true);

    const verdict = steps('verify').find(
      (step) => typeof step.run === 'string' && step.run.includes('scripts/ci-inventory.ts verdict'),
    );
    expect(verdict?.env).toEqual({
      STATIC_RESULT: '${{ needs.static.result }}',
      E2E_RESULT: '${{ needs.e2e.result }}',
      REPORT_RESULT: '${{ needs.e2e-report.result }}',
    });
  });
});
