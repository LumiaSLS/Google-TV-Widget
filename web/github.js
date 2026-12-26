import { CONFIG_VARIABLE, WORKFLOW_FILE } from '../src/config.js';
import { seal } from './seal.js';

const MESSAGES = {
  401: 'GitHub does not accept this token. Copy it again, or create a new one if it has expired.',
  403: 'This token lacks a permission. It needs read and write access to Actions, Secrets and Variables.',
  404: 'This token cannot see the repository. Check that you selected it under "Repository access".',
};

export class GitHub {
  constructor({ token, owner, repo }) {
    this.token = token;
    this.base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  async call(method, path, body, { missingOk = false } = {}) {
    let response;
    try {
      response = await fetch(this.base + path, {
        method,
        cache: 'no-store',
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${this.token}` },
        body: body && JSON.stringify(body),
      });
    } catch {
      throw new Error('Could not reach GitHub. Check your connection and try again.');
    }
    if (response.ok) return response.status === 204 ? null : response.json().catch(() => null);
    if (missingOk && response.status === 404) return undefined;
    const detail = await response.json().catch(() => ({}));
    throw new Error(MESSAGES[response.status] ?? `GitHub answered with an error: ${detail.message ?? response.status}`);
  }

  /** What is stored already. Doubles as the check that the token has the right permissions. */
  async load() {
    this.branch = (await this.call('GET', '')).default_branch;
    const secrets = await this.call('GET', '/actions/secrets?per_page=100');
    const variable = await this.call('GET', `/actions/variables/${CONFIG_VARIABLE}`, null, { missingOk: true });
    return { secrets: secrets.secrets.map((s) => s.name), config: variable?.value ?? null };
  }

  async saveSecret(name, value) {
    this.key ??= await this.call('GET', '/actions/secrets/public-key');
    await this.call('PUT', `/actions/secrets/${name}`, { encrypted_value: seal(value, this.key.key), key_id: this.key.key_id });
  }

  async saveConfig(config) {
    const variable = { name: CONFIG_VARIABLE, value: JSON.stringify(config) };
    const updated = await this.call('PATCH', `/actions/variables/${CONFIG_VARIABLE}`, variable, { missingOk: true });
    if (updated === undefined) await this.call('POST', '/actions/variables', variable);
  }

  /** Starts the workflow and resolves to its finished run. */
  async runUpdate({ force, onProgress, pollMs = 5000, timeoutMs = 25 * 60_000 }) {
    const list = `/actions/workflows/${WORKFLOW_FILE}/runs?event=workflow_dispatch&per_page=1`;
    const before = (await this.call('GET', list)).workflow_runs[0]?.id;
    await this.call('POST', `/actions/workflows/${WORKFLOW_FILE}/dispatches`, { ref: this.branch, inputs: { force: String(force) } });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      const run = (await this.call('GET', list)).workflow_runs[0];
      if (!run || run.id === before) continue;
      onProgress?.(run);
      if (run.status === 'completed') return run;
    }
    throw new Error('The update is taking unusually long. Its progress is on the Actions tab of the repository.');
  }
}
