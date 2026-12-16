#!/usr/bin/env bun
// Fast integration tests for the scene stage cache using stub stage commands.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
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
function run(profile = 'release', extra: string[] = []) {
  const r = spawnSync(
    'python3',
    [cacheScript, 'run', '--spec', specPath, '--root', root, '--work', work, '--profile', profile, ...extra],
    { cwd: repo, env: { ...process.env, SCENE_CALL_LOG: logPath }, encoding: 'utf8' },
  );
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: r.stdout ?? '' };
}
function indexEntries(): Record<string, any> {
  return JSON.parse(read(join(work, 'cache', 'index.json'))).entries;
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
        outputs: ['out/scene', 'out/og.bin'],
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

  // 1) first run: all misses, outputs cached + published
  clearLog();
  let r = run('release');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(calls(), ['build', 'bake', 'export', 'screens', 'package', 'verify']);
  for (const s of ['build', 'bake', 'export', 'screens', 'package', 'verify']) assertMiss(r.out, s);
  assert.ok(existsSync(join(work, 'cache', 'index.json')), 'cache index written');
  assert.equal(Object.keys(indexEntries()).length, 6, 'six cache entries');
  const firstManifest = read(join(root, 'public', 'scene', 'manifest.json'));
  assert.ok(firstManifest.includes('asset-'));

  // 2) second run: all hits, no stage execution
  clearLog();
  r = run('release');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(calls(), [], 'second run executes no stage');
  for (const s of ['build', 'bake', 'export', 'screens', 'package', 'verify']) assertHit(r.out, s);
  assert.equal(read(join(root, 'public', 'scene', 'manifest.json')), firstManifest);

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
  const bakeEntry = entryFor(entries, 'bake');
  const screensEntry = entryFor(entries, 'screens');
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

  console.log(`scene cache tests passed (${Object.keys(indexEntries()).length} cache entries in temp fixture)`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
