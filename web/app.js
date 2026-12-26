import {
  DEFAULTS, KIND_ORDER, normalizeConfig, parseConfig, ratingWeight, SECRET_ANTHROPIC, SECRET_SIMKL,
} from '../src/config.js';
import { GitHub } from './github.js';
import { requestCode, waitForApproval } from './simkl-connect.js';

const $ = (id) => document.getElementById(id);
const base = new URL('.', location.href);

let github = null;
let refreshToken = null; // Held in memory only, until it is saved as a repository secret.
let stored = new Set();
let pendingCode = null;
let busy = false;

function note(id, text, tone = '') {
  $(id).textContent = text;
  $(id).dataset.tone = tone;
}

// ---- Published lists -------------------------------------------------------------------------

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function poster(meta) {
  const image = element('img', { src: meta.poster ?? '', alt: '', loading: 'lazy', width: 170, height: 250 });
  image.addEventListener('error', () => image.classList.add('missing'), { once: true });
  const because = meta.because ? element('span', { className: 'because' }, `Like ${meta.because.title}, `, element('b', {}, `${meta.because.rating}`)) : '';
  return element('li', {}, element('a', { href: meta.simklUrl, target: '_blank', rel: 'noopener', title: meta.reason ?? '' },
    image, element('span', { className: 'title' }, meta.name), because));
}

const SOURCE = { ai: 'Ranked with Claude', similarity: 'Ranked without Claude' };

function list(info, metas) {
  const updated = info.updatedAt && new Date(info.updatedAt).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const about = [SOURCE[info.by], updated].filter(Boolean).join(', ');
  const section = element('section', { className: 'list' }, element('div', { className: 'list-head' }, element('h2', {}, info.name), element('p', {}, about)));
  if (info.warning) section.append(element('p', { className: info.by === 'none' ? 'hint' : 'warning' }, info.warning));
  if (metas.length) section.append(element('ul', { className: 'posters', tabIndex: 0, ariaLabel: info.name }, ...metas.map(poster)));
  return section;
}

async function showPublished() {
  const get = async (path) => {
    const url = new URL(path, base);
    url.searchParams.set('t', Date.now()); // Past GitHub's own cache, which lags a deployment.
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
  };
  let status;
  try {
    status = await get('status.json');
  } catch {
    return; // Opened without a build behind it. The setup form still works.
  }
  if (!status.configured) return;
  const lists = await Promise.all(status.catalogs.map(async (info) => list(info, (await get(info.path)).metas)));
  $('lists').replaceChildren(...lists);
  $('lists').hidden = false;
  $('install').hidden = false;
  $('setup-title').textContent = 'Settings';
  $('setup-lead').textContent = 'To change something, unlock the settings with a GitHub token first.';
}

// ---- Form ------------------------------------------------------------------------------------

function guessRepository() {
  const [, first] = location.pathname.split('/');
  if (!location.hostname.endsWith('.github.io')) return;
  $('owner').value = location.hostname.split('.')[0];
  $('repo').value = first || location.hostname;
}

function updateTokenLink() {
  const repo = $('repo').value.trim();
  const url = new URL('https://github.com/settings/personal-access-tokens/new');
  url.searchParams.set('name', 'Simkl recommendations setup');
  url.searchParams.set('description', `Lets the settings page of ${repo || 'the add-on'} save its configuration`);
  if ($('owner').value.trim()) url.searchParams.set('target_name', $('owner').value.trim());
  url.searchParams.set('expires_in', '7');
  for (const permission of ['actions', 'secrets', 'actions_variables']) url.searchParams.set(permission, 'write');
  $('token-link').href = url;
  $('repo-name').textContent = repo || 'your repository';
}

function drawChart() {
  const influence = Number($('influence').value);
  const bars = [];
  const words = [];
  for (let rating = 1; rating <= 10; rating += 1) {
    const weight = ratingWeight(rating, influence);
    const bar = element('i', { className: weight < 0 ? 'down' : 'up' });
    bar.style.height = `${Math.abs(weight) * 100}%`;
    const percent = Math.round(weight * 100);
    bars.push(element('div', { className: 'column' },
      element('div', { className: 'above' }, weight > 0 ? bar : ''),
      element('span', {}, String(rating)),
      element('div', { className: 'below' }, weight < 0 ? bar : '')));
    words.push(`${rating}: ${percent}%`);
  }
  $('chart').replaceChildren(...bars);
  $('chart').ariaLabel = `Weight of each rating. ${words.join(', ')}`;
}

function fillForm(config) {
  $('client-id').value = config.simklClientId;
  for (const kind of KIND_ORDER) $(`kind-${kind}`).checked = config.catalogs[kind];
  $('influence').value = config.influence;
  $('count').value = config.count;
  $('exclude-planned').checked = config.excludePlanned;
  $('model').value = config.modelTier;
  const refresh = [...$('refresh').options].map((o) => Number(o.value)).filter((days) => days <= config.refreshDays).pop();
  $('refresh').value = String(refresh);
  drawChart();
}

function readForm() {
  return normalizeConfig({
    simklClientId: $('client-id').value,
    catalogs: Object.fromEntries(KIND_ORDER.map((kind) => [kind, $(`kind-${kind}`).checked])),
    influence: $('influence').value,
    count: $('count').value,
    excludePlanned: $('exclude-planned').checked,
    refreshDays: $('refresh').value,
    modelTier: $('model').value,
  });
}

