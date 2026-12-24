import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const NOT_APPLIED = '[i] Default pin not applied: --settings was given';

describe.skipIf(process.platform === 'win32')('default pin at launch', () => {
  let tmpHome = '';
  let pinPath = '';
  let argsLogPath = '';
  let configDirLogPath = '';
  let env: NodeJS.ProcessEnv;

  function runCcs(...args: string[]) {
    const ccsEntry = path.join(process.cwd(), 'src', 'ccs.ts');
    const result = spawnSync(process.execPath, [ccsEntry, ...args], {
      encoding: 'utf8',
      env,
      timeout: 5000,
    });
    expect(result.status).toBe(0);
    return { stdout: result.stdout, stderr: result.stderr };
  }

  function launch(...args: string[]) {
    fs.rmSync(argsLogPath, { force: true });
    const output = runCcs(...args);
    const claudeArgs = fs.readFileSync(argsLogPath, 'utf8').split('\n').slice(0, -1);
    return { ...output, claudeArgs };
  }

  function writePin(): void {
    fs.writeFileSync(pinPath, '{"model":"claude-opus-5-6"}\n', 'utf8');
  }

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-default-pin-launch-'));
    pinPath = path.join(tmpHome, '.claude', 'default-pin.json');
    argsLogPath = path.join(tmpHome, 'claude-args.txt');
    configDirLogPath = path.join(tmpHome, 'claude-config-dir.txt');
    const fakeClaudePath = path.join(tmpHome, 'fake-claude.sh');

    fs.mkdirSync(path.join(tmpHome, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, '.ccs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, '.ccs', 'config.yaml'),
      [
        'version: 12',
        'accounts:',
        '  work:',
        '    created: "2026-05-01T00:00:00.000Z"',
        '    last_used: null',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      fakeClaudePath,
      `#!/bin/sh
: > "${argsLogPath}"
for arg in "$@"; do printf '%s\\n' "$arg" >> "${argsLogPath}"; done
printf '%s' "$CLAUDE_CONFIG_DIR" > "${configDirLogPath}"
`,
      { encoding: 'utf8', mode: 0o755 }
    );

    env = {
      ...process.env,
      CI: '1',
      NO_COLOR: '1',
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      CCS_HOME: tmpHome,
      CCS_CLAUDE_PATH: fakeClaudePath,
    };
    delete env.CLAUDE_CONFIG_DIR;
    delete env.CCS_DIR;
  });

  afterEach(() => {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('puts what ccs pin wrote in front of the args, ahead of a -- terminator', () => {
    runCcs('pin', 'model', 'claude-opus-5-6');
    runCcs('pin', 'effort', 'high');
    expect(JSON.parse(fs.readFileSync(pinPath, 'utf8'))).toEqual({
      model: 'claude-opus-5-6',
      modelSettings: { 'claude-opus-5-6': { effortLevel: 'high' } },
    });

    const { claudeArgs, stderr } = launch('--model', 'sonnet', '--', 'explain', '--settings');

    expect(claudeArgs).toEqual([
      '--settings',
      pinPath,
      '--model',
      'sonnet',
      '--',
      'explain',
      '--settings',
    ]);
    expect(stderr).not.toContain('Default pin');
  });

  it('applies the pin to a new and a continued session of the default profile', () => {
    writePin();

    expect(launch().claudeArgs).toEqual(['--settings', pinPath]);
    expect(launch('--continue').claudeArgs).toEqual(['--settings', pinPath, '--continue']);
  });

  it('applies the pin to a resumed session of an account profile', () => {
    writePin();

    const { claudeArgs } = launch('work', '--resume', 'abc123');

    expect(claudeArgs).toEqual(['--settings', pinPath, '--resume', 'abc123']);
    expect(fs.readFileSync(configDirLogPath, 'utf8')).toBe(
      path.join(tmpHome, '.ccs', 'instances', 'work')
    );
  });

  for (const own of [['--settings', '/nowhere/mine.json'], ['--settings=/nowhere/mine.json']]) {
    it(`leaves the pin out and says so on stderr for ${own.join(' ')}`, () => {
      writePin();

      const { claudeArgs, stdout, stderr } = launch(...own);

      expect(claudeArgs).toEqual(own);
      expect(stderr).toContain(NOT_APPLIED);
      expect(stdout).not.toContain('Default pin');
    });
  }

  it('adds nothing and says nothing when there is no pin file', () => {
    expect(launch().claudeArgs).toEqual([]);

    const own = launch('--settings', '/nowhere/mine.json');
    expect(own.claudeArgs).toEqual(['--settings', '/nowhere/mine.json']);
    expect(own.stderr).not.toContain('Default pin');
  });

  it('treats a dangling pin link as no pin file', () => {
    fs.symlinkSync(path.join(tmpHome, 'gone.json'), pinPath);

    expect(launch().claudeArgs).toEqual([]);
  });

  it('gives Claude subcommands no flag', () => {
    writePin();

    expect(launch('mcp', 'list').claudeArgs).toEqual(['mcp', 'list']);
    expect(launch('plugin', 'list').claudeArgs).toEqual(['plugin', 'list']);
    expect(launch('logs', 'abc').claudeArgs).toEqual(['logs', 'abc']);
  });
});
