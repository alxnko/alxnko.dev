/*
  CI correctness helpers:
  - write deterministic Playwright test inventory from `playwright test --list --reporter=json`
  - validate executed or merged Playwright JSON reports against that inventory
  - stamp and verify shared offline build artifacts
  - verify the expected shard blob set
  - evaluate the aggregate required `verify` check verdict from child job results
*/
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export type InventoryStatus = 'passed' | 'skipped';

export interface InventoryTest {
  id: string;
  specId: string;
  project: string;
  file: string;
  title: string;
  expectedStatus: InventoryStatus;
}

export interface Inventory {
  schema: 1;
  suite: string;
  total: number;
  skipped: number;
  files: Record<string, number>;
  projects: Record<string, number>;
  tests: InventoryTest[];
}

export interface ActualTestResult {
  id: string;
  specId: string;
  project: string;
  file: string;
  title: string;
  expectedStatus: string;
  status: string;
  annotations: { type: string; description?: string }[];
  results: { status: string }[];
}

export interface ValidationSummary {
  suite: string;
  expected: number;
  actual: number;
  resultEntries: number;
  passed: number;
  skipped: number;
  failed: number;
  files: number;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  summary: ValidationSummary;
}

export interface BuildInfo {
  schema: 1;
  gitSha: string;
  artifactHash: string;
  fileCount: number;
}

export const VERIFY_CHILDREN = ['static', 'e2e', 'e2e-report'] as const;

export type VerifyChild = (typeof VERIFY_CHILDREN)[number];

export type VerifyJobResults = Record<VerifyChild, string>;

export interface VerifyVerdict {
  ok: boolean;
  errors: string[];
  expected: Record<VerifyChild, 'success'>;
  line: string;
}

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Reviewed runtime-dependent skips: Playwright --list cannot evaluate project/fixture
// conditions, so these known project:specId identities are the only ones allowed to skip
// at execution time. Update only with an intentional test change (and non-empty skip/fixme
// annotation); any other skipped test fails CI.
export const ALLOWED_RUNTIME_SKIPS: ReadonlySet<string> = new Set([
  'desktop:3aa4c5b91f4bbc99f382-63dc556997baecf85750',
  'desktop:3aa4c5b91f4bbc99f382-6a4528099e6ecaf21496',
  'desktop:3aa4c5b91f4bbc99f382-e8152fe2dcdd8ee158f9',
  'desktop:3aa4c5b91f4bbc99f382-eec25ccaf474ec3833b8',
  'desktop:aa3ad05f8c0e05077efb-a757909012f492bb8701',
  'desktop:aa3ad05f8c0e05077efb-ee28bc763164628d9f4e',
  'mobile:3aa4c5b91f4bbc99f382-2b7832847b4e3d26cc94',
  'mobile:3aa4c5b91f4bbc99f382-7b1be27d38f0695508a4',
  'mobile:3aa4c5b91f4bbc99f382-b5af8b30cb120ed51534',
  'mobile:c7378edede57f49f8d5c-336c157defef356c5d3b',
  'mobile:dcd1d160ad6ece6e2517-06d657fdeb9377d3e0d5',
  'mobile:f3986e67d50a5ed8c69e-33ce7053b3728b1fd1cb',
  'mobile:f3986e67d50a5ed8c69e-3be465e543528f50606b',
  'mobile:f3986e67d50a5ed8c69e-4ffcae626b4b24e0b48b',
  'mobile:f3986e67d50a5ed8c69e-50cb82765d18e3d601b3',
  'mobile:f3986e67d50a5ed8c69e-510cec5ee2a33ba2d798',
  'mobile:f3986e67d50a5ed8c69e-67e65e717a6b47c75b51',
  'mobile:f3986e67d50a5ed8c69e-6a073e11663b6e13b9d6',
  'mobile:f3986e67d50a5ed8c69e-6a1a8082286a4984ffb2',
  'mobile:f3986e67d50a5ed8c69e-71fc5a753639f98f6ce2',
  'mobile:f3986e67d50a5ed8c69e-ac8816fa89e8c89a99cc',
  'mobile:f3986e67d50a5ed8c69e-b361c39656fb0ccebad3',
  'mobile:f3986e67d50a5ed8c69e-da7139c45846ff38870c',
  'mobile:f3986e67d50a5ed8c69e-dcdd04170c01eec60446',
  'mobile:f3986e67d50a5ed8c69e-f0b8df9bc922b6d29359',
]);

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringField = (object: JsonObject, key: string): string | undefined => {
  const value = object[key];
  return typeof value === 'string' ? value : undefined;
};

