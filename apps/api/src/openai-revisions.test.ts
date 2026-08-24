import type { AiCallRepository, WeeklyPlanContext } from '@macromap/database';
import { generateWeeklyPlan } from '@macromap/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  createOpenAiRevisionInterpreter,
  monthlyAiCeilingMicrousd,
  revisionModel,
  revisionPromptVersion,
} from './openai-revisions.js';

const subject = 'subject-1';
const recipeId = '00000000-0000-4000-8000-000000000201';
const personId = '00000000-0000-4000-8000-000000000101';
const context = {
  people: [
    {
      displayName: 'Chris',
      id: personId,
      macroTargets: {
        carbsGrams: 200,
        fatGrams: 60,
        kcal: 1_765,
        proteinGrams: 130,
      },
    },
  ],
  recentDinnerRecipeIds: [],
  recipes: [
    {
      id: recipeId,
      ingredients: ['chicken breast'],
      mealTypes: ['breakfast', 'lunch', 'dinner'],
      nutrition: {
        carbsGrams: 50,
        fatGrams: 15,
        kcal: 500,
        proteinGrams: 40,
      },
      nutritionConfidence: 'high',
      tags: {
        cuisines: ['British'],
        flavours: ['fresh'],
        proteins: ['chicken'],
      },
      title: 'Chicken bowl',
    },
  ],
  snackReserve: 0.15,
} satisfies WeeklyPlanContext;
const plan = generateWeeklyPlan({ ...context, weekStart: '2026-08-24' });

