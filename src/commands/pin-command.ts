/**
 * Pin Command
 *
 * Show or change the default model and effort for new sessions.
 *
 * Usage:
 *   ccs pin                           Show the default model and its effort
 *   ccs pin model <model>             Set the default model
 *   ccs pin effort <level>            Set the effort of the default model
 *   ccs pin effort <level> <model>    Set the effort of another model
 *
 * Keeps both in ~/.claude/default-pin.json, writes through its link and never runs git.
 */

import * as fs from 'fs';
import * as path from 'path';
import { getDefaultPinPath } from '../utils/claude-config-path';
import { fail, info, initUI, ok } from '../utils/ui';
import { formatDisplayPath, parseSettingsObject } from './persist-command/secure-file';

const EFFORT_LEVELS: readonly string[] = ['low', 'medium', 'high', 'xhigh'];
const FAMILY_ALIASES: readonly string[] = ['opus', 'sonnet', 'haiku', 'fable'];
const MULTI_MODEL_ALIASES: readonly string[] = ['default', 'best', 'opusplan'];
const ONE_MILLION_SUFFIX = '[1m]';
const EXAMPLE_MODEL_ID = 'claude-opus-5-6';

type Settings = Record<string, unknown>;

type PinRequest =
  | { kind: 'show' }
  | { kind: 'model'; id: string }
  | { kind: 'effort'; level: string; id?: string };

function parsePinArgs(args: string[]): PinRequest | null {
  if (args.length === 0) return { kind: 'show' };
  const [form, first, second] = args;
  if (args.some((arg) => arg === '')) return null;
  if (form === 'model' && args.length === 2) return { kind: 'model', id: first };
  if (form === 'effort' && (args.length === 2 || args.length === 3)) {
    return { kind: 'effort', level: first, id: second };
  }
  return null;
}

function printUsage(): void {
  console.error('Usage:');
  console.error('  ccs pin                           Show the default model and its effort');
  console.error('  ccs pin model <model>             Set the default model');
  console.error('  ccs pin effort <level>            Set the effort of the default model');
  console.error('  ccs pin effort <level> <model>    Set the effort of another model');
  console.error('');
  console.error(`Levels: ${EFFORT_LEVELS.join(', ')}`);
  console.error(`Models: ${FAMILY_ALIASES.join(', ')}, or a full name such as ${EXAMPLE_MODEL_ID}`);
}

function stripOneMillionSuffix(modelId: string): string {
  return modelId.endsWith(ONE_MILLION_SUFFIX)
    ? modelId.slice(0, -ONE_MILLION_SUFFIX.length)
    : modelId;
}

function isFamilyAlias(modelId: string): boolean {
  return FAMILY_ALIASES.includes(stripOneMillionSuffix(modelId).toLowerCase());
}

function isMultiModelAlias(modelId: string): boolean {
  return MULTI_MODEL_ALIASES.includes(stripOneMillionSuffix(modelId).toLowerCase());
}

/** The key Claude Code reads the effort of this model from. */
function effortKey(modelId: string): string {
  const plainId = stripOneMillionSuffix(modelId);
  return isFamilyAlias(plainId) ? plainId.toLowerCase() : plainId;
}