const numberField = (object: JsonObject, key: string): number | undefined => {
  const value = object[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const arrayField = (object: JsonObject, key: string): unknown[] => {
  const value = object[key];
  return Array.isArray(value) ? value : [];
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface ParsedReport {
  tests: ActualTestResult[];
  errors: string[];
  stats: JsonObject | undefined;
}

function walkSuite(node: JsonObject, parents: string[], out: ActualTestResult[]): void {
  const nodeFile = stringField(node, 'file');
  const nodeTitle = stringField(node, 'title');
  const isFileSuite = nodeFile !== undefined && nodeTitle === nodeFile;
  const nextParents = nodeTitle && !isFileSuite ? [...parents, nodeTitle] : parents;

  for (const rawSpec of arrayField(node, 'specs')) {
    if (!isObject(rawSpec)) continue;
    const specId = stringField(rawSpec, 'id');
    const specFile = stringField(rawSpec, 'file') ?? nodeFile;
    const specTitle = stringField(rawSpec, 'title');
    if (!specId || !specFile || specTitle === undefined) {
      throw new Error('Playwright JSON report contains a spec without id, file or title');
    }
    const title = [...nextParents, specTitle].join(' > ');
    for (const rawTest of arrayField(rawSpec, 'tests')) {
      if (!isObject(rawTest)) continue;
      const project =
        stringField(rawTest, 'projectName') ?? stringField(rawTest, 'projectId') ?? 'default';
      const expectedStatus = stringField(rawTest, 'expectedStatus') ?? 'passed';
      const status = stringField(rawTest, 'status') ?? '';
      const annotations = arrayField(rawTest, 'annotations').flatMap((rawAnnotation) => {
        if (!isObject(rawAnnotation)) return [];
        const type = stringField(rawAnnotation, 'type');
        if (!type) return [];
        const description = stringField(rawAnnotation, 'description');
        return [description === undefined ? { type } : { type, description }];
      });
      const results = arrayField(rawTest, 'results').flatMap((rawResult) => {
        if (!isObject(rawResult)) return [];
        return [{ status: stringField(rawResult, 'status') ?? 'unknown' }];
      });
      out.push({
        id: `${project}:${specId}`,
        specId,
        project,
        file: specFile,
        title,
        expectedStatus,
        status,
        annotations,
        results,
      });
    }
  }

  for (const child of arrayField(node, 'suites')) {
    if (isObject(child)) walkSuite(child, nextParents, out);
  }
}

export function parsePlaywrightReport(report: unknown): ParsedReport {
  if (!isObject(report)) throw new Error('Playwright JSON report must be an object');
  if (!Array.isArray(report['suites'])) throw new Error('Playwright JSON report has no suites array');
  const errors = arrayField(report, 'errors').map((entry) => {
    if (typeof entry === 'string') return entry;
    if (isObject(entry)) return stringField(entry, 'message') ?? JSON.stringify(entry);
    return JSON.stringify(entry);
  });
  const tests: ActualTestResult[] = [];
  for (const suite of arrayField(report, 'suites')) {
    if (isObject(suite)) walkSuite(suite, [], tests);
  }
  const stats = isObject(report['stats']) ? report['stats'] : undefined;
  return { tests, errors, stats };
}

const inventoryStatus = (raw: string): InventoryStatus => {
  if (raw === 'passed' || raw === 'skipped') return raw;
  if (raw === 'failed') throw new Error('Expected failures (test.fail) are not allowed in the CI inventory');
  throw new Error(`Unsupported Playwright expectedStatus in inventory: ${raw}`);
};

function sortedCounts(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.keys(counts)
      .sort(compareText)
      .map((key) => [key, counts[key] ?? 0]),
  );
}

export function inventoryFromReport(report: unknown, suite: string): Inventory {
  const parsed = parsePlaywrightReport(report);
  if (parsed.errors.length > 0) {
    throw new Error(`Playwright list report has errors: ${parsed.errors.join('; ')}`);
  }
  if (parsed.tests.length === 0) throw new Error(`suite ${suite} listed zero tests`);

  const seen = new Set<string>();
  const tests: InventoryTest[] = [];
  for (const raw of parsed.tests) {
    if (seen.has(raw.id)) throw new Error(`duplicate test identity in list report: ${raw.id}`);
    seen.add(raw.id);
    tests.push({
      id: raw.id,
      specId: raw.specId,
      project: raw.project,
      file: raw.file,
      title: raw.title,
      expectedStatus: inventoryStatus(raw.expectedStatus),
    });
  }
  tests.sort(
    (a, b) =>
      compareText(a.file, b.file) ||
      compareText(a.title, b.title) ||
      compareText(a.project, b.project) ||
      compareText(a.specId, b.specId) ||
      compareText(a.id, b.id),
  );
  const files: Record<string, number> = {};
  const projects: Record<string, number> = {};
  for (const test of tests) {
    files[test.file] = (files[test.file] ?? 0) + 1;
    projects[test.project] = (projects[test.project] ?? 0) + 1;
  }
  return {
    schema: 1,
    suite,
    total: tests.length,
    skipped: tests.filter((test) => test.expectedStatus === 'skipped').length,
    files: sortedCounts(files),
    projects: sortedCounts(projects),
    tests,
  };
}

export function validateInventoryShape(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ['inventory must be an object'];
  if (value['schema'] !== 1) errors.push('schema must be 1');
  const suite = stringField(value, 'suite');
  if (!suite) errors.push('suite must be a non-empty string');
  const total = numberField(value, 'total');
  if (total === undefined || !Number.isInteger(total) || total <= 0) {
    errors.push('total must be a positive integer');
  }
  const skipped = numberField(value, 'skipped');
  if (skipped === undefined || !Number.isInteger(skipped) || skipped < 0) {
    errors.push('skipped must be a non-negative integer');
  }
  const rawTests = value['tests'];
  if (!Array.isArray(rawTests)) {
    errors.push('tests must be an array');
    return errors;
  }
  if (rawTests.length === 0) errors.push('inventory must contain at least one test');
  if (total !== undefined && rawTests.length !== total) {
    errors.push(`total ${total} does not match tests length ${rawTests.length}`);
  }

  const seen = new Set<string>();
  const files: Record<string, number> = {};
  const projects: Record<string, number> = {};
  let skippedTests = 0;
  rawTests.forEach((rawTest, index) => {
    if (!isObject(rawTest)) {
      errors.push(`tests[${index}] must be an object`);
      return;
    }
    const id = stringField(rawTest, 'id');
    const specId = stringField(rawTest, 'specId');
    const project = stringField(rawTest, 'project');
    const file = stringField(rawTest, 'file');
    const title = stringField(rawTest, 'title');
    const expectedStatus = stringField(rawTest, 'expectedStatus');
    if (!id || !specId || !project || !file || title === undefined || !expectedStatus) {
      errors.push(`tests[${index}] has missing or invalid fields`);
      return;
    }
    if (id !== `${project}:${specId}`) {
      errors.push(`tests[${index}] id ${id} does not match project:specId`);
    }
    if (seen.has(id)) errors.push(`duplicate inventory test id: ${id}`);
    seen.add(id);
    if (!['passed', 'skipped'].includes(expectedStatus)) {
      errors.push(`tests[${index}] has unsupported expectedStatus: ${expectedStatus}`);
    } else if (expectedStatus === 'skipped') {
      skippedTests++;
    }
    files[file] = (files[file] ?? 0) + 1;
    projects[project] = (projects[project] ?? 0) + 1;
  });

  if (skipped !== undefined && skipped !== skippedTests) {
    errors.push(`skipped ${skipped} does not match skipped tests ${skippedTests}`);
  }
  const filesValue = value['files'];
  if (!isObject(filesValue)) {
    errors.push('files must be an object');
  } else {
    for (const file of Object.keys(files)) {
      if (numberField(filesValue, file) !== files[file]) {
        errors.push(`files count for ${file} does not match tests`);
      }
    }
    for (const file of Object.keys(filesValue)) {
      if (!(file in files)) errors.push(`files contains unknown file ${file}`);
    }
  }
  const projectsValue = value['projects'];
  if (!isObject(projectsValue)) {
    errors.push('projects must be an object');
  } else {
    for (const project of Object.keys(projects)) {
      if (numberField(projectsValue, project) !== projects[project]) {
        errors.push(`projects count for ${project} does not match tests`);
      }
    }
    for (const project of Object.keys(projectsValue)) {
      if (!(project in projects)) errors.push(`projects contains unknown project ${project}`);
    }
  }
  return errors;
}

export function parseInventory(value: unknown): Inventory {
  const errors = validateInventoryShape(value);
  if (errors.length > 0) throw new Error(`invalid inventory: ${errors.join('; ')}`);
  return value as Inventory;
}

export function validateResults(
  inventory: Inventory,
  report: unknown,
  allowedRuntimeSkips: ReadonlySet<string> = ALLOWED_RUNTIME_SKIPS,
): ValidationResult {
  const errors: string[] = [];
  const inventoryErrors = validateInventoryShape(inventory);
  for (const error of inventoryErrors) errors.push(`inventory: ${error}`);

  let parsed: ParsedReport;
  try {
    parsed = parsePlaywrightReport(report);
  } catch (error) {
    return {
      ok: false,
      errors: [...errors, `report: ${errorText(error)}`],
      summary: {
        suite: inventory.suite,
        expected: inventory.total,
        actual: 0,
        resultEntries: 0,
        passed: 0,
        skipped: 0,
        failed: 0,
        files: 0,
      },
    };
  }
  for (const error of parsed.errors) errors.push(`report error: ${error}`);

  const inventoryById = new Map(inventory.tests.map((test) => [test.id, test]));
  const counts = new Map<string, number>();
  const actualFiles: Record<string, number> = {};
  let resultEntries = 0;
  let passed = 0;
  let skipped = 0;
  let failed = 0;

  for (const actual of parsed.tests) {
    counts.set(actual.id, (counts.get(actual.id) ?? 0) + 1);
    actualFiles[actual.file] = (actualFiles[actual.file] ?? 0) + 1;
    resultEntries += actual.results.length;
    if (actual.status === 'expected') passed++;
    else if (actual.status === 'skipped') skipped++;
    else if (actual.status !== 'flaky') failed++;

    const expected = inventoryById.get(actual.id);
    if (!expected) {
      errors.push(`unexpected test result: ${actual.id} (${actual.file}: ${actual.title})`);
      continue;
    }
    if (
      actual.file !== expected.file ||
      actual.project !== expected.project ||
      actual.title !== expected.title
    ) {
      errors.push(
        `test identity mismatch for ${actual.id}: report=${actual.project}|${actual.file}|${actual.title} inventory=${expected.project}|${expected.file}|${expected.title}`,
      );
    }
    if (actual.results.length !== 1) {
      errors.push(`expected exactly one result item, got ${actual.results.length}: ${actual.id}`);
    }
    if (expected.expectedStatus === 'skipped') {
      if (actual.status !== 'skipped') {
        errors.push(`expected skip but got status=${actual.status || 'unknown'}: ${actual.id}`);
      }
      if (actual.results.some((result) => result.status !== 'skipped')) {
        errors.push(`expected skipped results for ${actual.id}`);
      }
    } else if (expected.expectedStatus === 'passed') {
      const declaredRuntimeSkip =
        actual.status === 'skipped' &&
        actual.expectedStatus === 'skipped' &&
        allowedRuntimeSkips.has(actual.id) &&
        actual.annotations.some(
          (annotation) =>
            (annotation.type === 'skip' || annotation.type === 'fixme') &&
            typeof annotation.description === 'string' &&
            annotation.description.trim().length > 0,
        );
      if (declaredRuntimeSkip) {
        // Playwright --list cannot evaluate project/fixture-dependent test.skip() calls; accept only
        // reviewed allowlisted identities whose executed report records a non-empty skip/fixme
        // annotation.
        if (actual.results.some((result) => result.status !== 'skipped')) {
          errors.push(`declared runtime skip has non-skipped result: ${actual.id}`);
        }
      } else {
        if (actual.status === 'skipped') {
          errors.push(`unexpected skip: ${actual.id} (${expected.file}: ${expected.title})`);
        } else if (actual.status !== 'expected') {
          errors.push(`test did not pass (status=${actual.status || 'unknown'}): ${actual.id}`);
        }
        if (actual.results.some((result) => result.status !== 'passed')) {
          errors.push(`test has a non-passed result: ${actual.id}`);
        }
      }
    }
  }

  for (const [id, count] of counts) {
    if (count > 1) errors.push(`duplicate test result identity: ${id} (${count} entries)`);
  }
  for (const expected of inventory.tests) {
    if (!counts.has(expected.id)) {
      errors.push(`missing test result: ${expected.id} (${expected.file}: ${expected.title})`);
    }
  }

  const actualTotal = parsed.tests.length;
  if (actualTotal !== inventory.total) {
    errors.push(`total mismatch: expected ${inventory.total}, got ${actualTotal}`);
  }
  if (resultEntries !== actualTotal) {
    errors.push(`result item count mismatch: expected ${actualTotal}, got ${resultEntries}`);
  }
  const expectedFiles = inventory.files;
  for (const file of Object.keys(expectedFiles)) {
    const actualCount = actualFiles[file] ?? 0;
    if (actualCount !== expectedFiles[file]) {
      errors.push(
        `file count mismatch for ${file}: expected ${expectedFiles[file]}, got ${actualCount}`,
      );
    }
  }
  for (const [file, actualCount] of Object.entries(actualFiles)) {
    if (!(file in expectedFiles)) errors.push(`unexpected file result: ${file} (${actualCount})`);
  }

  if (!isObject(parsed.stats)) {
    errors.push('report stats missing');
  } else {
    const stats = parsed.stats;
    const integerField = (key: string): number | undefined => {
      const value = stats[key];
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        errors.push(`report stats.${key} missing or not an integer`);
        return undefined;
      }
      return value;
    };
    const unexpected = integerField('unexpected');
    const flaky = integerField('flaky');
    const statsSkipped = integerField('skipped');
    const statsExpected = integerField('expected');
    if (unexpected !== undefined && unexpected !== 0) {
      errors.push(`report stats.unexpected is ${unexpected}`);
    }
    if (flaky !== undefined && flaky !== 0) errors.push(`report stats.flaky is ${flaky}`);
    if (statsSkipped !== undefined && statsSkipped !== skipped) {
      errors.push(`report stats.skipped ${statsSkipped} does not match actual skipped ${skipped}`);
    }
    if (statsExpected !== undefined && statsExpected !== passed) {
      errors.push(`report stats.expected ${statsExpected} does not match actual expected ${passed}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      suite: inventory.suite,
      expected: inventory.total,
      actual: actualTotal,
      resultEntries,
      passed,
      skipped,
      failed,
      files: Object.keys(actualFiles).length,
    },
  };
}

function collectFiles(dir: string, base: string, out: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    compareText(a.name, b.name),
  );
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, base, out);
    else if (entry.isFile()) out.push(relative(base, full).split(sep).join('/'));
    else throw new Error(`unsupported entry in build artifact: ${full}`);
  }
}

export function hashDirectory(dir: string): { hash: string; fileCount: number } {
  if (!existsSync(dir)) throw new Error(`directory does not exist: ${dir}`);
  if (!statSync(dir).isDirectory()) throw new Error(`not a directory: ${dir}`);
  const files: string[] = [];
  collectFiles(dir, dir, files);
  files.sort(compareText);
  const digest = createHash('sha256');
  for (const file of files) {
    digest.update(file);
    digest.update('\0');
    digest.update(readFileSync(join(dir, ...file.split('/'))));
    digest.update('\0');
  }
  return { hash: digest.digest('hex'), fileCount: files.length };
}

export function createBuildInfo(dist: string, gitSha: string): BuildInfo {
  if (!/^[0-9a-f]{7,64}$/i.test(gitSha)) throw new Error(`invalid git SHA: ${gitSha}`);
  const { hash, fileCount } = hashDirectory(dist);
  if (fileCount === 0) throw new Error(`build artifact directory is empty: ${dist}`);
  return { schema: 1, gitSha, artifactHash: hash, fileCount };
}

export function verifyBuildInfo(dist: string, value: unknown, expectedGitSha: string): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ['build info must be an object'];
  if (value['schema'] !== 1) errors.push('build info schema must be 1');
  const gitSha = stringField(value, 'gitSha');
  if (!gitSha) errors.push('build info gitSha is missing');
  else if (gitSha !== expectedGitSha) {
    errors.push(
      `build artifact git SHA ${gitSha} does not match checked-out HEAD ${expectedGitSha}`,
    );
  }
  const artifactHash = stringField(value, 'artifactHash');
  if (!artifactHash || !/^[0-9a-f]{64}$/.test(artifactHash)) {
    errors.push('build info artifactHash is not a sha256 hex digest');
  }
  const fileCount = numberField(value, 'fileCount');
  if (fileCount === undefined || !Number.isInteger(fileCount) || fileCount <= 0) {
    errors.push('build info fileCount must be a positive integer');
  }
  try {
    const digest = hashDirectory(dist);
    if (artifactHash && digest.hash !== artifactHash) {
      errors.push(`build artifact hash mismatch: expected ${artifactHash}, got ${digest.hash}`);
    }
    if (fileCount !== undefined && digest.fileCount !== fileCount) {
      errors.push(
        `build artifact file count mismatch: expected ${fileCount}, got ${digest.fileCount}`,
      );
    }
  } catch (error) {
    errors.push(`build artifact verification failed: ${errorText(error)}`);
  }
  return errors;
}

export function verifyShardFiles(dir: string, shards: number): string[] {
  if (!Number.isInteger(shards) || shards < 1) return ['shards must be a positive integer'];
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return [`shard directory does not exist: ${dir}`];
  }
  const errors: string[] = [];
  const expected = new Set<string>();
  for (let shard = 1; shard <= shards; shard++) {
    const name = `shard-${shard}.zip`;
    expected.add(name);
    const file = join(dir, name);
    if (!existsSync(file) || !statSync(file).isFile()) {
      errors.push(`missing shard blob report: ${name}`);
    }
  }
  const actualZips = readdirSync(dir)
    .filter((name) => name.endsWith('.zip'))
    .sort(compareText);
  for (const name of actualZips) {
    if (!expected.has(name)) errors.push(`unexpected shard blob report: ${name}`);
  }
  return errors;
}

export function evaluateVerifyVerdict(results: VerifyJobResults): VerifyVerdict {
  const errors: string[] = [];
  const expected: Record<VerifyChild, 'success'> = {
    static: 'success',
    e2e: 'success',
    'e2e-report': 'success',
  };
  for (const job of VERIFY_CHILDREN) {
    const actual = results[job] || 'missing';
    if (actual !== 'success') errors.push(`${job}: expected success, got ${actual}`);
  }
  const ok = errors.length === 0;
  const actualPairs = VERIFY_CHILDREN.map((job) => `${job}=${results[job] || 'missing'}`).join(' ');
  const header = `verify verdict: ${ok ? 'ok' : 'failed'} ${actualPairs}`;
  const line = ok ? header : `${header}\n${errors.map((error) => `error: ${error}`).join('\n')}`;
  return { ok, errors, expected, line };
}

function readJsonFile(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`failed to read ${path}: ${errorText(error)}`, { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`invalid JSON in ${path}: ${errorText(error)}`, { cause: error });
  }
}

function writeJsonFile(path: string, value: unknown): void {
  const resolved = resolve(path);
  mkdirSync(dirname(resolved), { recursive: true });
  writeFileSync(resolved, `${JSON.stringify(value, null, 2)}\n`);
}

function runPlaywrightList(): unknown {
  const result = spawnSync(
    'bunx',
    ['playwright', 'test', '--list', '--reporter=json'],
    {
      cwd: ROOT,
      env: process.env,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
    },
  );
  if (result.error) throw new Error(`failed to run playwright --list: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stdout}\n${result.stderr}`.trim().split('\n').slice(-8).join('\n');
    throw new Error(`playwright --list failed (exit ${result.status}):\n${detail}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `playwright --list did not emit JSON: ${errorText(error)}; output starts: ${result.stdout.slice(0, 200)}`,
      { cause: error },
    );
  }
}

function flagValue(args: string[], name: string): string {
  const index = args.indexOf(name);
  if (index < 0) throw new Error(`missing required argument ${name}`);
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`missing value for ${name}`);
  return value;
}

