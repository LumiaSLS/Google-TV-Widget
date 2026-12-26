import assert from 'node:assert/strict';
import { test } from 'node:test';
import sodium from 'libsodium-wrappers';
import { normalizeConfig, parseConfig } from '../src/config.js';
import { seal } from '../web/seal.js';

test('secrets sealed in the browser open with libsodium, as on GitHub', async () => {
  await sodium.ready;
  const keys = sodium.crypto_box_keypair();
  const sealed = seal('simkl_rt_Zürich', sodium.to_base64(keys.publicKey, sodium.base64_variants.ORIGINAL));
  const opened = sodium.crypto_box_seal_open(sodium.from_base64(sealed, sodium.base64_variants.ORIGINAL), keys.publicKey, keys.privateKey);
  assert.equal(sodium.to_string(opened), 'simkl_rt_Zürich');
});

test('settings survive a round trip and bad values fall back to safe ones', () => {
  const config = normalizeConfig({ simklClientId: ' abc ', count: 999, influence: 'x', modelTier: 'other', catalogs: { anime: false } });
  assert.deepEqual([config.simklClientId, config.count, config.influence, config.modelTier], ['abc', 60, 2, 'opus']);
  assert.deepEqual(config.catalogs, { tv: true, movies: true, anime: false });
  assert.deepEqual(parseConfig(JSON.stringify(config)), config);
  assert.throws(() => parseConfig('{'), /Save the settings again/);
});