describe('OpenAI weekly-plan interpretation', () => {
  it('sends only bounded recipe metadata and records actual usage', async () => {
    const calls = callRepository();
    const request = vi.fn().mockResolvedValue(openAiResponse(validIntent()));
    const interpreter = createOpenAiRevisionInterpreter({
      calls,
      fetch: request as unknown as typeof fetch,
      getApiKey: vi.fn().mockResolvedValue('secret-key'),
    });

    await expect(
      interpreter.interpret(subject, 'Less chicken this week.', plan, context),
    ).resolves.toEqual(validIntent());

    expect(calls.reserve).toHaveBeenCalledWith(
      subject,
      expect.objectContaining({
        feature: 'weekly-plan-revision',
        maximumCostMicrousd: expect.any(Number),
        model: revisionModel,
        monthlyCeilingMicrousd: monthlyAiCeilingMicrousd,
        promptVersion: revisionPromptVersion,
      }),
    );
    const [url, options] = request.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/responses');
    const body = JSON.parse(String(options.body)) as {
      input: Array<{ content: string; role: string }>;
      model: string;
      safety_identifier: string;
      service_tier: string;
      store: boolean;
      tools: unknown[];
    };
    expect(body).toMatchObject({
      model: revisionModel,
      service_tier: 'default',
      store: false,
      tools: [],
    });
    expect(body.safety_identifier).toMatch(/^[a-f0-9]{64}$/u);
    expect(body.input[0]!.content).toContain('only overnight oats');
    const sentContext = JSON.parse(body.input[1]!.content) as object;
    expect(JSON.stringify(sentContext)).toContain('chicken breast');
    expect(JSON.stringify(sentContext)).not.toContain('nutrition');
    expect(JSON.stringify(sentContext)).not.toContain('macroTargets');
    expect(JSON.stringify(sentContext)).not.toContain('snackReserve');
    expect(calls.finish).toHaveBeenCalledWith('call-1', {
      estimatedCostMicrousd: 320,
      inputTokens: 1_000,
      outputTokens: 100,
      status: 'succeeded',
    });
  });

  it('retries one invalid structured response and records both attempts', async () => {
    const calls = callRepository();
    vi.mocked(calls.reserve)
      .mockResolvedValueOnce('call-1')
      .mockResolvedValueOnce('call-2');
    const request = vi
      .fn()
      .mockResolvedValueOnce(openAiResponse({}))
      .mockResolvedValueOnce(openAiResponse(validIntent()));
    const interpreter = createOpenAiRevisionInterpreter({
      calls,
      fetch: request as unknown as typeof fetch,
      getApiKey: vi.fn().mockResolvedValue('secret-key'),
    });

    await interpreter.interpret(subject, 'Less chicken.', plan, context);

    expect(request).toHaveBeenCalledTimes(2);
    expect(calls.finish).toHaveBeenNthCalledWith(
      1,
      'call-1',
      expect.objectContaining({ status: 'invalid' }),
    );
    expect(calls.finish).toHaveBeenNthCalledWith(
      2,
      'call-2',
      expect.objectContaining({ status: 'succeeded' }),
    );
  });

  it('rejects a high-confidence response with no operations', async () => {
    const calls = callRepository();
    vi.mocked(calls.reserve)
      .mockResolvedValueOnce('call-1')
      .mockResolvedValueOnce('call-2');
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        openAiResponse({
          confidence: 'high',
          operations: [],
          schemaVersion: 2,
          summary: 'Breakfast updated.',
        }),
      )
      .mockResolvedValueOnce(openAiResponse(validIntent()));
    const interpreter = createOpenAiRevisionInterpreter({
      calls,
      fetch: request as unknown as typeof fetch,
      getApiKey: vi.fn().mockResolvedValue('secret-key'),
    });

    await interpreter.interpret(
      subject,
      'Only overnight oats for breakfast.',
      plan,
      context,
    );

    expect(request).toHaveBeenCalledTimes(2);
    expect(calls.finish).toHaveBeenNthCalledWith(
      1,
      'call-1',
      expect.objectContaining({ status: 'invalid' }),
    );
  });

  it('does not retry dependency failures', async () => {
    const calls = callRepository();
    const request = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 500 }));
    const interpreter = createOpenAiRevisionInterpreter({
      calls,
      fetch: request as unknown as typeof fetch,
      getApiKey: vi.fn().mockResolvedValue('secret-key'),
    });

    await expect(
      interpreter.interpret(subject, 'Less chicken.', plan, context),
    ).rejects.toThrow('could not interpret');
    expect(request).toHaveBeenCalledOnce();
    expect(calls.fail).toHaveBeenCalledWith('call-1');
  });

  it('accepts a bounded 500-recipe catalogue', async () => {
    const calls = callRepository();
    const request = vi.fn().mockResolvedValue(openAiResponse(validIntent()));
    const interpreter = createOpenAiRevisionInterpreter({
      calls,
      fetch: request as unknown as typeof fetch,
      getApiKey: vi.fn().mockResolvedValue('secret-key'),
    });
    const recipes = Array.from({ length: 500 }, (_, index) => ({
      ...context.recipes[0]!,
      id: `00000000-0000-4000-8000-${String(index + 201).padStart(12, '0')}`,
      title: `Recipe ${index + 1}`,
    }));

    await expect(
      interpreter.interpret(subject, 'Less chicken.', plan, {
        ...context,
        recipes,
      }),
    ).resolves.toEqual(validIntent());
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects a catalogue beyond the approved limit before reserving cost', async () => {
    const calls = callRepository();
    const request = vi.fn();
    const interpreter = createOpenAiRevisionInterpreter({
      calls,
      fetch: request as unknown as typeof fetch,
      getApiKey: vi.fn(),
    });
    const recipes = Array.from({ length: 501 }, (_, index) => ({
      ...context.recipes[0]!,
      id: `00000000-0000-4000-8000-${String(index + 201).padStart(12, '0')}`,
      title: `Recipe ${index + 1}`,
    }));

    await expect(
      interpreter.interpret(subject, 'Less chicken.', plan, {
        ...context,
        recipes,
      }),
    ).rejects.toThrow('up to 500 recipes');
    expect(calls.reserve).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});

function validIntent() {
  return {
    confidence: 'high' as const,
    operations: [
      {
        maximumOccurrences: 2,
        recipeIds: [recipeId],
        type: 'limit-recipes' as const,
      },
    ],
    schemaVersion: 2 as const,
    summary: 'Use chicken less often.',
  };
}

function openAiResponse(intent: unknown): Response {
  return new Response(
    JSON.stringify({
      output: [
        {
          content: [{ text: JSON.stringify(intent), type: 'output_text' }],
          type: 'message',
        },
      ],
      usage: { input_tokens: 1_000, output_tokens: 100 },
    }),
    { headers: { 'content-type': 'application/json' }, status: 200 },
  );
}

function callRepository(): AiCallRepository {
  return {
    fail: vi.fn().mockResolvedValue(undefined),
    finish: vi.fn().mockResolvedValue(undefined),
    reserve: vi.fn().mockResolvedValue('call-1'),
  };
}
