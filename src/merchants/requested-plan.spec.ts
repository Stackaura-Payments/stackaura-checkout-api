import { readRequestedPlanCode } from './requested-plan';

describe('requested merchant plan', () => {
  it.each(['starter', 'growth'])('accepts the self-serve plan %s', (plan) => {
    expect(readRequestedPlanCode(plan)).toBe(plan);
  });

  it('preserves signup compatibility when no plan was requested', () => {
    expect(readRequestedPlanCode(undefined)).toBeNull();
  });

  it.each(['scale', 'invalid', {}, null])('rejects the unsupported value %p', (plan) => {
    expect(() => readRequestedPlanCode(plan)).toThrow(
      'requestedPlanCode must be starter or growth',
    );
  });
});
