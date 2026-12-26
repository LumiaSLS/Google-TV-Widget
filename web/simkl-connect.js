// Simkl's device flow: show a short code, let the person approve it on simkl.com, poll for tokens.
const API = 'https://api.simkl.com/oauth2';

async function post(path, params) {
  let response;
  try {
    response = await fetch(`${API}/${path}`, { method: 'POST', body: new URLSearchParams(params) });
  } catch {
    throw new Error('Could not reach Simkl. Check your connection and try again.');
  }
  return { ok: response.ok, data: await response.json().catch(() => ({})) };
}

export async function requestCode(clientId) {
  const { ok, data } = await post('device', { client_id: clientId, scope: 'media:read' });
  if (ok) return data;
  if (data.error === 'invalid_client') {
    throw new Error('Simkl does not know this client ID. Copy it again, and make sure the app uses AUTH V2.');
  }
  throw new Error(`Simkl answered with an error: ${data.error_description ?? data.error ?? 'unknown'}`);
}

/** Resolves to the refresh token. Simkl never reports a "no", so the code's own expiry ends it. */
export async function waitForApproval(clientId, code, signal) {
  let interval = code.interval ?? 5;
  const deadline = Date.now() + code.expires_in * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    if (signal.aborted) return null;
    const { ok, data } = await post('token', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: clientId,
      device_code: code.device_code,
    });
    if (signal.aborted) return null;
    if (ok) return data.refresh_token;
    if (data.error === 'slow_down') interval += 5;
    else if (data.error === 'expired_token') break;
    else if (data.error !== 'authorization_pending') throw new Error(`Simkl answered with an error: ${data.error_description ?? data.error}`);
  }
  throw new Error('The code expired before it was approved. Get a new one and try again.');
}
