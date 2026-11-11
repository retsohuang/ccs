import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const WATCH_SH = path.resolve(import.meta.dir, '../../../../.github/upstream-watch/watch.sh');

const tempDirs: string[] = [];

function envWithoutGitVars(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: envWithoutGitVars() });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function write(repo: string, file: string, content: string): void {
  const target = path.join(repo, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function commitAll(repo: string, message: string): void {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

interface Fixture {
  repo: string;
  binDir: string;
  bunLog: string;
  ghLog: string;
}

interface FixtureOptions {
  upstreamFiles: Record<string, string>;
  checks?: string;
}

function createFixture(options: FixtureOptions): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upstream-watch-test-'));
  tempDirs.push(root);

  const repo = path.join(root, 'repo');
  const binDir = path.join(root, 'bin');
  const bunLog = path.join(root, 'bun.log');
  const ghLog = path.join(root, 'gh.log');
  fs.mkdirSync(repo);
  fs.mkdirSync(binDir);

  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'fixture');
  git(repo, 'config', 'user.email', 'fixture@example.com');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'tag.gpgsign', 'false');

  write(repo, 'package.json', JSON.stringify({ name: 'fixture', version: '1.0.0' }));
  write(repo, 'shared.txt', 'base\n');
  commitAll(repo, 'base');
  git(repo, 'tag', 'v1.0.0');

  git(repo, 'checkout', '-q', '-b', 'upstream');
  for (const [file, content] of Object.entries(options.upstreamFiles)) {
    write(repo, file, content);
  }
  commitAll(repo, 'upstream release');
  git(repo, 'tag', 'v1.1.0');

  git(repo, 'checkout', '-q', 'main');
  write(repo, 'package.json', JSON.stringify({ name: 'fixture', version: '1.0.0-retso.1' }));
  write(repo, 'shared.txt', 'fork edit\n');
  write(repo, '.github/upstream-watch/checks.tsv', options.checks ?? '');
  commitAll(repo, 'fork work');

  fs.writeFileSync(
    path.join(binDir, 'gh'),
    `#!/usr/bin/env bash\necho "$*" >> "${ghLog}"\necho "2026-11-04T10:00:00Z"\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(binDir, 'bun'),
    `#!/usr/bin/env bash\necho "$*" >> "${bunLog}"\n` +
      `if [ "$*" = "run validate" ]; then echo "validate output line"; exit "\${FAKE_BUN_VALIDATE_EXIT:-0}"; fi\n`,
    { mode: 0o755 }
  );

  return { repo, binDir, bunLog, ghLog };
}

function runWatch(fixture: Fixture, tag: string, validateExit = 0) {
  return spawnSync(WATCH_SH, ['--tag', tag], {
    cwd: fixture.repo,
    encoding: 'utf8',
    env: {
      ...envWithoutGitVars(),
      PATH: `${fixture.binDir}:${process.env.PATH}`,
      FAKE_BUN_VALIDATE_EXIT: String(validateExit),
    },
  });
}

function bunCalls(fixture: Fixture): string[] {
  return fs.existsSync(fixture.bunLog)
    ? fs.readFileSync(fixture.bunLog, 'utf8').split('\n').filter(Boolean)
    : [];
}

function expectRepoUntouched(fixture: Fixture, mainBefore: string): void {
  const worktrees = git(fixture.repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '));
  expect(worktrees).toHaveLength(1);
  expect(git(fixture.repo, 'rev-parse', 'main')).toBe(mainBefore);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('upstream watch test merge', () => {
  test('a tag that conflicts on one file reports it and skips validate', () => {
    const fixture = createFixture({ upstreamFiles: { 'shared.txt': 'upstream edit\n' } });
    const mainBefore = git(fixture.repo, 'rev-parse', 'main');

    const result = runWatch(fixture, 'v1.1.0');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('**Result:** 1 files conflict');
    expect(result.stdout).toContain('- `shared.txt`');
    expect(bunCalls(fixture)).toEqual([]);
    expectRepoUntouched(fixture, mainBefore);
  });

  test('a clean tag installs, validates and reports a passing merge', () => {
    const fixture = createFixture({ upstreamFiles: { 'other.txt': 'new upstream file\n' } });
    const mainBefore = git(fixture.repo, 'rev-parse', 'main');

    const result = runWatch(fixture, 'v1.1.0');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('**Result:** clean merge, validate passed');
    expect(result.stdout).toContain('None.');
    expect(bunCalls(fixture)).toEqual(['install', 'run validate']);
    expect(fs.readFileSync(fixture.ghLog, 'utf8')).toContain(
      'release view v1.1.0 --repo kaitranntt/ccs'
    );
    expectRepoUntouched(fixture, mainBefore);
  });

  test('a clean tag whose validate fails reports the log tail', () => {
    const fixture = createFixture({ upstreamFiles: { 'other.txt': 'new upstream file\n' } });
    const mainBefore = git(fixture.repo, 'rev-parse', 'main');

    const result = runWatch(fixture, 'v1.1.0', 1);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('**Result:** clean merge, validate failed');
    expect(result.stdout).toContain('validate output line');
    expect(bunCalls(fixture)).toEqual(['install', 'run validate']);
    expectRepoUntouched(fixture, mainBefore);
  });

  test('a tag that cannot merge and has no conflicting files fails instead of reporting a clean merge', () => {
    const fixture = createFixture({ upstreamFiles: { 'other.txt': 'new upstream file\n' } });
    git(fixture.repo, 'checkout', '-q', '--orphan', 'unrelated');
    write(fixture.repo, 'unrelated.txt', 'no shared history\n');
    commitAll(fixture.repo, 'unrelated history');
    git(fixture.repo, 'tag', 'v2.0.0');
    git(fixture.repo, 'checkout', '-q', 'main');
    const mainBefore = git(fixture.repo, 'rev-parse', 'main');

    const result = runWatch(fixture, 'v2.0.0');

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('merge of v2.0.0 failed without conflicts');
    expect(result.stdout).not.toContain('**Result:**');
    expect(bunCalls(fixture)).toEqual([]);
    expectRepoUntouched(fixture, mainBefore);
  });

  test('a fork feature already in the tag is listed as carried', () => {
    const fixture = createFixture({
      upstreamFiles: { 'src/feature.ts': "export const flag = '--login-only';\n" },
      checks: 'login modes\tsrc/feature.ts\t--login-only\tfeat(auth): add --login-only\n',
    });
    const mainBefore = git(fixture.repo, 'rev-parse', 'main');

    const result = runWatch(fixture, 'v1.1.0');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('**login modes**');
    expect(result.stdout).toContain('feat(auth): add --login-only');
    expectRepoUntouched(fixture, mainBefore);
  });
});
