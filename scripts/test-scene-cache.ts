#!/usr/bin/env bun
// Fast integration tests for the scene stage cache using stub stage commands.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const cacheScript = join(repo, 'scene', 'cache.py');
const tmp = mkdtempSync(join(tmpdir(), 'scene-cache-test-'));
const root = join(tmp, 'repo');
const work = join(tmp, 'work');
const specPath = join(tmp, 'spec.json');
const logPath = join(tmp, 'calls.log');

function write(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}
function read(path: string) {
  return readFileSync(path, 'utf8');
}
function clearLog() {
  writeFileSync(logPath, '');
}
function calls() {
  return read(logPath).split('\n').filter(Boolean);
}

type RunOpts = {
  spec?: string;
  root?: string;
  work?: string;
  log?: string;
  env?: Record<string, string>;
};

function testEnv(opts: RunOpts = {}) {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of [
    'SCENE_PROFILE',
    'SCENE_FORCE',
    'SCENE_NO_CACHE',
    'SCENE_BAKE_SIZE',
    'SCENE_BAKE_SAMPLES',
    'SCENE_DEVICE',
    'ALXNKO_SCENE_WORK',
  ]) {
    delete env[key];
  }
  return {
    ...env,
    SCENE_CALL_LOG: opts.log ?? logPath,
    ...(opts.env ?? {}),
  };
}

function pythonArgs(profile: string | null, extra: string[], opts: RunOpts) {
  const args = [
    cacheScript,
    'run',
    '--spec',
    opts.spec ?? specPath,
    '--root',
    opts.root ?? root,
    '--work',
    opts.work ?? work,
  ];
  if (profile !== null) args.push('--profile', profile);
  args.push(...extra);
  return args;
}

function run(profile: string | null = 'release', extra: string[] = [], opts: RunOpts = {}) {
  const r = spawnSync('python3', pythonArgs(profile, extra, opts), {
    cwd: repo,
    env: testEnv(opts),
    encoding: 'utf8',
    timeout: 60000,
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: r.stdout ?? '' };
}

function runAsync(profile: string | null, extra: string[], opts: RunOpts = {}) {
  return new Promise<{ status: number | null; out: string; stdout: string }>((resolve) => {
    const child = spawn('python3', pythonArgs(profile, extra, opts), {
      cwd: repo,
      env: testEnv(opts),
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ status: code, out: `${stdout}${stderr}`, stdout }));
  });
}

function entriesAt(workDir: string): Record<string, any> {
  return JSON.parse(read(join(workDir, 'cache', 'index.json'))).entries;
}
function sceneRunLeftovers(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const left: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name.startsWith('scene-run-')) left.push(path);
    if (lstatSync(path).isDirectory()) left.push(...sceneRunLeftovers(path));
  }
  return left;
}
function indexEntries(): Record<string, any> {
  return entriesAt(work);
}
function entryFor(entries: Record<string, any>, stage: string, profile = 'release') {
  const hit = Object.entries(entries).find(([, e]) => e.stage === stage && e.profile === profile);
  assert.ok(hit, `entry for ${stage}/${profile}`);
  return { key: hit[0], meta: hit[1] };
}
function assertHit(out: string, stage: string) {
  assert.match(out, new RegExp(`\\[cache\\] ${stage} hit`), `expected ${stage} hit`);
}
function assertMiss(out: string, stage: string) {
  assert.match(out, new RegExp(`\\[cache\\] ${stage} miss`), `expected ${stage} miss`);
}

