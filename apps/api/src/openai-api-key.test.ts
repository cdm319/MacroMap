import type { SSMClient } from '@aws-sdk/client-ssm';
import { describe, expect, it, vi } from 'vitest';
import { createOpenAiApiKeyProvider } from './openai-api-key.js';

describe('OpenAI API key provider', () => {
  it('decrypts the configured parameter once and caches its value', async () => {
    const send = vi.fn().mockResolvedValue({
      Parameter: { Value: '  secret-key  ' },
    });
    const getApiKey = createOpenAiApiKeyProvider('/macromap/openai-key', {
      send,
    } as unknown as SSMClient);

    await expect(getApiKey()).resolves.toBe('secret-key');
    await expect(getApiKey()).resolves.toBe('secret-key');

    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0].input).toEqual({
      Name: '/macromap/openai-key',
      WithDecryption: true,
    });
  });

  it('rejects an empty parameter', async () => {
    const getApiKey = createOpenAiApiKeyProvider('/macromap/openai-key', {
      send: vi.fn().mockResolvedValue({ Parameter: { Value: ' ' } }),
    } as unknown as SSMClient);

    await expect(getApiKey()).rejects.toThrow(
      'The OpenAI API key is unavailable.',
    );
  });
});
