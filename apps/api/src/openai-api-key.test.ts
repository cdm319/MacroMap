import type { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { describe, expect, it, vi } from 'vitest';
import { createOpenAiApiKeyProvider } from './openai-api-key.js';

describe('OpenAI API key provider', () => {
  it('reads the configured secret once and caches its value', async () => {
    const send = vi.fn().mockResolvedValue({
      SecretString: '  secret-key  ',
    });
    const getApiKey = createOpenAiApiKeyProvider('macromap/openai-key', {
      send,
    } as unknown as SecretsManagerClient);

    await expect(getApiKey()).resolves.toBe('secret-key');
    await expect(getApiKey()).resolves.toBe('secret-key');

    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0].input).toEqual({
      SecretId: 'macromap/openai-key',
    });
  });

  it('rejects an empty parameter', async () => {
    const getApiKey = createOpenAiApiKeyProvider('macromap/openai-key', {
      send: vi.fn().mockResolvedValue({ SecretString: ' ' }),
    } as unknown as SecretsManagerClient);

    await expect(getApiKey()).rejects.toThrow(
      'The OpenAI API key is unavailable.',
    );
  });
});
