import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  createBuildInfo,
  evaluateVerifyVerdict,
  hashDirectory,
  inventoryFromReport,
  validateInventoryShape,
  validateResults,
  verifyBuildInfo,
  verifyShardFiles,
  type Inventory,
  type VerifyJobResults,
} from '../../scripts/ci-inventory';

interface FixtureTest {
  id: string;
  file: string;
  title: string;
  project?: string;
  expectedStatus?: string;
  status?: string;
  results?: { status: string }[];
}

function listReport(tests: FixtureTest[]): unknown {
  const byFile = new Map<string, FixtureTest[]>();
  for (const entry of tests) {
    const list = byFile.get(entry.file) ?? [];
    list.push(entry);
    byFile.set(entry.file, list);
  }
  const suites = [...byFile.entries()].map(([file, entries]) => ({
    title: file,
    file,
    specs: entries.map((entry) => ({
      id: entry.id,
      file,
      title: entry.title,
      tests: [
        {
          projectName: entry.project ?? 'chromium',
          expectedStatus: entry.expectedStatus ?? 'passed',
          status: 'skipped',
          annotations: [],
          results: [],
        },
      ],
    })),
  }));
  return { config: {}, suites, errors: [], stats: {} };
}

function actualReport(tests: FixtureTest[], stats?: Record<string, number>): unknown {
  const byFile = new Map<string, FixtureTest[]>();
  for (const entry of tests) {
    const list = byFile.get(entry.file) ?? [];
    list.push(entry);
    byFile.set(entry.file, list);
  }
  const suites = [...byFile.entries()].map(([file, entries]) => ({
    title: file,
    file,
    specs: entries.map((entry) => {
      const expectedStatus = entry.expectedStatus ?? 'passed';
      const defaultStatus = expectedStatus === 'skipped' ? 'skipped' : 'expected';
      const defaultResults = [{ status: expectedStatus === 'skipped' ? 'skipped' : expectedStatus }];
      return {
        id: entry.id,
        file,
        title: entry.title,
        tests: [
          {
            projectName: entry.project ?? 'chromium',
            expectedStatus,
            status: entry.status ?? defaultStatus,
            annotations: [],
            results: entry.results ?? defaultResults,
          },
        ],
      };
    }),
  }));
  const resolvedStatus = (entry: FixtureTest): string =>
    entry.status ?? ((entry.expectedStatus ?? 'passed') === 'skipped' ? 'skipped' : 'expected');
  const passed = tests.filter((entry) => resolvedStatus(entry) === 'expected').length;
  const skipped = tests.filter((entry) => resolvedStatus(entry) === 'skipped').length;
  return {
    config: {},
    suites,
    errors: [],
    stats: stats ?? {
      expected: passed,
      skipped,
      unexpected: 0,
      flaky: 0,
    },
  };
}

const fixtureTests: FixtureTest[] = [
  { id: 'a', file: 'a.spec.ts', title: 'passes' },
  { id: 'b', file: 'a.spec.ts', title: 'skips', expectedStatus: 'skipped' },
  { id: 'c', file: 'b.spec.ts', title: 'other', project: 'mobile' },
];

function fixtureInventory(): Inventory {
  return inventoryFromReport(listReport(fixtureTests), 'fixture');
}

const passingResults: VerifyJobResults = { static: 'success', e2e: 'success', 'e2e-report': 'success' };

