import { describe, expect, it } from 'vitest';
import { TurnDetector, type TurnEvent } from '../turnDetector';

/** Feed a constant level every 50 ms; returns the notable events. */
function run(d: TurnDetector, level: number, from: number, ms: number): TurnEvent[] {
  const events: TurnEvent[] = [];
  for (let t = from; t < from + ms; t += 50) {
    const e = d.push(level, t);
    if (e !== 'none') events.push(e);
    if (e === 'end' || e === 'idle') break;
  }
  return events;
}

describe('TurnDetector', () => {
  it('ends the turn once the speaker goes quiet', () => {
    const d = new TurnDetector(0);
    expect(run(d, 0.1, 0, 1000)).toEqual(['speech']);
    expect(run(d, 0.002, 1000, 1000)).toEqual([]);
    expect(run(d, 0.002, 2000, 500)).toEqual(['end']);
  });

  it('allows pauses between words', () => {
    const d = new TurnDetector(0);
    run(d, 0.1, 0, 500);
    expect(run(d, 0.002, 500, 700)).toEqual([]);
    expect(run(d, 0.1, 1200, 500)).toEqual([]);
  });

  it('ignores a click', () => {
    const d = new TurnDetector(0);
    d.push(0.5, 0);
    expect(d.push(0.002, 50)).toBe('none');
    expect(run(d, 0.002, 100, 3000)).toEqual([]);
  });

  it('learns steady background noise instead of treating it as speech', () => {
    const d = new TurnDetector(0);
    run(d, 0.013, 0, 5000);
    expect(run(d, 0.025, 5000, 1000)).toEqual([]);
    expect(run(d, 0.12, 6000, 500)).toEqual(['speech']);
  });

  it('hears a faint microphone when told to', () => {
    expect(run(new TurnDetector(0), 0.008, 0, 1000)).toEqual([]);
    const d = new TurnDetector(0, 0.005);
    run(d, 0.001, 0, 200);
    expect(run(d, 0.008, 200, 400)).toEqual(['speech']);
    expect(run(d, 0.001, 600, 1500)).toEqual(['end']);
  });

  it('ends the turn on a microphone that hisses louder than the threshold', () => {
    const d = new TurnDetector(0, 0.005);
    run(d, 0.013, 0, 2000);
    run(d, 0.12, 2000, 1500);
    expect(run(d, 0.013, 3500, 2000)).toEqual(['end']);
  });

  it('ignores hiss from before the noise filter settled', () => {
    const d = new TurnDetector(0, 0.005);
    run(d, 0.02, 0, 700);
    expect(run(d, 0.001, 700, 2000)).toEqual([]);
    expect(run(d, 0.1, 2700, 1000)).toEqual(['speech']);
    expect(run(d, 0.001, 3700, 1500)).toEqual(['end']);
  });

  it('is not thrown off by a bump before quiet speech', () => {
    const d = new TurnDetector(0, 0.005);
    run(d, 0.1, 0, 300);
    d.push(0.9, 300);
    expect(run(d, 0.1, 350, 3000)).toEqual([]);
  });

  it('caps very long turns', () => {
    const d = new TurnDetector(0);
    expect(run(d, 0.1, 0, 60_000)).toEqual(['speech', 'end']);
  });

  it('trims lead-in silence, then gives up when nobody speaks', () => {
    const events = run(new TurnDetector(0), 0.002, 0, 70_000);
    expect(events.filter((e) => e === 'trim')).toHaveLength(7);
    expect(events.at(-1)).toBe('idle');
  });
});