try {
  mkdirSync(root, { recursive: true });
  write(join(root, 'source.txt'), 'source-v1\n');
  write(join(root, 'bake.cfg'), 'bake-v1\n');
  write(join(root, 'screen.txt'), 'screen-v1\n');

  write(
    join(root, 'stub.sh'),
    `#!/bin/sh
set -eu
stage="$1"; out="$2"
printf '%s\\n' "$stage" >> "$SCENE_CALL_LOG"
if [ -f "fail-$stage" ]; then
  mkdir -p "$(dirname "$out")"
  printf 'partial-%s\\n' "$stage" > "$out"
  exit 42
fi
incoming="$ALXNKO_SCENE_WORK"
case "$stage" in
  build)
    cat source.txt > "$out"
    if [ -f "mutate-build" ]; then printf 'mutated\\n' >> source.txt; fi
    ;;
  bake)
    { cat "$incoming/built.txt"; printf 'bake:%s:%s:%s:%s:%s\\n' "\${SCENE_PROFILE:-}" "\${SCENE_SETTING_SIZE:-}" "\${SCENE_SETTING_SAMPLES:-}" "\${SCENE_SETTING_DEVICE:-}" "$(cat bake.cfg)"; } > "$out"
    ;;
  export)
    { cat "$incoming/baked.txt"; printf 'export\\n'; } > "$out"
    ;;
  screens)
    cp screen.txt "$out"
    ;;
  package)
    mkdir -p "$(dirname "$out")/scene"
    body="$(cat "$incoming/exported.txt")|$(cat "$incoming/screens.txt")"
    hash="$(printf '%s' "$body" | sha256sum | cut -c1-8)"
    printf '%s\\n' "$body" > "$out"
    printf '%s\\n' "$body" > "$(dirname "$out")/scene/asset-$hash.bin"
    printf '{"asset":"asset-%s.bin","og":"/og.png"}\\n' "$hash" > "$(dirname "$out")/scene/manifest.json"
    ;;
  verify)
    cat "$incoming/out/scene/manifest.json" > "$out"
    ;;
esac
`,
  );

  const tool = ['sh', '-c', 'printf stub-tool-v1'];
  const spec = {
    profiles: {
      preview: { size: 1024, samples: 64, device: 'GPU' },
      release: { size: 4096, samples: 512, device: 'GPU' },
    },
    default_profile: 'release',
    stages: [
      {
        name: 'build',
        command: ['sh', 'stub.sh', 'build', '{work}/built.txt'],
        inputs: ['source.txt'],
        tools: { sh: tool },
        outputs: ['built.txt'],
      },
      {
        name: 'bake',
        command: ['sh', 'stub.sh', 'bake', '{work}/baked.txt'],
        inputs: ['bake.cfg'],
        profile_settings: ['size', 'samples', 'device'],
        tools: { sh: tool },
        upstream: [{ stage: 'build', paths: ['built.txt'] }],
        outputs: ['baked.txt'],
      },
      {
        name: 'export',
        command: ['sh', 'stub.sh', 'export', '{work}/exported.txt'],
        tools: { sh: tool },
        upstream: [{ stage: 'bake', paths: ['baked.txt'] }],
        outputs: ['exported.txt'],
      },
      {
        name: 'screens',
        command: ['sh', 'stub.sh', 'screens', '{work}/screens.txt'],
        inputs: ['screen.txt'],
        tools: { sh: tool },
        outputs: ['screens.txt'],
      },
      {
        name: 'package',
        command: ['sh', 'stub.sh', 'package', '{work}/out/og.bin'],
        tools: { sh: tool },
        upstream: [
          { stage: 'export', paths: ['exported.txt'] },
          { stage: 'screens', paths: ['screens.txt'] },
        ],
        outputs: [
          { path: 'out/scene', mirror: false, kind: 'dir' },
          { path: 'out/og.bin', mirror: false },
        ],
      },
      {
        name: 'verify',
        command: ['sh', 'stub.sh', 'verify', '{work}/verify.txt'],
        tools: { sh: tool },
        upstream: [{ stage: 'package', paths: ['out/scene', 'out/og.bin'] }],
        outputs: ['verify.txt'],
      },
    ],
    publish: {
      stage: 'package',
      scene_dir: 'out/scene',
      og: 'out/og.bin',
      public_scene: 'public/scene',
      public_og: 'public/og.bin',
    },
  };
  write(specPath, JSON.stringify(spec, null, 2));

  // 1) first run: all misses, outputs cached + published; directory mirror:false works
  clearLog();
  let r = run('release');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(calls(), ['build', 'bake', 'export', 'screens', 'package', 'verify']);
  for (const s of ['build', 'bake', 'export', 'screens', 'package', 'verify']) assertMiss(r.out, s);
  assert.ok(existsSync(join(work, 'cache', 'index.json')), 'cache index written');
  assert.equal(Object.keys(indexEntries()).length, 6, 'six cache entries');
  const firstManifest = read(join(root, 'public', 'scene', 'manifest.json'));
  assert.ok(firstManifest.includes('asset-'));
  assert.ok(!existsSync(join(work, 'out')), 'mirror:false directory output is not mirrored');
  assert.ok(existsSync(join(work, 'baked.txt')), 'mirror:true file output is mirrored');

  // 2) second run: all hits, no stage execution, publish hit
  clearLog();
  r = run('release');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(calls(), [], 'second run executes no stage');
  for (const s of ['build', 'bake', 'export', 'screens', 'package', 'verify']) assertHit(r.out, s);
  assert.match(r.out, /\[cache\] publish hit/);
  assert.equal(read(join(root, 'public', 'scene', 'manifest.json')), firstManifest);

  // publish removes stale hashed files even when all stages hit
  const stalePublic = join(root, 'public', 'scene', 'desk.deadbeef.glb');
  write(stalePublic, 'stale\n');
  r = run('release');
  assert.equal(r.status, 0, r.out);
  assert.ok(!existsSync(stalePublic), 'stale public artifact removed');
  assert.match(r.out, /\[publish\] removed stale desk\.deadbeef\.glb/);

  // stale temps from a killed run are cleaned after acquiring the lock
  const staleDirs = [
    join(work, 'cache', 'tmp', 'work-old-stage'),
    join(work, 'cache', 'tmp', 'entry-old'),
    join(work, 'cache', 'tmp', 'old-deadbeef'),
    join(work, 'cache', 'tmp', 'scene-run-old'),
    join(work, 'scene-run-old'),
  ];
  for (const dir of staleDirs) write(join(dir, 'leftover'), 'x\n');
  const staleFiles = [
    join(work, '.baked.txt.tmp-dead'),
    join(work, 'cache', '.index-dead.tmp'),
    join(root, 'public', 'scene', '.manifest.json.tmp-dead'),
  ];
  for (const file of staleFiles) write(file, 'x\n');
  r = run('release');
  assert.equal(r.status, 0, r.out);
  for (const path of [...staleDirs, ...staleFiles]) {
    assert.ok(!existsSync(path), `stale temp cleaned: ${path}`);
  }

  // 3) source change invalidates build + downstream only, not screens
  write(join(root, 'source.txt'), 'source-v2\n');
  clearLog();
  r = run('release');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(calls(), ['build', 'bake', 'export', 'package', 'verify']);
  assertHit(r.out, 'screens');
  const v2Manifest = read(join(root, 'public', 'scene', 'manifest.json'));
  assert.notEqual(v2Manifest, firstManifest);

  // 4) corrupt one entry artifact + delete another entry: both rebuild
  let entries = indexEntries();
  const activeEntry = (stage: string, artifact: string, expected: string) => {
    const hit = Object.entries(entries).find(
      ([key, e]) =>
        e.stage === stage &&
        e.profile === 'release' &&
        existsSync(join(work, 'cache', 'entries', key, 'files', artifact)) &&
        read(join(work, 'cache', 'entries', key, 'files', artifact)) === expected,
    );
    assert.ok(hit, `active entry for ${stage}/${artifact}`);
    return { key: hit[0], meta: hit[1] };
  };
  const bakeEntry = activeEntry('bake', 'baked.txt', read(join(work, 'baked.txt')));
  const screensEntry = activeEntry('screens', 'screens.txt', read(join(work, 'screens.txt')));
  write(join(work, 'cache', 'entries', bakeEntry.key, 'files', 'baked.txt'), 'CORRUPT\n');
  rmSync(join(work, 'cache', 'entries', screensEntry.key), { recursive: true, force: true });
  clearLog();
  r = run('release');
  assert.equal(r.status, 0, r.out);
  assertMiss(r.out, 'bake');
  assertMiss(r.out, 'screens');
  assert.ok(calls().includes('bake') && calls().includes('screens'));
  assert.equal(
    read(join(work, 'cache', 'entries', bakeEntry.key, 'files', 'baked.txt')),
    read(join(work, 'baked.txt')),
  );
  assert.match(read(join(work, 'cache', 'entries', bakeEntry.key, 'files', 'baked.txt')), /bake:/);
  assert.equal(read(join(root, 'public', 'scene', 'manifest.json')), v2Manifest);

  // 5) profile difference gets distinct cache keys and reruns stages
  const entriesBeforePreview = Object.keys(indexEntries()).length;
  clearLog();
  r = run('preview');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(calls(), ['build', 'bake', 'export', 'screens', 'package', 'verify']);
  entries = indexEntries();
  assert.equal(Object.keys(entries).length, entriesBeforePreview + 6, 'preview and release entries coexist');
  for (const stage of ['build', 'bake', 'export', 'screens', 'package', 'verify']) {
    assert.notEqual(entryFor(entries, stage, 'preview').key, entryFor(entries, stage, 'release').key);
  }
  assert.notEqual(read(join(root, 'public', 'scene', 'manifest.json')), v2Manifest); // preview output differs
  // different profile settings changed output, and preview second run is all hits
  clearLog();
  r = run('preview');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(calls(), []);
  for (const s of ['build', 'bake', 'export', 'screens', 'package', 'verify']) assertHit(r.out, s);

  // 6) failed stage (after partial write) leaves previous mirror, cache and public untouched
  const goodBaked = read(join(work, 'baked.txt'));
  const goodManifest = read(join(root, 'public', 'scene', 'manifest.json'));
  const entriesBeforeFailure = indexEntries();
  write(join(root, 'bake.cfg'), 'bake-v2\n');
  write(join(root, 'fail-bake'), '');
  clearLog();
  r = run('preview');
  assert.notEqual(r.status, 0, 'bake failure must fail pipeline');
  assert.ok(calls().includes('bake'));
  assert.ok(!r.out.includes('!! !!'), `single failure prefix: ${r.out}`);
  assert.equal(read(join(work, 'baked.txt')), goodBaked, 'previous mirrored artifact preserved');
  assert.equal(read(join(root, 'public', 'scene', 'manifest.json')), goodManifest, 'public preserved');
  const entriesAfterFailure = indexEntries();
  assert.equal(Object.keys(entriesAfterFailure).length, Object.keys(entriesBeforeFailure).length, 'failed bake stores no new cache entry');
  assert.equal(entryFor(entriesAfterFailure, 'bake', 'preview').key, entryFor(entriesBeforeFailure, 'bake', 'preview').key);
  rmSync(join(root, 'fail-bake'));
  write(join(root, 'bake.cfg'), 'bake-v1\n');

  // 7) failure in validation stage after package succeeded keeps public untouched
  write(join(root, 'screen.txt'), 'screen-v2\n');
  write(join(root, 'fail-verify'), '');
  clearLog();
  r = run('preview');
  assert.notEqual(r.status, 0, 'verify failure must fail pipeline');
  assert.ok(calls().includes('package') && calls().includes('verify'));
  assert.equal(read(join(root, 'public', 'scene', 'manifest.json')), goodManifest, 'public only published after verify');
  rmSync(join(root, 'fail-verify'));

  // 8) declared input changed during a stage run is rejected before publishing
  const goodBuilt = read(join(work, 'built.txt'));
  const entriesBeforeMutation = indexEntries();
  write(join(root, 'source.txt'), 'source-v3\n');
  write(join(root, 'mutate-build'), '');
  clearLog();
  r = run('release');
  assert.notEqual(r.status, 0, 'input mutation during stage must fail pipeline');
  assert.ok(calls().includes('build'));
  assert.match(r.out, /inputs, tools, or upstream changed during run/);
  assert.ok(!r.out.includes('!! !!'), `single failure prefix: ${r.out}`);
  assert.equal(read(join(work, 'built.txt')), goodBuilt, 'mutated run did not mirror output');
  assert.equal(Object.keys(indexEntries()).length, Object.keys(entriesBeforeMutation).length, 'mutated run stored no entry');
  rmSync(join(root, 'mutate-build'));
  r = run('release');
  assert.equal(r.status, 0, r.out);
  assert.ok(Object.keys(indexEntries()).length > Object.keys(entriesBeforeMutation).length, 'next run caches new key');
  assert.equal(read(join(work, 'built.txt')), read(join(root, 'source.txt')));

  // 9) lock wait: a concurrent run waits and reuses the first run's cache entry
  {
    const cRoot = join(tmp, 'concurrent-repo');
    const cWork = join(tmp, 'concurrent-work');
    const cSpec = join(tmp, 'concurrent-spec.json');
    const cLog = join(tmp, 'concurrent-calls.log');
    const marker = join(tmp, 'concurrent-started');
    mkdirSync(cRoot, { recursive: true });
    write(join(cRoot, 'source.txt'), 'v1\n');
    write(
      join(cRoot, 'slow.sh'),
      `#!/bin/sh
set -eu
printf 'slow\\n' >> "$SCENE_CALL_LOG"
touch "$SCENE_STARTED_MARKER"
sleep 0.8
cat source.txt > "$1"
`,
    );
    chmodSync(join(cRoot, 'slow.sh'), 0o755);
    write(
      cSpec,
      JSON.stringify({
        profiles: { release: {} },
        default_profile: 'release',
        stages: [
          {
            name: 'slow',
            command: ['sh', 'slow.sh', '{work}/out.txt'],
            inputs: ['source.txt'],
            tools: { sh: tool },
            outputs: ['out.txt'],
          },
        ],
      }),
    );
    const opts = { spec: cSpec, root: cRoot, work: cWork, log: cLog, env: { SCENE_STARTED_MARKER: marker } };
    const first = runAsync('release', [], opts);
    for (let i = 0; i < 100 && !existsSync(marker); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(existsSync(marker), 'first run started its slow stage');
    const second = runAsync('release', [], opts);
    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1.status, 0, r1.out);
    assert.equal(r2.status, 0, r2.out);
    assert.match(r2.out, /waiting for another scene run \(lock\)/);
    assertHit(r2.out, 'slow');
    assert.deepEqual(read(cLog).split('\n').filter(Boolean), ['slow']);
  }

  // 10) env/profile overrides, --force, --no-cache, tool hash and stage env in keys
  {
    const eRoot = join(tmp, 'env-repo');
    const eWork = join(tmp, 'env-work');
    const eSpec = join(tmp, 'env-spec.json');
    mkdirSync(eRoot, { recursive: true });
    write(join(eRoot, 'source.txt'), 'env-v1\n');
    const stubTool = join(eRoot, 'stub-tool.sh');
    write(stubTool, "#!/bin/sh\nprintf 'stub-tool-v1\\n'\n");
    chmodSync(stubTool, 0o755);
    const envSpec = () => ({
      profiles: {
        preview: { bake_size: 1024, bake_samples: 64, device: 'GPU' },
        release: { bake_size: 4096, bake_samples: 512, device: 'GPU' },
      },
      default_profile: 'release',
      stages: [
        {
          name: 'one',
          command: [
            'sh',
            '-c',
            'printf "%s|%s|%s|%s|%s|%s\\n" "${SCENE_PROFILE:-}" "$SCENE_SETTING_BAKE_SIZE" "$SCENE_SETTING_BAKE_SAMPLES" "$SCENE_SETTING_DEVICE" "$MY_ENV" "$SCENE_SETTING_MY_SETTING" > "$1"',
            'sh',
            '{work}/out.txt',
          ],
          inputs: ['source.txt'],
          settings: { my_setting: 's1' },
          profile_settings: ['bake_size', 'bake_samples', 'device'],
          env: { MY_ENV: 'env-v1' },
          tools: { stub: [stubTool, '--version'] },
          outputs: ['out.txt'],
        },
      ],
    });
    write(eSpec, JSON.stringify(envSpec(), null, 2));
    const baseEnv = {
      SCENE_PROFILE: 'preview',
      SCENE_BAKE_SIZE: '123',
      SCENE_BAKE_SAMPLES: '7',
      SCENE_DEVICE: 'CPU',
    };
    const opts = { spec: eSpec, root: eRoot, work: eWork };
    r = run(null, [], { ...opts, env: baseEnv });
    assert.equal(r.status, 0, r.out);
    assertMiss(r.out, 'one');
    assert.equal(read(join(eWork, 'out.txt')), 'preview|123|7|CPU|env-v1|s1\n');
    r = run(null, [], { ...opts, env: baseEnv });
    assert.equal(r.status, 0, r.out);
    assertHit(r.out, 'one');
    assert.equal(Object.keys(entriesAt(eWork)).length, 1);
    // profile env override changes settings/output and cache key
    r = run(null, [], { ...opts, env: { ...baseEnv, SCENE_BAKE_SIZE: '124' } });
    assert.equal(r.status, 0, r.out);
    assertMiss(r.out, 'one');
    assert.equal(read(join(eWork, 'out.txt')), 'preview|124|7|CPU|env-v1|s1\n');
    assert.equal(Object.keys(entriesAt(eWork)).length, 2);
    // --force reruns without adding entries
    r = run('preview', ['--force'], { ...opts, env: { SCENE_BAKE_SIZE: '124', SCENE_BAKE_SAMPLES: '7', SCENE_DEVICE: 'CPU' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /\[cache\] one miss .*\(forced\)/);
    assert.equal(Object.keys(entriesAt(eWork)).length, 2);
    // SCENE_FORCE=1 env works too
    r = run('preview', [], { ...opts, env: { SCENE_BAKE_SIZE: '124', SCENE_BAKE_SAMPLES: '7', SCENE_DEVICE: 'CPU', SCENE_FORCE: '1' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /\[cache\] one miss .*\(forced\)/);
    // --no-cache and SCENE_NO_CACHE=1 bypass reads/writes
    r = run('preview', ['--no-cache'], { ...opts, env: { SCENE_BAKE_SIZE: '124', SCENE_BAKE_SAMPLES: '7', SCENE_DEVICE: 'CPU' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /\[cache\] one miss .*\(no-cache\)/);
    assert.equal(Object.keys(entriesAt(eWork)).length, 2);
    assert.deepEqual(sceneRunLeftovers(eWork), [], 'no-cache run removes its ephemeral directory');
    r = run('preview', [], { ...opts, env: { SCENE_BAKE_SIZE: '124', SCENE_BAKE_SAMPLES: '7', SCENE_DEVICE: 'CPU', SCENE_NO_CACHE: '1' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /\[cache\] one miss .*\(no-cache\)/);
    assert.equal(Object.keys(entriesAt(eWork)).length, 2);
    assert.deepEqual(sceneRunLeftovers(eWork), [], 'SCENE_NO_CACHE run removes its ephemeral directory');
    // changed executable with same version line changes key
    write(stubTool, "#!/bin/sh\nprintf 'stub-tool-v1\\n# changed\\n'\n");
    chmodSync(stubTool, 0o755);
    r = run('preview', [], { ...opts, env: { SCENE_BAKE_SIZE: '124', SCENE_BAKE_SAMPLES: '7', SCENE_DEVICE: 'CPU' } });
    assert.equal(r.status, 0, r.out);
    assertMiss(r.out, 'one');
    assert.equal(Object.keys(entriesAt(eWork)).length, 3);
    // changed stage env changes key
    const changed = envSpec();
    changed.stages[0].env.MY_ENV = 'env-v2';
    write(eSpec, JSON.stringify(changed, null, 2));
    r = run('preview', [], { ...opts, env: { SCENE_BAKE_SIZE: '124', SCENE_BAKE_SAMPLES: '7', SCENE_DEVICE: 'CPU' } });
    assert.equal(r.status, 0, r.out);
    assertMiss(r.out, 'one');
    assert.equal(read(join(eWork, 'out.txt')), 'preview|124|7|CPU|env-v2|s1\n');
    assert.equal(Object.keys(entriesAt(eWork)).length, 4);
  }

  // 11) traversal, stage-name validation, and symlink rejection
  {
    const vRoot = join(tmp, 'valid-repo');
    const vWork = join(tmp, 'valid-work');
    const vSpec = join(tmp, 'valid-spec.json');
    mkdirSync(vRoot, { recursive: true });
    write(join(vRoot, 'source.txt'), 'ok\n');
    const stage = (name = 'ok', extra: Record<string, any> = {}) => ({
      name,
      command: ['sh', '-c', 'true'],
      outputs: ['out.txt'],
      ...extra,
    });
    const base = { profiles: { release: {} }, default_profile: 'release' };
    const cases: Array<[string, any, RegExp]> = [
      ['traversal stage name', { ...base, stages: [stage('../evil')] }, /unsafe stage name/],
      ['slash stage name', { ...base, stages: [stage('bad/name')] }, /unsafe stage name/],
      ['duplicate stage names', { ...base, stages: [stage('dup'), stage('dup')] }, /duplicate stage name/],
      ['dot input', { ...base, stages: [stage('ok', { inputs: ['.'] })] }, /unsafe relative path/],
      ['parent input', { ...base, stages: [stage('ok', { inputs: ['../outside.txt'] })] }, /unsafe relative path/],
      ['backslash input', { ...base, stages: [stage('ok', { inputs: ['a\\b'] })] }, /unsafe relative path/],
      ['nul input', { ...base, stages: [stage('ok', { inputs: ['bad\u0000path'] })] }, /unsafe relative path/],
      ['parent output', { ...base, stages: [stage('ok', { outputs: ['../escape'] })] }, /unsafe relative path/],
      ['bad mirror', { ...base, stages: [stage('ok', { outputs: [{ path: 'out.txt', mirror: '..' }] })] }, /unsafe relative path/],
      [
        'parent publish scene',
        {
          ...base,
          stages: [stage()],
          publish: { stage: 'ok', scene_dir: 'scene', public_scene: '../pub' },
        },
        /unsafe relative path/,
      ],
    ];
    for (const [label, badSpec, expected] of cases) {
      write(vSpec, JSON.stringify(badSpec));
      const bad = run('release', [], { spec: vSpec, root: vRoot, work: vWork });
      assert.notEqual(bad.status, 0, label);
      assert.match(bad.out, expected, `${label}: ${bad.out}`);
    }

    // symlinked cache artifact and symlinked entry directory are misses and replaced
    const sRoot = join(tmp, 'symlink-repo');
    const sWork = join(tmp, 'symlink-work');
    const sSpec = join(tmp, 'symlink-spec.json');
    mkdirSync(sRoot, { recursive: true });
    write(join(sRoot, 'source.txt'), 'symlink-v1\n');
    write(join(sRoot, 'copy.sh'), '#!/bin/sh\ncat source.txt > "$1"\n');
    chmodSync(join(sRoot, 'copy.sh'), 0o755);
    write(
      sSpec,
      JSON.stringify({
        profiles: { release: {} },
        default_profile: 'release',
        stages: [
          {
            name: 'one',
            command: ['sh', 'copy.sh', '{work}/out.txt'],
            inputs: ['source.txt'],
            tools: { sh: tool },
            outputs: ['out.txt'],
          },
        ],
      }),
    );
    const sOpts = { spec: sSpec, root: sRoot, work: sWork };
    r = run('release', [], sOpts);
    assert.equal(r.status, 0, r.out);
    let sEntries = entriesAt(sWork);
    const sKey = entryFor(sEntries, 'one').key;
    const sEntry = join(sWork, 'cache', 'entries', sKey);
    const sArtifact = join(sEntry, 'files', 'out.txt');
    const external = join(tmp, 'external-out.txt');
    write(external, read(sArtifact));
    rmSync(sArtifact, { force: true });
    symlinkSync(external, sArtifact);
    r = run('release', [], sOpts);
    assert.equal(r.status, 0, r.out);
    assertMiss(r.out, 'one');
    assert.match(r.out, /symlink artifact/);
    assert.ok(!lstatSync(sArtifact).isSymbolicLink(), 'symlinked artifact replaced by regular file');
    assert.equal(read(sArtifact), 'symlink-v1\n');

    const extEntry = join(tmp, 'external-entry');
    cpSync(sEntry, extEntry, { recursive: true });
    rmSync(sEntry, { recursive: true, force: true });
    symlinkSync(extEntry, sEntry, 'dir');
    r = run('release', [], sOpts);
    assert.equal(r.status, 0, r.out);
    assertMiss(r.out, 'one');
    assert.match(r.out, /symlink entry/);
    assert.ok(!lstatSync(sEntry).isSymbolicLink(), 'symlinked entry directory replaced');
    assert.equal(read(join(sEntry, 'files', 'out.txt')), 'symlink-v1\n');

    // a stage emitting a symlinked declared output is rejected
    const oRoot = join(tmp, 'outlink-repo');
    const oWork = join(tmp, 'outlink-work');
    const oSpec = join(tmp, 'outlink-spec.json');
    mkdirSync(oRoot, { recursive: true });
    write(
      oSpec,
      JSON.stringify({
        profiles: { release: {} },
        default_profile: 'release',
        stages: [
          {
            name: 'evil',
            command: ['sh', '-c', 'ln -s /etc/passwd "$1"', 'sh', '{work}/out.txt'],
            tools: { sh: tool },
            outputs: ['out.txt'],
          },
        ],
      }),
    );
    r = run('release', [], { spec: oSpec, root: oRoot, work: oWork });
    assert.notEqual(r.status, 0, 'symlink output must fail');
    assert.match(r.out, /output is a symlink/);
  }

  // 13) symlink hardening for work/cache/log/public paths and manifest validation
  {
    const makePub = (label: string) => {
      const rDir = join(tmp, `${label}-repo`);
      const wDir = join(tmp, `${label}-work`);
      const sFile = join(tmp, `${label}-spec.json`);
      const lFile = join(tmp, `${label}-calls.log`);
      mkdirSync(rDir, { recursive: true });
      write(join(rDir, 'source.txt'), `${label}-v1\n`);
      write(
        join(rDir, 'pub.sh'),
        `#!/bin/sh
set -eu
printf 'pkg\\n' >> "$SCENE_CALL_LOG"
mkdir -p "$(dirname "$1")/scene"
printf '%s\\n' "asset-$(cat source.txt)" > "$(dirname "$1")/scene/asset.bin"
printf '{"asset":"asset.bin"}\\n' > "$(dirname "$1")/scene/manifest.json"
printf 'og\\n' > "$1"
`,
      );
      chmodSync(join(rDir, 'pub.sh'), 0o755);
      write(
        sFile,
        JSON.stringify({
          profiles: { release: {} },
          default_profile: 'release',
          stages: [
            {
              name: 'pkg',
              command: ['sh', 'pub.sh', '{work}/out/og.bin'],
              inputs: ['source.txt'],
              tools: { sh: tool },
              outputs: [
                { path: 'out/scene', mirror: false, kind: 'dir' },
                { path: 'out/og.bin', mirror: false },
              ],
            },
          ],
          publish: {
            stage: 'pkg',
            scene_dir: 'out/scene',
            og: 'out/og.bin',
            public_scene: 'public/scene',
            public_og: 'public/og.bin',
          },
        }),
      );
      return { root: rDir, work: wDir, spec: sFile, log: lFile };
    };
    const optsFor = (fx: { root: string; work: string; spec: string; log: string }) => ({
      spec: fx.spec,
      root: fx.root,
      work: fx.work,
      log: fx.log,
    });

    // symlinked work root is rejected without touching the target
    {
      const fx = makePub('hard-work-root');
      const victim = join(tmp, 'victim-work-root');
      mkdirSync(victim, { recursive: true });
      write(join(victim, 'keep.txt'), 'victim\n');
      const linked = join(tmp, 'linked-work-root');
      symlinkSync(victim, linked, 'dir');
      r = run('release', [], { spec: fx.spec, root: fx.root, work: linked, log: fx.log });
      assert.notEqual(r.status, 0, 'symlinked work root must fail');
      assert.match(r.out, /symlink/i);
      assert.equal(read(join(victim, 'keep.txt')), 'victim\n');
    }

    // symlinked cache/tmp is rejected before stale cleanup deletes victim files
    {
      const fx = makePub('hard-cache-tmp');
      const victimDir = join(tmp, 'victim-cache-tmp');
      mkdirSync(victimDir, { recursive: true });
      write(join(victimDir, 'keep.txt'), 'victim\n');
      mkdirSync(join(fx.work, 'cache'), { recursive: true });
      symlinkSync(victimDir, join(fx.work, 'cache', 'tmp'), 'dir');
      r = run('release', [], optsFor(fx));
      assert.notEqual(r.status, 0, 'symlinked cache/tmp must fail');
      assert.match(r.out, /symlink/i);
      assert.equal(read(join(victimDir, 'keep.txt')), 'victim\n', 'cache/tmp target left untouched');
    }

    // symlinked cache.lock is rejected before open/truncate
    {
      const fx = makePub('hard-lock');
      const victimLock = join(tmp, 'victim-lock.txt');
      write(victimLock, 'lock-victim\n');
      mkdirSync(fx.work, { recursive: true });
      symlinkSync(victimLock, join(fx.work, 'cache.lock'));
      r = run('release', [], optsFor(fx));
      assert.notEqual(r.status, 0, 'symlinked cache.lock must fail');
      assert.match(r.out, /symlink/i);
      assert.equal(read(victimLock), 'lock-victim\n', 'cache.lock target left untouched');
    }

    // symlinked per-stage log is rejected before open/truncate
    {
      const fx = makePub('hard-log');
      const victimLog = join(tmp, 'victim-stage.log');
      write(victimLog, 'log-victim\n');
      mkdirSync(join(fx.work, 'logs'), { recursive: true });
      symlinkSync(victimLog, join(fx.work, 'logs', 'pkg.log'));
      r = run('release', [], optsFor(fx));
      assert.notEqual(r.status, 0, 'symlinked stage log must fail');
      assert.match(r.out, /symlink/i);
      assert.equal(read(victimLog), 'log-victim\n', 'stage log target left untouched');
    }

    // symlinked public parent is rejected before mkdir/cleanup/replacement
    {
      const fx = makePub('hard-public');
      const victimDir = join(tmp, 'victim-public');
      mkdirSync(victimDir, { recursive: true });
      write(join(victimDir, 'keep.txt'), 'victim\n');
      symlinkSync(victimDir, join(fx.root, 'public'), 'dir');
      r = run('release', [], optsFor(fx));
      assert.notEqual(r.status, 0, 'symlinked public parent must fail');
      assert.match(r.out, /symlink/i);
      assert.equal(read(join(victimDir, 'keep.txt')), 'victim\n');
      assert.ok(!existsSync(join(victimDir, 'scene')), 'victim/scene was not created');
      assert.ok(!existsSync(join(victimDir, 'og.bin')), 'victim/og.bin was not written');
    }

    // symlinked public destination is rejected before mkdir/cleanup/replacement
    {
      const fx = makePub('hard-public-dest');
      const victimDir = join(tmp, 'victim-public-dest');
      mkdirSync(victimDir, { recursive: true });
      write(join(victimDir, 'keep.txt'), 'victim\n');
      mkdirSync(join(fx.root, 'public'), { recursive: true });
      symlinkSync(victimDir, join(fx.root, 'public', 'scene'), 'dir');
      r = run('release', [], optsFor(fx));
      assert.notEqual(r.status, 0, 'symlinked public scene destination must fail');
      assert.match(r.out, /symlink/i);
      assert.equal(read(join(victimDir, 'keep.txt')), 'victim\n');
      assert.ok(!existsSync(join(victimDir, 'asset.bin')), 'victim/public scene file was not written');
      assert.ok(!existsSync(join(victimDir, 'manifest.json')), 'victim manifest was not written');
    }

    // unlisted file in a cached directory output rejects the entry and is never published
    {
      const fx = makePub('cache-validation');
      const opts = optsFor(fx);
      writeFileSync(fx.log, '');
      r = run('release', [], opts);
      assert.equal(r.status, 0, r.out);
      const key = entryFor(entriesAt(fx.work), 'pkg').key;
      const entryDir = join(fx.work, 'cache', 'entries', key);
      const evil = join(entryDir, 'files', 'out', 'scene', 'evil.txt');
      write(evil, 'evil\n');
      writeFileSync(fx.log, '');
      r = run('release', [], opts);
      assert.equal(r.status, 0, r.out);
      assertMiss(r.out, 'pkg');
      assert.match(r.out, /unlisted artifact/);
      assert.deepEqual(read(fx.log).split('\n').filter(Boolean), ['pkg']);
      assert.ok(
        !existsSync(join(fx.root, 'public', 'scene', 'evil.txt')),
        'unlisted cached file must not be published',
      );
      assert.ok(!existsSync(evil), 'rebuilt cache entry contains no extra file');
      assert.equal(read(join(fx.root, 'public', 'scene', 'manifest.json')), '{"asset":"asset.bin"}\n');
    }

    // empty manifest outputs for a declared stage output is a miss, not a hit
    {
      const tRoot = join(tmp, 'trunc-repo');
      const tWork = join(tmp, 'trunc-work');
      const tSpec = join(tmp, 'trunc-spec.json');
      const tLog = join(tmp, 'trunc-calls.log');
      mkdirSync(tRoot, { recursive: true });
      write(join(tRoot, 'check.sh'), '#!/bin/sh\nprintf "check\\n" >> "$SCENE_CALL_LOG"\nprintf "ok\\n" > "$1"\n');
      chmodSync(join(tRoot, 'check.sh'), 0o755);
      write(
        tSpec,
        JSON.stringify({
          profiles: { release: {} },
          default_profile: 'release',
          stages: [
            {
              name: 'check',
              command: ['sh', 'check.sh', '{work}/check.txt'],
              tools: { sh: tool },
              outputs: ['check.txt'],
            },
          ],
        }),
      );
      const opts = { spec: tSpec, root: tRoot, work: tWork, log: tLog };
      writeFileSync(tLog, '');
      r = run('release', [], opts);
      assert.equal(r.status, 0, r.out);
      assertMiss(r.out, 'check');
      const key = entryFor(entriesAt(tWork), 'check').key;
      const metaPath = join(tWork, 'cache', 'entries', key, 'entry.json');
      const meta = JSON.parse(read(metaPath));
      meta.outputs = [];
      write(metaPath, JSON.stringify(meta));
      writeFileSync(tLog, '');
      r = run('release', [], opts);
      assert.equal(r.status, 0, r.out);
      assertMiss(r.out, 'check');
      assert.match(r.out, /missing declared output check\.txt/);
      assert.deepEqual(read(tLog).split('\n').filter(Boolean), ['check']);
      const rebuilt = JSON.parse(read(metaPath));
      assert.equal(rebuilt.outputs.length, 1, 'manifest outputs rebuilt');
      assert.equal(rebuilt.outputs[0].path, 'check.txt');
    }

    // declared file output cannot be satisfied by a child path (check.txt/x)
    {
      const tRoot = join(tmp, 'path-type-repo');
      const tWork = join(tmp, 'path-type-work');
      const tSpec = join(tmp, 'path-type-spec.json');
      const tLog = join(tmp, 'path-type-calls.log');
      mkdirSync(tRoot, { recursive: true });
      write(join(tRoot, 'check.sh'), '#!/bin/sh\nprintf "check\\n" >> "$SCENE_CALL_LOG"\nprintf "ok\\n" > "$1"\n');
      chmodSync(join(tRoot, 'check.sh'), 0o755);
      write(
        tSpec,
        JSON.stringify({
          profiles: { release: {} },
          default_profile: 'release',
          stages: [
            {
              name: 'check',
              command: ['sh', 'check.sh', '{work}/check.txt'],
              tools: { sh: tool },
              outputs: ['check.txt'],
            },
          ],
        }),
      );
      const opts = { spec: tSpec, root: tRoot, work: tWork, log: tLog };
      writeFileSync(tLog, '');
      r = run('release', [], opts);
      assert.equal(r.status, 0, r.out);
      const key = entryFor(entriesAt(tWork), 'check').key;
      const entryDir = join(tWork, 'cache', 'entries', key);
      const metaPath = join(entryDir, 'entry.json');
      const meta = JSON.parse(read(metaPath));
      const child = join(entryDir, 'files', 'check.txt', 'x');
      rmSync(join(entryDir, 'files', 'check.txt'), { recursive: true, force: true });
      mkdirSync(join(entryDir, 'files', 'check.txt'), { recursive: true });
      write(child, 'ok\n');
      const childSha = spawnSync('sha256sum', [child], { encoding: 'utf8' }).stdout.split(/\s/)[0];
      meta.outputs = [{ path: 'check.txt/x', sha256: childSha, size: 3 }];
      write(metaPath, JSON.stringify(meta));
      writeFileSync(tLog, '');
      r = run('release', [], opts);
      assert.equal(r.status, 0, r.out);
      assertMiss(r.out, 'check');
      assert.match(r.out, /missing declared output check\.txt/);
      assert.deepEqual(read(tLog).split('\n').filter(Boolean), ['check']);
    }
  }

  // 12) finalize arg parsing and run.sh wrapper smoke
  {
    const py = spawnSync(
      'python3',
      [
        '-c',
        `import sys
sys.path.insert(0, "scene")
import finalize
sys.argv = ["finalize.py"]
assert finalize.parse_args() is None
sys.argv = ["finalize.py", "--out", "/tmp/fin-out"]
assert str(finalize.parse_args()) == "/tmp/fin-out"
sys.argv = ["finalize.py", "--out=/tmp/fin-out2"]
assert str(finalize.parse_args()) == "/tmp/fin-out2"
sys.argv = ["finalize.py", "--bogus"]
try:
    finalize.parse_args()
except SystemExit:
    pass
else:
    raise AssertionError("unknown finalize arg accepted")
print("finalize parse ok")
`,
      ],
      { cwd: repo, encoding: 'utf8', timeout: 60000 },
    );
    assert.equal(py.status, 0, `${py.stdout}${py.stderr}`);
    assert.match(py.stdout, /finalize parse ok/);
    const help = spawnSync('bash', [join(repo, 'scene', 'run.sh'), '--help'], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(help.status, 0, `${help.stdout}${help.stderr}`);
    assert.match(help.stdout, /--profile/);
  }

  console.log(`scene cache tests passed (${Object.keys(indexEntries()).length} cache entries in temp fixture)`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