describe('inventory', () => {
  it('builds deterministic per-file, project, skip and total counts', () => {
    const inventory = fixtureInventory();
    expect(inventory.schema).toBe(1);
    expect(inventory.total).toBe(3);
    expect(inventory.skipped).toBe(1);
    expect(inventory.files).toEqual({ 'a.spec.ts': 2, 'b.spec.ts': 1 });
    expect(inventory.projects).toEqual({ chromium: 2, mobile: 1 });
    expect(inventory.tests.map((entry) => entry.id)).toEqual([
      'chromium:a',
      'chromium:b',
      'mobile:c',
    ]);
    expect(validateInventoryShape(inventory)).toEqual([]);
  });

  it('collects nested describe titles and projects from list reports', () => {
    const report = {
      suites: [
        {
          title: 'nested.spec.ts',
          file: 'nested.spec.ts',
          specs: [{ id: 'top', file: 'nested.spec.ts', title: 'top', tests: [] }],
          suites: [
            {
              title: 'describe',
              specs: [
                {
                  id: 'inner',
                  file: 'nested.spec.ts',
                  title: 'inner',
                  tests: [
                    { projectName: 'chromium', expectedStatus: 'passed', results: [] },
                    { projectName: 'mobile', expectedStatus: 'skipped', results: [] },
                  ],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    };
    const inventory = inventoryFromReport(report, 'nested');
    expect(inventory.total).toBe(2);
    expect(inventory.skipped).toBe(1);
    expect(inventory.projects).toEqual({ chromium: 1, mobile: 1 });
    expect(inventory.tests[0]).toMatchObject({
      id: 'chromium:inner',
      title: 'describe > inner',
      expectedStatus: 'passed',
    });
    expect(inventory.tests[1]).toMatchObject({
      id: 'mobile:inner',
      title: 'describe > inner',
      expectedStatus: 'skipped',
    });
  });

  it('rejects duplicate identities, non-empty list errors and empty suites', () => {
    expect(() =>
      inventoryFromReport(
        listReport([
          { id: 'same', file: 'a.spec.ts', title: 'one' },
          { id: 'same', file: 'a.spec.ts', title: 'two' },
        ]),
        'dup',
      ),
    ).toThrow('duplicate test identity');
    expect(() =>
      inventoryFromReport({ suites: [], errors: [{ message: 'parse failed' }] }, 'broken'),
    ).toThrow('Playwright list report has errors');
    expect(() => inventoryFromReport({ suites: [], errors: [] }, 'empty')).toThrow(
      'listed zero tests',
    );
  });

  it('rejects duplicate test ids even across projects because identity is project:specId', () => {
    const report = {
      suites: [
        {
          file: 'a.spec.ts',
          title: 'a.spec.ts',
          specs: [
            {
              id: 'same',
              file: 'a.spec.ts',
              title: 'one',
              tests: [
                { projectName: 'desktop', expectedStatus: 'passed' },
                { projectName: 'desktop', expectedStatus: 'passed' },
              ],
            },
          ],
        },
      ],
      errors: [],
    };
    expect(() => inventoryFromReport(report, 'dup')).toThrow('duplicate test identity in list report: desktop:same');
  });

  it.each([
    [
      'empty tests',
      (inv: Inventory) => ({ ...inv, total: 0, skipped: 0, tests: [], files: {}, projects: {} }),
      'at least one test',
    ],
    ['total mismatch', (inv: Inventory) => ({ ...inv, total: 99 }), 'does not match tests length'],
    ['skipped mismatch', (inv: Inventory) => ({ ...inv, skipped: 0 }), 'does not match skipped'],
    [
      'duplicate id',
      (inv: Inventory) => {
        const first = inv.tests[0];
        if (!first) throw new Error('fixture missing first test');
        return {
          ...inv,
          total: 4,
          files: { ...inv.files, 'a.spec.ts': 3 },
          tests: [...inv.tests, { ...first, title: 'copy' }],
        };
      },
      'duplicate inventory test id',
    ],
    [
      'file count',
      (inv: Inventory) => ({ ...inv, files: { ...inv.files, 'a.spec.ts': 9 } }),
      'files count for a.spec.ts',
    ],
    [
      'project count',
      (inv: Inventory) => ({ ...inv, projects: { ...inv.projects, mobile: 9 } }),
      'projects count for mobile',
    ],
    [
      'bad expected status',
      (inv: Inventory) => ({
        ...inv,
        tests: inv.tests.map((entry, index) =>
          index === 0 ? { ...entry, expectedStatus: 'other' } : entry,
        ),
      }),
      'unsupported expectedStatus',
    ],
    [
      'id does not match project and spec id',
      (inv: Inventory) => ({
        ...inv,
        tests: inv.tests.map((entry, index) => (index === 0 ? { ...entry, id: 'wrong' } : entry)),
      }),
      'does not match project:specId',
    ],
  ])('shape validation rejects %s', (_name, mutate, expectedError) => {
    const errors = validateInventoryShape(mutate(fixtureInventory()));
    expect(errors.join('\n')).toContain(expectedError);
  });
});

describe('result validation', () => {
  it('accepts exact identities including inventory-declared skips', () => {
    const result = validateResults(fixtureInventory(), actualReport(fixtureTests));
    expect(result).toMatchObject({
      ok: true,
      errors: [],
      summary: {
        suite: 'fixture',
        expected: 3,
        actual: 3,
        resultEntries: 3,
        passed: 2,
        skipped: 1,
        failed: 0,
        files: 2,
      },
    });
  });

  it('rejects expected failures (test.fail) instead of allowing hidden failures', () => {
    const expectedFailures = fixtureTests.map((entry) =>
      entry.id === 'a' ? { ...entry, expectedStatus: 'failed' } : entry,
    );
    expect(() => inventoryFromReport(listReport(expectedFailures), 'expected-failure')).toThrow(
      'Expected failures (test.fail) are not allowed',
    );
    const inventory = fixtureInventory();
    const withFailure = {
      ...inventory,
      tests: inventory.tests.map((entry, index) =>
        index === 0 ? { ...entry, expectedStatus: 'failed' } : entry,
      ),
    } as unknown as Inventory;
    expect(validateInventoryShape(withFailure).join('\n')).toContain('unsupported expectedStatus');
    const tests = fixtureTests.map((entry) =>
      entry.id === 'a' ? { ...entry, status: 'expected', results: [{ status: 'failed' }] } : entry,
    );
    const result = validateResults(inventory, actualReport(tests));
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('non-passed result');
  });

  it('rejects unexpected skips when inventory expects execution', () => {
    const tests = fixtureTests.map((entry) =>
      entry.id === 'a' ? { ...entry, status: 'skipped', results: [{ status: 'skipped' }] } : entry,
    );
    const result = validateResults(fixtureInventory(), actualReport(tests));
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('unexpected skip: chromium:a');
  });

  it('accepts runtime conditional skips only for allowlisted identities with non-empty annotations', () => {
    const entries = fixtureTests.map((entry) =>
      entry.id === 'a' ? { ...entry, status: 'skipped', results: [{ status: 'skipped' }] } : entry,
    );
    const report = actualReport(entries, { expected: 1, skipped: 2, unexpected: 0, flaky: 0 }) as {
      suites: Array<{ specs: Array<{ tests: Array<Record<string, unknown>> }> }>;
    };
    const spec = report.suites[0]?.specs.find((candidate) =>
      (candidate.tests[0]?.['results'] as Array<{ status: string }>).some((r) => r.status === 'skipped'),
    );
    const test = spec?.tests[0];
    expect(test).toBeTruthy();
    if (!test) return;
    test['expectedStatus'] = 'skipped';
    test['annotations'] = [{ type: 'skip', description: 'desktop only' }];
    const noAllowlist = validateResults(fixtureInventory(), report);
    expect(noAllowlist.ok).toBe(false);
    expect(noAllowlist.errors.join('\n')).toContain('unexpected skip: chromium:a');

    const allowlist = new Set(['chromium:a']);
    const result = validateResults(fixtureInventory(), report, allowlist);
    expect(result.ok, result.errors.join('\n')).toBe(true);
    expect(result.summary).toMatchObject({ expected: 3, actual: 3, passed: 1, skipped: 2 });

    test['annotations'] = [{ type: 'skip', description: '   ' }];
    const blankDescription = validateResults(fixtureInventory(), report, allowlist);
    expect(blankDescription.ok).toBe(false);
    expect(blankDescription.errors.join('\n')).toContain('unexpected skip: chromium:a');

    test['annotations'] = [{ type: 'skip', description: 'desktop only' }];
    test['expectedStatus'] = 'passed';
    const undeclared = validateResults(fixtureInventory(), report, allowlist);
    expect(undeclared.ok).toBe(false);
    expect(undeclared.errors.join('\n')).toContain('unexpected skip: chromium:a');
  });

  it('rejects a skipped inventory test that executed', () => {
    const tests = fixtureTests.map((entry) =>
      entry.id === 'b' ? { ...entry, status: 'expected', results: [{ status: 'passed' }] } : entry,
    );
    const result = validateResults(fixtureInventory(), actualReport(tests));
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('expected skip but got status=expected');
  });

  it('rejects missing, extra and duplicate test identities', () => {
    const missing = validateResults(
      fixtureInventory(),
      actualReport(fixtureTests.filter((entry) => entry.id !== 'c')),
    );
    expect(missing.ok).toBe(false);
    expect(missing.errors.join('\n')).toContain('missing test result: mobile:c');
    expect(missing.errors.join('\n')).toContain('total mismatch');

    const extra = validateResults(
      fixtureInventory(),
      actualReport([...fixtureTests, { id: 'd', file: 'c.spec.ts', title: 'extra' }]),
    );
    expect(extra.ok).toBe(false);
    expect(extra.errors.join('\n')).toContain('unexpected test result: chromium:d');

    const duplicate = validateResults(
      fixtureInventory(),
      actualReport([...fixtureTests, { id: 'a', file: 'a.spec.ts', title: 'passes' }]),
    );
    expect(duplicate.ok).toBe(false);
    expect(duplicate.errors.join('\n')).toContain('duplicate test result identity: chromium:a');
    expect(duplicate.errors.join('\n')).toContain('total mismatch');
  });

  it('rejects identity mismatches and failed or result-less tests', () => {
    const mismatchTests = fixtureTests.map((entry) =>
      entry.id === 'a' ? { ...entry, title: 'renamed' } : entry,
    );
    const mismatch = validateResults(fixtureInventory(), actualReport(mismatchTests));
    expect(mismatch.ok).toBe(false);
    expect(mismatch.errors.join('\n')).toContain('test identity mismatch for chromium:a');

    const failedTests = fixtureTests.map((entry) =>
      entry.id === 'a'
        ? { ...entry, status: 'unexpected', results: [{ status: 'failed' }] }
        : entry,
    );
    const failed = validateResults(
      fixtureInventory(),
      actualReport(failedTests, { expected: 1, skipped: 1, unexpected: 1, flaky: 0 }),
    );
    expect(failed.ok).toBe(false);
    expect(failed.errors.join('\n')).toContain('test did not pass');
    expect(failed.errors.join('\n')).toContain('non-passed result');
    expect(failed.errors.join('\n')).toContain('stats.unexpected is 1');

    const resultless = fixtureTests.map((entry) =>
      entry.id === 'a' ? { ...entry, results: [] } : entry,
    );
    const noResults = validateResults(fixtureInventory(), actualReport(resultless));
    expect(noResults.ok).toBe(false);
    expect(noResults.errors.join('\n')).toContain(
      'expected exactly one result item, got 0: chromium:a',
    );

    const extraResult = fixtureTests.map((entry) =>
      entry.id === 'a'
        ? { ...entry, results: [{ status: 'passed' }, { status: 'passed' }] }
        : entry,
    );
    const duplicatedResults = validateResults(fixtureInventory(), actualReport(extraResult));
    expect(duplicatedResults.ok).toBe(false);
    expect(duplicatedResults.errors.join('\n')).toContain(
      'expected exactly one result item, got 2: chromium:a',
    );
  });

  it('rejects flaky results that needed a retry', () => {
    const tests = fixtureTests.map((entry) =>
      entry.id === 'a'
        ? {
            ...entry,
            status: 'flaky',
            results: [{ status: 'failed' }, { status: 'passed' }],
          }
        : entry,
    );
    const result = validateResults(
      fixtureInventory(),
      actualReport(tests, { expected: 2, skipped: 1, unexpected: 0, flaky: 1 }),
    );
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('test did not pass (status=flaky): chromium:a');
    expect(result.errors.join('\n')).toContain('stats.flaky is 1');
  });

  it('rejects report errors and stat drift', () => {
    const report = actualReport(fixtureTests, {
      expected: 3,
      skipped: 0,
      unexpected: 0,
      flaky: 0,
    }) as Record<string, unknown>;
    report.errors = [{ message: 'worker crashed' }];
    const result = validateResults(fixtureInventory(), report);
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('report error: worker crashed');
    expect(result.errors.join('\n')).toContain('stats.skipped 0');

    const missingStats = actualReport(fixtureTests) as { stats?: unknown };
    delete missingStats.stats;
    const noStats = validateResults(fixtureInventory(), missingStats);
    expect(noStats.ok).toBe(false);
    expect(noStats.errors.join('\n')).toContain('report stats missing');

    const badStats = validateResults(
      fixtureInventory(),
      actualReport(fixtureTests, { expected: 2, skipped: 1, unexpected: 0 }),
    );
    expect(badStats.ok).toBe(false);
    expect(badStats.errors.join('\n')).toContain('report stats.flaky missing or not an integer');

    const unexpectedStats = validateResults(
      fixtureInventory(),
      actualReport(fixtureTests, { expected: 2, skipped: 1, unexpected: 1, flaky: 0 }),
    );
    expect(unexpectedStats.ok).toBe(false);
    expect(unexpectedStats.errors.join('\n')).toContain('stats.unexpected is 1');

    const expectedStats = validateResults(
      fixtureInventory(),
      actualReport(fixtureTests, { expected: 1, skipped: 1, unexpected: 0, flaky: 0 }),
    );
    expect(expectedStats.ok).toBe(false);
    expect(expectedStats.errors.join('\n')).toContain('report stats.expected 1 does not match');
  });

  it('rejects malformed reports and invalid inventory shape', () => {
    const malformed = validateResults(fixtureInventory(), { nope: true });
    expect(malformed.ok).toBe(false);
    expect(malformed.errors.join('\n')).toContain('no suites array');

    const invalidInventory = { ...fixtureInventory(), total: 99 };
    const invalid = validateResults(invalidInventory, actualReport(fixtureTests));
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.join('\n')).toContain('inventory:');
  });
});

describe('build artifact verification', () => {
  it('hashes a directory deterministically including hidden files and detects tampering or wrong HEAD', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alxnko-ci-inventory-'));
    try {
      mkdirSync(join(dir, 'dist', 'assets'), { recursive: true });
      writeFileSync(join(dir, 'dist', 'index.html'), '<html>ok</html>');
      writeFileSync(join(dir, 'dist', '_headers'), '/*\n  X-Test: 1\n');
      writeFileSync(join(dir, 'dist', 'assets', 'app.js'), 'console.log(1)');
      const dist = join(dir, 'dist');
      const first = hashDirectory(dist);
      const second = hashDirectory(dist);
      expect(first).toEqual(second);
      expect(first.fileCount).toBe(3);
      expect(first.hash).toMatch(/^[0-9a-f]{64}$/);

      const info = createBuildInfo(dist, '0123456789abcdef');
      expect(verifyBuildInfo(dist, info, '0123456789abcdef')).toEqual([]);
      expect(verifyBuildInfo(dist, info, 'fedcba9876543210').join('\n')).toContain(
        'does not match checked-out HEAD',
      );

      writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(2)');
      expect(verifyBuildInfo(dist, info, '0123456789abcdef').join('\n')).toContain('hash mismatch');

      const fresh = createBuildInfo(dist, '0123456789abcdef');
      writeFileSync(join(dist, '_headers'), '/*\n  X-Test: 2\n');
      expect(verifyBuildInfo(dist, fresh, '0123456789abcdef').join('\n')).toContain('hash mismatch');

      const extraFileDist = join(dir, 'extra');
      mkdirSync(extraFileDist);
      writeFileSync(join(extraFileDist, 'index.html'), 'ok');
      const oneFile = createBuildInfo(extraFileDist, '0123456789abcdef');
      writeFileSync(join(extraFileDist, 'new.txt'), 'extra');
      expect(verifyBuildInfo(extraFileDist, oneFile, '0123456789abcdef').join('\n')).toContain(
        'file count mismatch',
      );

      const empty = join(dir, 'empty');
      mkdirSync(empty);
      expect(() => createBuildInfo(empty, '0123456789abcdef')).toThrow('empty');
      expect(() => hashDirectory(join(dir, 'missing'))).toThrow('does not exist');
      expect(() => createBuildInfo(dist, 'not-a-sha')).toThrow('invalid git SHA');

      expect(verifyBuildInfo(dist, { schema: 2 }, '0123456789abcdef').join('\n')).toContain(
        'schema must be 1',
      );
      expect(verifyBuildInfo(dist, null, '0123456789abcdef')).toContain(
        'build info must be an object',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('shard blob verification', () => {
  it('accepts the exact expected shard set and rejects missing or extra blobs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alxnko-ci-shards-'));
    try {
      writeFileSync(join(dir, 'shard-1.zip'), 'one');
      writeFileSync(join(dir, 'shard-2.zip'), 'two');
      expect(verifyShardFiles(dir, 2)).toEqual([]);

      rmSync(join(dir, 'shard-2.zip'));
      expect(verifyShardFiles(dir, 2).join('\n')).toContain('missing shard blob report: shard-2.zip');

      writeFileSync(join(dir, 'shard-2.zip'), 'two');
      writeFileSync(join(dir, 'shard-3.zip'), 'three');
      expect(verifyShardFiles(dir, 2).join('\n')).toContain('unexpected shard blob report: shard-3.zip');

      expect(verifyShardFiles(join(dir, 'missing'), 2).join('\n')).toContain('does not exist');
      expect(verifyShardFiles(dir, 0).join('\n')).toContain('positive integer');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('verify verdict', () => {
  it('passes only when every required child job succeeded', () => {
    const full = evaluateVerifyVerdict(passingResults);
    expect(full.ok).toBe(true);
    expect(full.errors).toEqual([]);
    expect(full.expected).toEqual({ static: 'success', e2e: 'success', 'e2e-report': 'success' });
    expect(full.line).toContain('verify verdict: ok');
    expect(full.line).toContain('static=success e2e=success e2e-report=success');
  });

  it.each([
    ['static failed', { static: 'failure' }, 'static: expected success, got failure'],
    ['e2e skipped', { e2e: 'skipped' }, 'e2e: expected success, got skipped'],
    ['report cancelled', { 'e2e-report': 'cancelled' }, 'e2e-report: expected success, got cancelled'],
    ['e2e missing', { e2e: '' }, 'e2e: expected success, got missing'],
    ['static neutral', { static: 'neutral' }, 'static: expected success, got neutral'],
    ['report unknown', { 'e2e-report': 'bogus' }, 'e2e-report: expected success, got bogus'],
  ])('fails when %s', (_name, override, message) => {
    const verdict = evaluateVerifyVerdict({ ...passingResults, ...override } as VerifyJobResults);
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.join('\n')).toContain(message);
    expect(verdict.line).toContain('verify verdict: failed');
  });

  it('fails for several failed or skipped children at once', () => {
    const verdict = evaluateVerifyVerdict({ static: 'failure', e2e: 'skipped', 'e2e-report': 'skipped' });
    expect(verdict.ok).toBe(false);
    expect(verdict.errors).toHaveLength(3);
  });
});

describe('ci-inventory CLI', () => {
  const script = join(process.cwd(), 'scripts', 'ci-inventory.ts');

  it('exits non-zero for invalid verdict and writes build info', () => {
    const verdict = spawnSync('bun', [script, 'verdict'], {
      cwd: process.cwd(),
      env: { ...process.env, STATIC_RESULT: 'success', E2E_RESULT: 'failure', REPORT_RESULT: 'skipped' },
      encoding: 'utf8',
    });
    expect(verdict.status).not.toBe(0);
    expect(`${verdict.stdout}${verdict.stderr}`).toContain('verify verdict: failed');

    const dir = mkdtempSync(join(tmpdir(), 'alxnko-ci-cli-'));
    try {
      const dist = join(dir, 'dist');
      mkdirSync(dist);
      writeFileSync(join(dist, 'index.html'), '<html>ok</html>');
      const infoPath = join(dir, 'build-info.json');
      const buildInfo = spawnSync(
        'bun',
        [script, 'build-info', '--dist', dist, '--git-sha', '0123456789abcdef', '--out', infoPath],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      expect(buildInfo.status, buildInfo.stderr).toBe(0);
      const parsed = JSON.parse(readFileSync(infoPath, 'utf8'));
      expect(parsed).toMatchObject({ schema: 1, gitSha: '0123456789abcdef', fileCount: 1 });

      const verify = spawnSync(
        'bun',
        [script, 'verify-build', '--dist', dist, '--info', infoPath, '--git-sha', '0123456789abcdef'],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      expect(verify.status, verify.stderr).toBe(0);
      expect(verify.stdout).toContain('build verification ok');

      const wrongHead = spawnSync(
        'bun',
        [script, 'verify-build', '--dist', dist, '--info', infoPath, '--git-sha', 'fedcba9876543210'],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      expect(wrongHead.status).not.toBe(0);
      expect(`${wrongHead.stdout}${wrongHead.stderr}`).toContain('does not match checked-out HEAD');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