function updateButtons() {
  const ready = Boolean(github) && !busy;
  for (const id of ['step-simkl', 'step-claude', 'step-lists']) $(id).disabled = !ready;
  $('step-github').disabled = busy;
  $('save').disabled = !ready;
  $('rebuild').disabled = !ready;
  $('rebuild').hidden = !stored.has(SECRET_SIMKL);
}

async function unlock() {
  note('github-note', 'Checking…');
  $('unlock').disabled = true;
  try {
    const candidate = new GitHub({ token: $('token').value.trim(), owner: $('owner').value.trim(), repo: $('repo').value.trim() });
    const { secrets, config } = await candidate.load();
    github = candidate;
    stored = new Set(secrets);
    fillForm(parseConfig(config));
    note('github-note', 'Unlocked. Carry on below.', 'good');
    if (stored.has(SECRET_SIMKL)) {
      note('simkl-note', 'Already connected. Connect again only to switch accounts.', 'good');
      $('connect').textContent = 'Connect again';
    }
    if (stored.has(SECRET_ANTHROPIC)) {
      note('claude-note', 'A key is saved. Leave the field empty to keep it.', 'good');
    }
  } catch (error) {
    github = null;
    note('github-note', error.message, 'bad');
  }
  $('unlock').disabled = false;
  updateButtons();
}

async function connectSimkl() {
  const clientId = $('client-id').value.trim();
  if (!clientId) return note('simkl-note', 'Enter the client ID first.', 'bad');
  pendingCode?.abort();
  const attempt = new AbortController();
  pendingCode = attempt;
  note('simkl-note', 'Asking Simkl for a code…');
  try {
    const code = await requestCode(clientId);
    if (attempt.signal.aborted) return;
    $('user-code').textContent = code.user_code;
    const link = new URL(code.verification_uri_complete ?? code.verification_uri);
    if (link.protocol === 'https:' && link.hostname.endsWith('simkl.com')) $('approve').href = link;
    $('code-box').hidden = false;
    note('simkl-note', 'Waiting for your approval…');
    const token = await waitForApproval(clientId, code, attempt.signal);
    if (!token) return;
    refreshToken = token;
    note('simkl-note', 'Connected. Save below to keep it.', 'good');
  } catch (error) {
    if (!attempt.signal.aborted) note('simkl-note', error.message, 'bad');
  }
  if (pendingCode === attempt) $('code-box').hidden = true;
}

function problemWith(config) {
  if (!refreshToken && !stored.has(SECRET_SIMKL)) return 'Connect Simkl first (step 2).';
  if (!config.simklClientId) return 'Enter your Simkl client ID (step 2).';
  if (!KIND_ORDER.some((kind) => config.catalogs[kind])) return 'Choose at least one list (step 4).';
  return null;
}

async function save({ force = false } = {}) {
  const config = readForm();
  const problem = problemWith(config);
  if (problem) return note('progress', problem, 'bad');
  busy = true;
  updateButtons();
  try {
    note('progress', 'Saving…');
    if (refreshToken) {
      await github.saveSecret(SECRET_SIMKL, refreshToken);
      stored.add(SECRET_SIMKL);
      refreshToken = null;
    }
    const key = $('claude-key').value.trim();
    if (key) {
      await github.saveSecret(SECRET_ANTHROPIC, key);
      stored.add(SECRET_ANTHROPIC);
      $('claude-key').value = '';
      note('claude-note', 'A key is saved. Leave the field empty to keep it.', 'good');
    }
    await github.saveConfig(config);
    fillForm(config);
    note('progress', 'Saved. Building your lists on GitHub, which takes a few minutes. You can close this page.');
    const run = await github.runUpdate({ force });
    if (run.conclusion === 'success') {
      await showPublished();
      note('progress', 'Your lists are ready.', 'good');
      $('install').scrollIntoView({ behavior: 'smooth' });
    } else {
      note('progress', 'Building failed. ', 'bad');
      $('progress').append(element('a', { href: run.html_url, target: '_blank', rel: 'noopener' }, 'See the reason on GitHub'));
    }
  } catch (error) {
    note('progress', error.message, 'bad');
  }
  busy = false;
  updateButtons();
}

const manifestUrl = new URL('manifest.json', base).href;
$('manifest-url').value = manifestUrl;
$('open-app').href = manifestUrl.replace(/^https?:/, 'stremio:');
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(manifestUrl);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy address'; }, 2000);
  } catch {
    $('manifest-url').select();
  }
});
$('manifest-url').addEventListener('focus', () => $('manifest-url').select());
$('owner').addEventListener('input', updateTokenLink);
$('repo').addEventListener('input', updateTokenLink);
$('influence').addEventListener('input', drawChart);
$('unlock').addEventListener('click', unlock);
$('token').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  unlock();
});
$('client-id').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  connectSimkl();
});
$('connect').addEventListener('click', connectSimkl);
$('form').addEventListener('submit', (event) => { event.preventDefault(); save(); });
$('rebuild').addEventListener('click', () => save({ force: true }));

guessRepository();
updateTokenLink();
fillForm(normalizeConfig(DEFAULTS));
updateButtons();
showPublished();