function isRecord(value: unknown): value is Settings {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readDefaultModel(settings: Settings): string | undefined {
  return typeof settings.model === 'string' && settings.model !== '' ? settings.model : undefined;
}

function readEffort(settings: Settings, modelId: string): string | undefined {
  const modelSettings = settings.modelSettings;
  if (!isRecord(modelSettings)) return undefined;
  const entry = modelSettings[modelId];
  if (!isRecord(entry)) return undefined;
  return typeof entry.effortLevel === 'string' ? entry.effortLevel : undefined;
}

/** Claude Code takes the effort of a full model name over the one of its family alias. */
function effortsThatWinOver(settings: Settings, key: string): { id: string; effort: string }[] {
  if (!isFamilyAlias(key) || !isRecord(settings.modelSettings)) return [];
  return Object.keys(settings.modelSettings)
    .filter((id) => id.startsWith(`claude-${key}-`))
    .flatMap((id) => {
      const effort = readEffort(settings, id);
      return effort ? [{ id, effort }] : [];
    });
}

function readPin(): Settings {
  let content: string;
  try {
    content = fs.readFileSync(getDefaultPinPath(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  return parseSettingsObject(content, 'default-pin.json');
}

function writePin(settings: Settings): void {
  const pinPath = getDefaultPinPath();
  let target = pinPath;
  let mode = 0o644;
  if (fs.lstatSync(pinPath, { throwIfNoEntry: false })) {
    target = fs.realpathSync(pinPath);
    mode = fs.statSync(target).mode & 0o777;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tempPath = `${target}.ccs-pin-${process.pid}-${Date.now()}`;
  try {
    const descriptor = fs.openSync(tempPath, 'wx', mode);
    try {
      // The umask narrows the mode given to open.
      fs.fchmodSync(descriptor, mode);
      fs.writeFileSync(descriptor, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(tempPath, target);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

function showDefault(settings: Settings): number {
  const model = readDefaultModel(settings);
  const key = model ? effortKey(model) : undefined;
  const effort = key ? readEffort(settings, key) : undefined;
  console.log(`Default model:  ${model ?? 'not set'}`);
  console.log(`Default effort: ${effort ?? 'not set'}`);
  for (const winner of key ? effortsThatWinOver(settings, key) : []) {
    console.log(info(`${winner.id} has its own effort: ${winner.effort}`));
  }
  return 0;
}

function pinModel(settings: Settings, id: string): number {
  const current = readDefaultModel(settings);
  if (current === id) {
    console.log(info(`Default model is already ${id}`));
    return 0;
  }

  settings.model = id;
  writePin(settings);
  console.log(ok(`Default model: ${current ?? 'not set'} -> ${id}`));
  console.log(
    info(`New sessions start on it. Written to ${formatDisplayPath(getDefaultPinPath())}`)
  );
  const plainId = stripOneMillionSuffix(id);
  if (!isFamilyAlias(id) && !isMultiModelAlias(id) && !readEffort(settings, plainId)) {
    console.log(info(`No effort saved for ${plainId}. Set it: ccs pin effort high`));
  }
  return 0;
}

function pinEffort(settings: Settings, level: string, explicitId: string | undefined): number {
  const requested = explicitId ?? readDefaultModel(settings);
  const example = `ccs pin effort ${level} opus`;
  if (!requested) {
    console.error(fail(`No default model is set. Name one: ${example}`));
    return 1;
  }
  if (isMultiModelAlias(requested)) {
    console.error(fail(`${requested} can mean more than one model. Name one: ${example}`));
    return 1;
  }
  const modelId = effortKey(requested);

  if (settings.modelSettings !== undefined && !isRecord(settings.modelSettings)) {
    console.error(fail('modelSettings in default-pin.json is not an object'));
    return 1;
  }

  const current = readEffort(settings, modelId);
  const winners = effortsThatWinOver(settings, modelId);
  if (current === level && winners.length === 0) {
    console.log(info(`Effort for ${modelId} is already ${level}`));
    return 0;
  }

  const modelSettings = isRecord(settings.modelSettings) ? settings.modelSettings : {};
  const existingEntry = modelSettings[modelId];
  const entry = isRecord(existingEntry) ? existingEntry : {};
  modelSettings[modelId] = { ...entry, effortLevel: level };
  for (const { id } of winners) {
    const rest = { ...(modelSettings[id] as Settings) };
    delete rest.effortLevel;
    if (Object.keys(rest).length > 0) modelSettings[id] = rest;
    else delete modelSettings[id];
  }
  settings.modelSettings = modelSettings;
  writePin(settings);
  console.log(ok(`Effort for ${modelId}: ${current ?? 'not set'} -> ${level}`));
  for (const { id, effort } of winners) {
    console.log(info(`Removed the effort of ${id} (${effort}): it would win over ${modelId}`));
  }
  return 0;
}

/** Run `ccs pin` and return its exit code. */
export async function runPinCommand(args: string[]): Promise<number> {
  const request = parsePinArgs(args);
  if (!request) {
    printUsage();
    return 1;
  }

  if (request.kind === 'effort' && !EFFORT_LEVELS.includes(request.level)) {
    console.error(
      fail(`${request.level} cannot be saved as a default. Use low, medium, high or xhigh`)
    );
    return 1;
  }

  let settings: Settings;
  try {
    settings = readPin();
  } catch (error) {
    console.error(
      fail(`Cannot read ${formatDisplayPath(getDefaultPinPath())}: ${(error as Error).message}`)
    );
    return 1;
  }

  try {
    if (request.kind === 'show') return showDefault(settings);
    if (request.kind === 'model') return pinModel(settings, request.id);
    return pinEffort(settings, request.level, request.id);
  } catch (error) {
    console.error(
      fail(`Cannot write ${formatDisplayPath(getDefaultPinPath())}: ${(error as Error).message}`)
    );
    return 1;
  }
}

export async function handlePinCommand(args: string[]): Promise<number> {
  await initUI();
  return runPinCommand(args);
}
