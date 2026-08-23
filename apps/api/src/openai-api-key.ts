import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';

export function createOpenAiApiKeyProvider(
  secretName: string,
  client: SecretsManagerClient = new SecretsManagerClient({}),
): () => Promise<string> {
  let cached: string | undefined;
  return async () => {
    if (cached !== undefined) return cached;
    const response = await client.send(
      new GetSecretValueCommand({ SecretId: secretName }),
    );
    const value = response.SecretString?.trim();
    if (value === undefined || value === '') {
      throw new Error('The OpenAI API key is unavailable.');
    }
    cached = value;
    return value;
  };
}
