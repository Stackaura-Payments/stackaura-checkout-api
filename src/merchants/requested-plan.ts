import { BadRequestException } from '@nestjs/common';

export const SELF_SERVE_PLAN_CODES = ['starter', 'growth'] as const;

export function readRequestedPlanCode(value: unknown) {
  if (value === undefined) return null;
  if (value === 'starter' || value === 'growth') return value;
  throw new BadRequestException(
    'requestedPlanCode must be starter or growth',
  );
}
