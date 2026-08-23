import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

export function createOpenAiApiKeyProvider(
  parameterName: string,
  client: SSMClient = new SSMClient({}),
): () => Promise<string> {
  let cached: string | undefined;
  return async () => {
    if (cached !== undefined) return cached;
    const response = await client.send(
      new GetParameterCommand({ Name: parameterName, WithDecryption: true }),
    );
    const value = response.Parameter?.Value?.trim();
    if (value === undefined || value === '') {
      throw new Error('The OpenAI API key is unavailable.');
    }
    cached = value;
    return value;
  };
}
