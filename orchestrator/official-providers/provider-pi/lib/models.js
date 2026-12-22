// @ts-check
/**
 * The models Pi can run for this user, read from `pi --list-models`: Pi prints the models of every
 * provider it holds a sign-in or a key for, and exits WITHOUT opening a session (verified on 1.4.0,
 * where the ACP probe of `pi-acp` left an empty session behind each time).
 *
 * The output is a text table, not JSON (there is no JSON form of it in 1.4.0):
 *
 *   provider  model   context  max-out  thinking  images
 *   mock      mock-a  100K     4.1K     no        no
 *
 * Columns are found by name in the header, and a model is named `provider/model`, the form Pi's
 * `--model` and `set_model` take.
 *
 * @typedef {import('@timon-ai/sdk/provider').DiscoveredModel} DiscoveredModel
 * @typedef {import('@timon-ai/sdk/provider').ProfileRuntime} ProfileRuntime
 * @typedef {import('@timon-ai/sdk/provider').ProviderBinary} ProviderBinary
 */

/** The thinking levels offered for a model Pi marks `thinking: yes` (Pi clamps a level the model lacks). */
export const PI_REASONING_LEVELS = Object.freeze(['low', 'medium', 'high']);

const LIST_TIMEOUT_MS = 20_000;

/** What a launch or a model listing says when `pi` resolves nowhere on this host. */
export const PI_NOT_INSTALLED = 'Pi is not installed on this machine (no `pi` program found). Install it from https://pi.dev, then send the message again.';

/**
 * Pi prints a token count with one decimal and a unit (`184.3K`, `1M`) or as a bare integer.
 * @param {string | undefined} cell
 * @returns {number | undefined} undefined for `-`, an empty cell or a unit it does not know
 */
export function parsePiTokenCount(cell) {
  const match = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec((cell ?? '').trim());
  if (!match) return undefined;
  const factor = { '': 1, k: 1_000, m: 1_000_000 }[/** @type {'' | 'k' | 'm'} */ (match[2].toLowerCase())];
  const value = Math.round(Number(match[1]) * factor);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * @param {string} output what `pi --list-models` printed
 * @returns {DiscoveredModel[] | null} null when the output is not the table (the list cannot be told)
 */
export function parsePiModelList(output) {
  // A terminal-aware Pi on Windows may colour the header or start the stream with a byte-order mark:
  // either one hides the `provider  model` header from the match below.
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/^﻿/, '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const lines = plain.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const headerAt = lines.findIndex((line) => /^provider\s+model\b/i.test(line));
  if (headerAt < 0) return null;
  const header = lines[headerAt].toLowerCase().split(/\s+/);
  const providerCol = header.indexOf('provider');
  const modelCol = header.indexOf('model');
  const thinkingCol = header.indexOf('thinking');
  const contextCol = header.indexOf('context');
  /** @type {DiscoveredModel[]} */
  const models = [];
  const seen = new Set();
  for (const line of lines.slice(headerAt + 1)) {
    const cells = line.split(/\s+/);
    const provider = cells[providerCol];
    const model = cells[modelCol];
    if (!provider || !model) continue;
    const slug = `${provider}/${model}`;
    if (seen.has(slug)) continue;
    seen.add(slug);
    const contextWindow = contextCol >= 0 ? parsePiTokenCount(cells[contextCol]) : undefined;
    models.push({
      slug,
      ...(thinkingCol >= 0 && cells[thinkingCol]?.toLowerCase() === 'yes' ? { supportedReasoningLevels: [...PI_REASONING_LEVELS] } : {}),
      ...(contextWindow ? { contextWindow } : {}),
    });
  }
  return models;
}

/**
 * `ModelsStrategy.discover`: rejects when Pi cannot tell (not installed, an error, a table it no
 * longer prints), never answers a guess.
 * @param {ProviderBinary} binary `ctx.provider.binary`
 * @param {string} name the binary's declared name
 * @param {ProfileRuntime} profile
 * @returns {Promise<DiscoveredModel[]>}
 */
export async function discoverPiModels(binary, name, profile) {
  if (!(await binary.resolve(name))) throw new Error(PI_NOT_INSTALLED);
  const res = await binary.probe(name, ['--list-models'], { env: profile.env, timeoutMs: LIST_TIMEOUT_MS });
  if (res.timedOut) throw new Error('`pi --list-models` did not answer in time');
  if (res.code !== 0) throw new Error(`\`pi --list-models\` failed (exit ${res.code})`);
  // Some Pi builds print the table on stderr when stdout is a pipe: read it there rather than failing.
  const models = parsePiModelList(res.stdout) ?? parsePiModelList(res.stderr ?? '');
  if (models === null) {
    // A Pi with no model configured says so instead of printing an empty table: that is an answer.
    if (/no models/i.test(`${res.stdout}\n${res.stderr}`)) return [];
    throw new Error('`pi --list-models` printed no model table');
  }
  return models;
}
