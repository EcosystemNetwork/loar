/** Gemini costs are priced from the model registry; pin the rates they resolve to. */
import { describe, expect, it } from 'vitest';
import { getProviderPricePerMtok } from '../services/llm-models/registry';

describe('getProviderPricePerMtok', () => {
  it('returns the registry rates for the Gemini models we record costs for', () => {
    expect(getProviderPricePerMtok('gemini-2.5-flash')).toEqual({ input: 0.3, output: 2.5 });
    expect(getProviderPricePerMtok('gemini-2.5-pro')).toEqual({ input: 1.25, output: 10 });
  });

  it('throws for an unknown model instead of recording a wrong cost', () => {
    expect(() => getProviderPricePerMtok('nope')).toThrow(/No pricing/);
  });
});
