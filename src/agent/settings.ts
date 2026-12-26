import { credentials, updateCredentials } from '../store/credentials.js';
import { readConfig, saveConfig, validateModel, type ModelConfig } from '../store/config.js';
import { createProvider, type ModelProvider } from './provider.js';
import { oauthStatus } from './oauth.js';

// Bind a saved key to the exact protocol and endpoint it was entered for.
const endpoint = (m: ModelConfig) => JSON.stringify([m.backend, m.baseUrl]);
function savedKey(dir: string, m: ModelConfig) {
  const api = credentials(dir).api;
  return api?.endpoint === endpoint(m) ? api.key : undefined;
}

export function configuredProvider(dir: string, m: ModelConfig) {
  if (m.authMode === 'openai-oauth') {
    const tokens = credentials(dir).oauth;
    if (!tokens || (m.oauthClientId && tokens.clientId !== m.oauthClientId)) return;
    return createProvider(m.backend, { model: m.model, oauthDir: dir });
  }
  return createProvider(m.backend, { ...m, apiKey: savedKey(dir, m) });
}

export function modelStatus(dir: string, provider?: ModelProvider) {
  const m = readConfig(dir).model;
  return {
    authMode: m?.authMode ?? 'api-key', backend: m?.backend ?? provider?.backend ?? 'openai-responses',
    model: m?.model ?? provider?.model, baseUrl: m?.baseUrl,
    hasApiKey: !!m && !!savedKey(dir, m), oauth: oauthStatus(dir),
    active: provider ? 'inference' : 'collect',
  };
}

export function applyModel(dir: string, fields: Record<string, unknown>) {
  const { apiKey, ...rest } = fields;
  const config = readConfig(dir);
  const m = validateModel(rest as unknown as ModelConfig);
  m.oauthClientId ??= config.model?.oauthClientId;
  const previous = credentials(dir);
  const publicFields = [m.model, m.baseUrl, m.oauthClientId];
  for (const secret of [apiKey, previous.api?.key, previous.oauth?.accessToken, previous.oauth?.refreshToken]) {
    if (typeof secret === 'string' && secret && publicFields.some(s => s === secret || (secret.length >= 8 && s?.includes(secret))))
      throw Error('Credential in public settings');
  }
  if (m.authMode === 'openai-oauth') {
    if (apiKey !== undefined) throw Error('Invalid credential');
    if (previous.oauth && !configuredProvider(dir, m)) throw Error('Sign out before switching clients');
  } else {
    if (apiKey !== undefined && (typeof apiKey !== 'string' || /[^!-~]/.test(apiKey))) throw Error();
    const key = apiKey === undefined ? savedKey(dir, m) : apiKey || undefined;
    createProvider(m.backend, { ...m, apiKey: key });
    if (apiKey !== undefined)
      updateCredentials(dir, { api: key ? { endpoint: endpoint(m), key } : undefined });
  }
  try {
    saveConfig(dir, { ...config, model: m });
  } catch (error) {
    if (apiKey !== undefined) updateCredentials(dir, { api: previous.api });
    throw error;
  }
}