function usage(): void {
  console.log(
    [
      'usage: bun scripts/ci-inventory.ts <command> [options]',
      '  write --out <file>',
      '  validate --inventory <file> --report <file>',
      '  build-info --dist <dir> --git-sha <sha> --out <file>',
      '  verify-build --dist <dir> --info <file> --git-sha <sha>',
      '  verify-shards --dir <dir> --shards <count>',
      '  verdict  (env: STATIC_RESULT, E2E_RESULT, REPORT_RESULT)',
    ].join('\n'),
  );
}

async function main(argv: string[]): Promise<void> {
  const [command, ...args] = argv;
  if (!command || command === '--help' || command === '-h') {
    usage();
    return;
  }
  if (command === 'write') {
    const out = flagValue(args, '--out');
    const inventory = inventoryFromReport(runPlaywrightList(), 'e2e');
    writeJsonFile(out, inventory);
    console.log(
      `inventory e2e: total=${inventory.total} files=${Object.keys(inventory.files).length} projects=${Object.keys(inventory.projects).join(',')} skipped=${inventory.skipped}`,
    );
    return;
  }
  if (command === 'validate') {
    const inventory = parseInventory(readJsonFile(flagValue(args, '--inventory')));
    const report = readJsonFile(flagValue(args, '--report'));
    const result = validateResults(inventory, report);
    if (!result.ok) {
      for (const error of result.errors) console.error(`inventory validation failed: ${error}`);
      process.exit(1);
    }
    const s = result.summary;
    console.log(
      `inventory validation ok: suite=${s.suite} expected=${s.expected} actual=${s.actual} results=${s.resultEntries} passed=${s.passed} skipped=${s.skipped} failed=${s.failed} files=${s.files}`,
    );
    return;
  }
  if (command === 'build-info') {
    const dist = flagValue(args, '--dist');
    const gitSha = flagValue(args, '--git-sha');
    const out = flagValue(args, '--out');
    const info = createBuildInfo(dist, gitSha);
    writeJsonFile(out, info);
    console.log(
      `build info: gitSha=${info.gitSha} artifactHash=${info.artifactHash} files=${info.fileCount}`,
    );
    return;
  }
  if (command === 'verify-build') {
    const dist = flagValue(args, '--dist');
    const info = readJsonFile(flagValue(args, '--info'));
    const expectedGitSha = flagValue(args, '--git-sha');
    const errors = verifyBuildInfo(dist, info, expectedGitSha);
    if (errors.length > 0) {
      for (const error of errors) console.error(`build verification failed: ${error}`);
      process.exit(1);
    }
    console.log(`build verification ok: gitSha=${expectedGitSha} dist=${dist}`);
    return;
  }
  if (command === 'verify-shards') {
    const dir = flagValue(args, '--dir');
    const rawShards = flagValue(args, '--shards');
    if (!/^\d+$/.test(rawShards)) throw new Error(`invalid shard count: ${rawShards}`);
    const shards = Number(rawShards);
    const errors = verifyShardFiles(dir, shards);
    if (errors.length > 0) {
      for (const error of errors) console.error(`shard verification failed: ${error}`);
      process.exit(1);
    }
    console.log(`shard verification ok: dir=${dir} shards=${shards}`);
    return;
  }
  if (command === 'verdict') {
    const results: VerifyJobResults = {
      static: process.env['STATIC_RESULT'] ?? '',
      e2e: process.env['E2E_RESULT'] ?? '',
      'e2e-report': process.env['REPORT_RESULT'] ?? '',
    };
    const verdict = evaluateVerifyVerdict(results);
    console.log(verdict.line);
    if (!verdict.ok) process.exit(1);
    return;
  }
  throw new Error(`unknown command: ${command}`);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(errorText(error));
    process.exit(1);
  });
}
