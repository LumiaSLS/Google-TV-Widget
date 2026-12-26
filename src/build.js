// Entry point of the GitHub Actions workflow: sync Simkl, refresh what is due, write the site.
import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { buildManifest, catalogPath, toMeta } from './addon.js';
import { createAi, explainAiError } from './ai.js';
import { CONFIG_VARIABLE, KINDS, KIND_ORDER, parseConfig, SECRET_ANTHROPIC, SECRET_SIMKL } from './config.js';
import { generate } from './generate.js';
import { exclusionSet, keysOf } from './recommend.js';
import { SimklClient, syncLibrary } from './simkl.js';
import { loadState, saveState } from './state.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 86_400_000;
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** What a ranking was made from. When either part changes, the ranking is out of date. */
export function fingerprints(library, kind, config) {
  const rated = library.filter((i) => i.kind === kind && i.rating).map((i) => [i.id, i.rating]).sort((a, b) => a[0] - b[0]);
  const { influence, count, excludePlanned, modelTier } = config;
  return { ratings: hash(rated), settings: hash([influence, count, excludePlanned, modelTier]) };
}

export function isDue(ranking, prints, { now, refreshDays, hasAi, force }) {
  if (force || !ranking) return true;
  if (ranking.settings !== prints.settings) return true;
  if (hasAi && ranking.by === 'similarity') return true; // Claude was added, or failed last time.
  if (ranking.by === 'none') return ranking.ratings !== prints.ratings;
  // A little under a whole number of days, so a cron run that starts early still counts.
  return ranking.ratings !== prints.ratings && now - ranking.at >= refreshDays * DAY - DAY / 4;
}

/** The part of a ranking to publish: whatever has not been watched since it was made. */
export function visibleItems(ranking, library, config) {
  const excluded = exclusionSet(library, config);
  return (ranking?.items ?? []).filter((item) => !keysOf(item).some((key) => excluded.has(key))).slice(0, config.count);
}

export async function update({ config, secrets, state, client, recommend, now = Date.now(), force = false, log = console.log }) {
  const synced = await syncLibrary(client, state?.sync ?? null);
  log(`Library: ${synced.library.length} titles${synced.changed ? '' : ' (unchanged)'}`);
  const rankings = { ...state?.rankings };
  for (const kind of KIND_ORDER) {
    if (!config.catalogs[kind]) continue;
    const prints = fingerprints(synced.library, kind, config);
    const previous = rankings[kind];
    if (!isDue(previous, prints, { now, refreshDays: config.refreshDays, hasAi: Boolean(secrets.anthropic), force })) {
      log(`${KINDS[kind].name}: up to date`);
      continue;
    }
    const result = await generate({ client, library: synced.library, kind, config, recommend, explain: explainAiError });
    if (result.warning && result.by === 'similarity' && previous?.by === 'ai') {
      // Claude failed: an older list by Claude beats a fresh one without it. Tried again tomorrow.
      rankings[kind] = { ...previous, warning: result.warning };
      log(`${KINDS[kind].name}: kept the previous list. ${result.warning}`);
      continue;
    }
    rankings[kind] = { ...result, ...prints, at: now };
    log(`${KINDS[kind].name}: ${result.items.length} titles, ranked by ${result.by}${result.warning ? `. ${result.warning}` : ''}`);
  }
  return { sync: { activities: synced.activities, library: synced.library }, rankings, token: client.token };
}

/** Everything the site serves besides its own page, as `{ path: object }`. */
export function siteData({ config, state, configured, siteUrl, owner }) {
  const files = { 'manifest.json': buildManifest({ config, siteUrl, owner }) };
  const catalogs = [];
  for (const kind of KIND_ORDER) {
    if (!config.catalogs[kind]) continue;
    const ranking = state?.rankings?.[kind];
    const metas = visibleItems(ranking, state?.sync?.library ?? [], config).map(toMeta);
    files[catalogPath(kind)] = { metas };
    catalogs.push({
      kind, name: KINDS[kind].name, path: catalogPath(kind), count: metas.length,
      by: ranking?.by ?? 'none', updatedAt: ranking ? new Date(ranking.at).toISOString() : null, warning: ranking?.warning ?? null,
    });
  }
  files['status.json'] = { configured, catalogs };
  return files;
}

async function writeSite(out, files) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await esbuild.build({
    entryPoints: [join(ROOT, 'web/app.js'), join(ROOT, 'web/style.css')],
    outdir: out,
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    loader: { '.woff2': 'file' },
    assetNames: 'fonts/[name]-[hash]',
    logLevel: 'warning',
  });
  for (const name of await readdir(join(ROOT, 'web/static'))) await copyFile(join(ROOT, 'web/static', name), join(out, name));
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(out, path)), { recursive: true });
    await writeFile(join(out, path), JSON.stringify(data));
  }
  await mkdir(join(out, 'configure'), { recursive: true });
  await writeFile(join(out, 'configure/index.html'), '<!doctype html><meta charset="utf-8"><title>Settings</title><meta http-equiv="refresh" content="0; url=../">\n');
}

async function main(env = process.env) {
  const out = env.OUT_DIR || join(ROOT, 'dist');
  const statePath = env.STATE_FILE || join(ROOT, '.state/state.bin');
  const [owner, repo] = (env.GITHUB_REPOSITORY || 'local/simkl-ai-recs').split('/');
  const siteUrl = (env.SITE_URL || `https://${owner.toLowerCase()}.github.io/${repo}`).replace(/\/$/, '');
  const scheduled = env.GITHUB_EVENT_NAME === 'schedule';
  const config = parseConfig(env[CONFIG_VARIABLE]);
  const secrets = { simkl: env[SECRET_SIMKL]?.trim(), anthropic: env[SECRET_ANTHROPIC]?.trim() };
  const configured = Boolean(config.simklClientId && secrets.simkl);

  let state = null;
  if (configured) {
    const previous = await loadState(statePath, secrets.simkl);
    const client = new SimklClient({ clientId: config.simklClientId, refreshToken: secrets.simkl, token: previous?.token });
    const recommend = secrets.anthropic ? createAi({ apiKey: secrets.anthropic, tier: config.modelTier }) : null;
    state = await update({ config, secrets, state: previous, client, recommend, force: env.FORCE === 'true' });
    state.published = previous?.published;
  } else {
    console.log('Not set up yet: publishing the website without recommendations.');
  }

  const files = siteData({ config, state, configured, siteUrl, owner });
  const published = hash(files);
  const deploy = !scheduled || (configured && published !== state.published);
  if (deploy) await writeSite(out, files);
  if (configured) await saveState(statePath, { ...state, published }, secrets.simkl);
  console.log(deploy ? 'Site written.' : 'Nothing changed: no deployment needed.');
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `deploy=${deploy}\nconfigured=${configured}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.log(`::error::${error.message.replace(/\r?\n/g, ' ')}`);
    process.exitCode = 1;
  });
}
