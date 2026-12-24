import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { handleHelpCommand } from '../../../src/commands/help-command';
import { runPinCommand } from '../../../src/commands/pin-command';
import { isReservedName, validateProfileName } from '../../../src/config/reserved-names';

describe('ccs pin', () => {
  let tempRoot = '';
  let originalCcsHome: string | undefined;
  let originalCcsDir: string | undefined;
  let originalClaudeConfigDir: string | undefined;
  let logLines: string[] = [];
  let errorLines: string[] = [];

  const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');
  const pinPath = () => path.join(tempRoot, '.claude', 'default-pin.json');
  const claudeSettingsPath = () => path.join(tempRoot, '.claude', 'settings.json');
  const trackedPath = () => path.join(tempRoot, 'repo', 'default-pin.json');
  const readTracked = () => fs.readFileSync(trackedPath(), 'utf8');
  const readTrackedJson = () => JSON.parse(readTracked()) as Record<string, unknown>;

  function writeTracked(value: unknown): void {
    fs.mkdirSync(path.dirname(trackedPath()), { recursive: true });
    fs.mkdirSync(path.dirname(pinPath()), { recursive: true });
    fs.writeFileSync(trackedPath(), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.rmSync(pinPath(), { force: true });
    fs.symlinkSync(trackedPath(), pinPath());
  }

  function changedLines(before: string, after: string): string[] {
    const beforeLines = before.split('\n');
    return after.split('\n').filter((line, index) => line !== beforeLines[index]);
  }

  async function pin(...args: string[]): Promise<number> {
    return runPinCommand(args);
  }

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-pin-test-'));
    originalCcsHome = process.env.CCS_HOME;
    originalCcsDir = process.env.CCS_DIR;
    originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
    spyOn(os, 'homedir').mockReturnValue(tempRoot);
    process.env.CCS_HOME = tempRoot;
    delete process.env.CCS_DIR;
    delete process.env.CLAUDE_CONFIG_DIR;

    logLines = [];
    errorLines = [];
    spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logLines.push(stripAnsi(args.join(' ')));
    });
    spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errorLines.push(stripAnsi(args.join(' ')));
    });
  });

  afterEach(() => {
    mock.restore();
    if (originalCcsHome !== undefined) process.env.CCS_HOME = originalCcsHome;
    else delete process.env.CCS_HOME;
    if (originalCcsDir !== undefined) process.env.CCS_DIR = originalCcsDir;
    else delete process.env.CCS_DIR;
    if (originalClaudeConfigDir !== undefined)
      process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir;
    else delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  describe('showing the default', () => {
    it('prints the model and its effort and writes nothing', async () => {
      writeTracked({
        model: 'claude-fable-5-1',
        modelSettings: { 'claude-fable-5-1': { effortLevel: 'high' } },
      });
      const before = readTracked();

      expect(await pin()).toBe(0);

      expect(logLines).toEqual(['Default model:  claude-fable-5-1', 'Default effort: high']);
      expect(readTracked()).toBe(before);
    });

    it('prints not set for both when there is no model key', async () => {
      writeTracked({ theme: 'dark' });

      expect(await pin()).toBe(0);

      expect(logLines).toEqual(['Default model:  not set', 'Default effort: not set']);
    });

    it('prints not set for the effort when none is saved for the model', async () => {
      writeTracked({ model: 'claude-opus-5-5', effortLevel: 'xhigh' });

      expect(await pin()).toBe(0);

      expect(logLines).toEqual(['Default model:  claude-opus-5-5', 'Default effort: not set']);
    });

    it('prints not set for both and creates nothing when there is no pin file', async () => {
      expect(await pin()).toBe(0);

      expect(logLines).toEqual(['Default model:  not set', 'Default effort: not set']);
      expect(fs.existsSync(pinPath())).toBe(false);
    });
  });

  describe('the pin file', () => {
    it('never reads or writes settings.json', async () => {
      fs.mkdirSync(path.dirname(claudeSettingsPath()), { recursive: true });
      const settings = '{"model":"opus",   "effortLevel":"low"}';
      fs.writeFileSync(claudeSettingsPath(), settings, 'utf8');

      expect(await pin()).toBe(0);
      expect(logLines).toEqual(['Default model:  not set', 'Default effort: not set']);

      expect(await pin('model', 'claude-opus-5-6')).toBe(0);
      expect(await pin('effort', 'high')).toBe(0);

      expect(fs.readFileSync(claudeSettingsPath(), 'utf8')).toBe(settings);
    });

    it('is the one in the main home when CLAUDE_CONFIG_DIR names an instance', async () => {
      const instance = path.join(tempRoot, '.ccs', 'instances', 'work');
      fs.mkdirSync(instance, { recursive: true });
      process.env.CLAUDE_CONFIG_DIR = instance;

      expect(await pin('model', 'claude-opus-5-6')).toBe(0);
      expect(await pin('effort', 'high')).toBe(0);

      expect(JSON.parse(fs.readFileSync(pinPath(), 'utf8'))).toEqual({
        model: 'claude-opus-5-6',
        modelSettings: { 'claude-opus-5-6': { effortLevel: 'high' } },
      });
      expect(fs.readdirSync(instance)).toEqual([]);
    });

    it('is created with mode 0644 by the first model pin', async () => {
      expect(await pin('model', 'claude-opus-5-6')).toBe(0);

      expect(JSON.parse(fs.readFileSync(pinPath(), 'utf8'))).toEqual({ model: 'claude-opus-5-6' });
      expect(fs.lstatSync(pinPath()).isFile()).toBe(true);
      if (process.platform !== 'win32') {
        expect(fs.statSync(pinPath()).mode & 0o777).toBe(0o644);
      }
    });

    it('is created by an effort pin that names its model', async () => {
      expect(await pin('effort', 'xhigh', 'claude-opus-5-6')).toBe(0);

      expect(JSON.parse(fs.readFileSync(pinPath(), 'utf8'))).toEqual({
        modelSettings: { 'claude-opus-5-6': { effortLevel: 'xhigh' } },
      });
    });

    it('asks for a model when an effort pin finds no file, and creates none', async () => {
      expect(await pin('effort', 'high')).toBe(1);

      expect(errorLines).toEqual([
        '[X] No default model is set. Name one: ccs pin effort high opus',
      ]);
      expect(fs.existsSync(pinPath())).toBe(false);
    });

    it('keeps the file mode of the link target', async () => {
      if (process.platform === 'win32') return;
      writeTracked({ model: 'claude-fable-5-1' });
      fs.chmodSync(trackedPath(), 0o664);

      expect(await pin('model', 'claude-opus-5-6')).toBe(0);

      expect(fs.statSync(trackedPath()).mode & 0o777).toBe(0o664);
    });

    for (const args of [[], ['model', 'claude-opus-5-6'], ['effort', 'high', 'claude-opus-5-6']]) {
      it(`refuses invalid JSON and leaves it alone for ccs pin ${JSON.stringify(args)}`, async () => {
        fs.mkdirSync(path.dirname(pinPath()), { recursive: true });
        fs.writeFileSync(pinPath(), '{"model":', 'utf8');

        expect(await pin(...args)).toBe(1);

        expect(errorLines).toHaveLength(1);
        expect(errorLines[0].startsWith('[X] Cannot read ~/.claude/default-pin.json:')).toBe(true);
        expect(fs.readFileSync(pinPath(), 'utf8')).toBe('{"model":');
      });
    }

    it('fails on a dangling link and leaves the link in place', async () => {
      fs.mkdirSync(path.dirname(pinPath()), { recursive: true });
      fs.symlinkSync(trackedPath(), pinPath());

      expect(await pin('model', 'claude-opus-5-6')).toBe(1);

      expect(errorLines).toHaveLength(1);
      expect(errorLines[0].startsWith('[X] Cannot write ~/.claude/default-pin.json:')).toBe(true);
      expect(fs.readlinkSync(pinPath())).toBe(trackedPath());
      expect(fs.existsSync(trackedPath())).toBe(false);
    });
  });

  describe('model', () => {
    it('changes one line, keeps the link, and prints the old and new value', async () => {
      writeTracked({ model: 'claude-fable-5-1', theme: 'dark' });
      const before = readTracked();

      expect(await pin('model', 'claude-sonnet-5-5')).toBe(0);

      const after = readTracked();
      expect(changedLines(before, after)).toEqual(['  "model": "claude-sonnet-5-5",']);
      expect(after.endsWith('}\n')).toBe(true);
      expect(fs.lstatSync(pinPath()).isSymbolicLink()).toBe(true);
      expect(logLines).toEqual([
        '[OK] Default model: claude-fable-5-1 -> claude-sonnet-5-5',
        '[i] New sessions start on it. Written to ~/.claude/default-pin.json',
        '[i] No effort saved for claude-sonnet-5-5. Set it: ccs pin effort high',
      ]);
    });

    it('prints not set as the old value when the file has no model key', async () => {
      writeTracked({ theme: 'dark' });

      expect(await pin('model', 'claude-sonnet-5-5')).toBe(0);

      expect(readTrackedJson()).toEqual({ theme: 'dark', model: 'claude-sonnet-5-5' });
      expect(logLines[0]).toBe('[OK] Default model: not set -> claude-sonnet-5-5');
    });

    it('accepts an alias exactly as typed', async () => {
      writeTracked({ model: 'claude-fable-5-1' });

      expect(await pin('model', 'sonnet[1m]')).toBe(0);

      expect(readTrackedJson().model).toBe('sonnet[1m]');
    });

    it('writes nothing when the model already is the value', async () => {
      writeTracked({ model: 'claude-fable-5-1' });
      const before = readTracked();

      expect(await pin('model', 'claude-fable-5-1')).toBe(0);

      expect(readTracked()).toBe(before);
      expect(logLines).toEqual(['[i] Default model is already claude-fable-5-1']);
    });

    it('names the plain id when a 1M model has no saved effort', async () => {
      writeTracked({ model: 'claude-fable-5-1' });

      expect(await pin('model', 'claude-opus-5-6[1m]')).toBe(0);

      expect(logLines).toContain(
        '[i] No effort saved for claude-opus-5-6. Set it: ccs pin effort high'
      );
    });

    it('prints no effort hint when one is saved for the new model', async () => {
      writeTracked({
        model: 'claude-fable-5-1',
        modelSettings: { 'claude-opus-5-6': { effortLevel: 'high' } },
      });

      expect(await pin('model', 'claude-opus-5-6[1m]')).toBe(0);

      expect(logLines).toEqual([
        '[OK] Default model: claude-fable-5-1 -> claude-opus-5-6[1m]',
        '[i] New sessions start on it. Written to ~/.claude/default-pin.json',
      ]);
    });

    it('prints no effort hint for an alias', async () => {
      writeTracked({ model: 'claude-fable-5-1' });

      expect(await pin('model', 'opus')).toBe(0);

      expect(logLines).toEqual([
        '[OK] Default model: claude-fable-5-1 -> opus',
        '[i] New sessions start on it. Written to ~/.claude/default-pin.json',
      ]);
    });
  });

  describe('effort', () => {
    it('sets the effort of the default model and leaves the model key alone', async () => {
      writeTracked({
        model: 'claude-sonnet-5-5',
        modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'high' } },
      });
      const before = readTracked();

      expect(await pin('effort', 'xhigh')).toBe(0);

      expect(changedLines(before, readTracked())).toEqual(['      "effortLevel": "xhigh"']);
      expect(logLines).toEqual(['[OK] Effort for claude-sonnet-5-5: high -> xhigh']);
      expect(fs.lstatSync(pinPath()).isSymbolicLink()).toBe(true);
    });

    it('sets the effort of another model without moving the default', async () => {
      writeTracked({ model: 'claude-fable-5-1' });

      expect(await pin('effort', 'xhigh', 'claude-opus-5-5')).toBe(0);

      expect(readTrackedJson()).toEqual({
        model: 'claude-fable-5-1',
        modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' } },
      });
      expect(logLines).toEqual(['[OK] Effort for claude-opus-5-5: not set -> xhigh']);
    });

    it('leaves the other fields of the entry untouched', async () => {
      writeTracked({
        model: 'claude-fable-5-1',
        modelSettings: { 'claude-fable-5-1': { note: 'keep', effortLevel: 'high' } },
      });

      expect(await pin('effort', 'low')).toBe(0);

      expect(readTrackedJson().modelSettings).toEqual({
        'claude-fable-5-1': { note: 'keep', effortLevel: 'low' },
      });
    });

    it('writes nothing when the level already is the saved value', async () => {
      writeTracked({
        model: 'claude-fable-5-1',
        modelSettings: { 'claude-fable-5-1': { effortLevel: 'high' } },
      });
      const before = readTracked();

      expect(await pin('effort', 'high')).toBe(0);

      expect(readTracked()).toBe(before);
      expect(logLines).toEqual(['[i] Effort for claude-fable-5-1 is already high']);
    });

    it('stores the effort of a 1M model id under the plain id', async () => {
      writeTracked({ model: 'claude-fable-5-1' });

      expect(await pin('effort', 'xhigh', 'claude-fable-5-1[1m]')).toBe(0);

      expect(readTrackedJson().modelSettings).toEqual({
        'claude-fable-5-1': { effortLevel: 'xhigh' },
      });
    });

    it('reads the default model through its 1M form', async () => {
      writeTracked({ model: 'claude-fable-5-1[1m]' });

      expect(await pin('effort', 'xhigh')).toBe(0);

      expect(readTrackedJson().modelSettings).toEqual({
        'claude-fable-5-1': { effortLevel: 'xhigh' },
      });
    });

    it('neither reads nor writes the top-level effortLevel', async () => {
      writeTracked({ model: 'claude-fable-5-1', effortLevel: 'low' });

      expect(await pin('effort', 'low')).toBe(0);

      expect(readTrackedJson()).toEqual({
        model: 'claude-fable-5-1',
        effortLevel: 'low',
        modelSettings: { 'claude-fable-5-1': { effortLevel: 'low' } },
      });
      expect(logLines).toEqual(['[OK] Effort for claude-fable-5-1: not set -> low']);
    });

    describe('short names', () => {
      for (const name of ['opus', 'sonnet', 'haiku', 'fable']) {
        it(`saves the effort of the default model ${name} under that name`, async () => {
          writeTracked({ model: name });

          expect(await pin('effort', 'high')).toBe(0);

          expect(readTrackedJson()).toEqual({
            model: name,
            modelSettings: { [name]: { effortLevel: 'high' } },
          });
          expect(logLines).toEqual([`[OK] Effort for ${name}: not set -> high`]);
        });
      }

      it('accepts a short name as the named model, in any case and with the 1M suffix', async () => {
        writeTracked({ model: 'claude-fable-5-1' });

        expect(await pin('effort', 'xhigh', 'Sonnet[1m]')).toBe(0);

        expect(readTrackedJson().modelSettings).toEqual({ sonnet: { effortLevel: 'xhigh' } });
      });

      it('removes full-name efforts of the same family, which would win, and says so', async () => {
        writeTracked({
          model: 'opus',
          modelSettings: {
            'claude-opus-5-6': { effortLevel: 'high' },
            'claude-opus-5-5': { note: 'keep', effortLevel: 'xhigh' },
            'claude-sonnet-5-6': { effortLevel: 'high' },
          },
        });

        expect(await pin('effort', 'low')).toBe(0);

        expect(readTrackedJson().modelSettings).toEqual({
          'claude-opus-5-5': { note: 'keep' },
          'claude-sonnet-5-6': { effortLevel: 'high' },
          opus: { effortLevel: 'low' },
        });
        expect(logLines).toEqual([
          '[OK] Effort for opus: not set -> low',
          '[i] Removed the effort of claude-opus-5-6 (high): it would win over opus',
          '[i] Removed the effort of claude-opus-5-5 (xhigh): it would win over opus',
        ]);
      });

      it('still removes a winning full-name effort when the short name has the level', async () => {
        writeTracked({
          model: 'opus',
          modelSettings: {
            opus: { effortLevel: 'high' },
            'claude-opus-5-6': { effortLevel: 'low' },
          },
        });

        expect(await pin('effort', 'high')).toBe(0);

        expect(readTrackedJson().modelSettings).toEqual({ opus: { effortLevel: 'high' } });
      });

      it('shows a full-name effort that wins over the short name', async () => {
        writeTracked({
          model: 'opus',
          modelSettings: { 'claude-opus-5-6': { effortLevel: 'high' } },
        });

        expect(await pin()).toBe(0);

        expect(logLines).toEqual([
          'Default model:  opus',
          'Default effort: not set',
          '[i] claude-opus-5-6 has its own effort: high',
        ]);
      });
    });

    describe('refusals', () => {
      const refusals: {
        label: string;
        state: Record<string, unknown>;
        args: string[];
        line: string;
      }[] = [
        {
          label: 'a short name that can mean several models',
          state: { model: 'claude-fable-5-1' },
          args: ['effort', 'xhigh', 'opusplan'],
          line: '[X] opusplan can mean more than one model. Name one: ccs pin effort xhigh opus',
        },
        {
          label: 'a level Claude Code cannot save',
          state: { model: 'claude-fable-5-1' },
          args: ['effort', 'max'],
          line: '[X] max cannot be saved as a default. Use low, medium, high or xhigh',
        },
        {
          label: 'a default model that can mean several models',
          state: { model: 'best' },
          args: ['effort', 'xhigh'],
          line: '[X] best can mean more than one model. Name one: ccs pin effort xhigh opus',
        },
        {
          label: 'a file with no model key',
          state: { theme: 'dark' },
          args: ['effort', 'xhigh'],
          line: '[X] No default model is set. Name one: ccs pin effort xhigh opus',
        },
      ];

      for (const refusal of refusals) {
        it(`refuses ${refusal.label}, writes nothing, and exits non-zero`, async () => {
          writeTracked(refusal.state);
          const before = readTracked();

          expect(await pin(...refusal.args)).toBe(1);

          expect(errorLines).toEqual([refusal.line]);
          expect(readTracked()).toBe(before);
        });
      }
    });
  });

  describe('argument shapes', () => {
    const shapes = [
      ['model'],
      ['effort'],
      ['model', 'a', 'b'],
      ['effort', 'high', 'a', 'b'],
      ['sync'],
      ['model', ''],
    ];

    for (const shape of shapes) {
      it(`prints the usage and exits non-zero for ccs pin ${JSON.stringify(shape)}`, async () => {
        writeTracked({ model: 'claude-fable-5-1' });
        const before = readTracked();

        expect(await pin(...shape)).toBe(1);

        expect(errorLines[0]).toBe('Usage:');
        expect(readTracked()).toBe(before);
      });
    }
  });

  describe('registration', () => {
    it('reserves the name pin', () => {
      expect(isReservedName('pin')).toBe(true);
      expect(() => validateProfileName('pin')).toThrow();
    });

    it('lists pin in the root help', async () => {
      const lines: string[] = [];
      await handleHelpCommand((line) => lines.push(stripAnsi(line)));

      expect(
        lines.some((line) =>
          /^\s+pin\s+Set the default model and effort for new sessions$/.test(line)
        )
      ).toBe(true);
    });
  });
});
