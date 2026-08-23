import {
  WeeklyPlanVersionConflictError,
  type WeeklyPlanRepository,
} from '@macromap/database';
import {
  generateWeeklyDraft,
  MacroTargetsRequiredError,
} from './weekly-plans.js';

export interface WeeklyPlanScheduleEvent {
  readonly kind: 'weekly-plan-schedule';
}

export interface ScheduledPlanResult {
  readonly generated: number;
  readonly ineligible: number;
  readonly skipped: number;
  readonly weekStart: string;
}

export function isWeeklyPlanScheduleEvent(
  event: unknown,
): event is WeeklyPlanScheduleEvent {
  return (
    typeof event === 'object' &&
    event !== null &&
    'kind' in event &&
    event.kind === 'weekly-plan-schedule'
  );
}

export async function generateScheduledWeeklyDrafts(
  repository: WeeklyPlanRepository,
  now: Date,
): Promise<ScheduledPlanResult> {
  const weekStart = nextMondayInLondon(now);
  let generated = 0;
  let ineligible = 0;
  let skipped = 0;

  for (const subject of await repository.listPlanningSubjects()) {
    if ((await repository.find(subject, weekStart)) !== undefined) {
      skipped += 1;
      continue;
    }
    try {
      const stored = await generateWeeklyDraft(repository, subject, weekStart, {
        current: undefined,
        expectedVersion: undefined,
        preservePins: false,
      });
      if (stored === undefined) ineligible += 1;
      else generated += 1;
    } catch (error) {
      if (error instanceof MacroTargetsRequiredError) {
        ineligible += 1;
      } else if (error instanceof WeeklyPlanVersionConflictError) {
        skipped += 1;
      } else {
        throw error;
      }
    }
  }

  return { generated, ineligible, skipped, weekStart };
}

export function nextMondayInLondon(now: Date): string {
  if (Number.isNaN(now.valueOf())) {
    throw new RangeError('Invalid schedule time.');
  }

  const parts = new Map(
    new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: '2-digit',
      timeZone: 'Europe/London',
      year: 'numeric',
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  const date = new Date(
    `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}T00:00:00Z`,
  );
  const daysUntilMonday = (8 - date.getUTCDay()) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + daysUntilMonday);
  return date.toISOString().slice(0, 10);
}
