import { describe, expect, it } from 'vitest';
import { parseHiveCsamResponse } from '../services/fingerprint/csam-providers';

// Shapes follow Hive's CSAM Detection combined API docs.
const wrap = (output: unknown, code = 200) => ({
  status: [{ status: { code, message: 'SUCCESS' }, response: { input: { id: 'task-1' }, output } }],
});
const pred = (csam: number) => ({
  csam_classifier: { csam, pornography: (1 - csam) / 2, other: (1 - csam) / 2 },
});
const hash = (hashSet: string, extra: Record<string, unknown> = {}) => ({
  hashType: 'saferhashv0',
  matchTypes: ['CSAM'],
  reasons: ['matched'],
  sources: [{ hashSet, matches: [{ sourceId: 'x', matchDistance: 0 }] }],
  classifierPrediction: null,
  ...extra,
});

describe('parseHiveCsamResponse', () => {
  it('passes a clean image', () => {
    const r = parseHiveCsamResponse(
      wrap({
        file: { fileType: 'image', reasons: [], classifierPrediction: pred(0.00003) },
        hashes: [],
      }),
      0.5
    );
    expect(r).toMatchObject({ match: false, vendorReferenceId: 'task-1' });
    expect(r.confidence).toBeCloseTo(0.00003);
  });

  it('blocks a known-CSAM hash match', () => {
    const r = parseHiveCsamResponse(
      wrap({
        file: { fileType: 'image', reasons: ['matched'], classifierPrediction: null },
        hashes: [hash('thorn')],
      }),
      0.5
    );
    expect(r.match).toBe(true);
  });

  it('ignores matches only in Thorn test content', () => {
    const r = parseHiveCsamResponse(
      wrap({
        file: { fileType: 'image', reasons: ['matched'], classifierPrediction: pred(0.001) },
        hashes: [hash('test')],
      }),
      0.5
    );
    expect(r.match).toBe(false);
  });

  it('blocks a classifier hit, by reason or by score', () => {
    expect(
      parseHiveCsamResponse(
        wrap({ file: { reasons: ['csam'], classifierPrediction: null }, hashes: [] }),
        0.5
      ).match
    ).toBe(true);
    expect(
      parseHiveCsamResponse(
        wrap({ file: { reasons: [], classifierPrediction: pred(0.98) }, hashes: [] }),
        0.5
      ).match
    ).toBe(true);
  });

  it('checks every video scene, not just the first', () => {
    const r = parseHiveCsamResponse(
      wrap({
        file: { fileType: 'video', reasons: [], classifierPrediction: null },
        hashes: [
          { reasons: [], sources: [], classifierPrediction: pred(0.01), frameIndex: 0 },
          { reasons: [], sources: [], classifierPrediction: pred(0.9), frameIndex: 30 },
        ],
      }),
      0.5
    );
    expect(r.match).toBe(true);
    expect(r.confidence).toBeCloseTo(0.9);
  });

  it('reads every frame of the older per-frame format', () => {
    const frame = (score: number) => ({ classes: [{ class: 'csam', score }] });
    expect(parseHiveCsamResponse(wrap([frame(0.01), frame(0.7)]), 0.5).match).toBe(true);
    expect(parseHiveCsamResponse(wrap([frame(0.01), frame(0.02)]), 0.5).match).toBe(false);
  });

  it('fails closed on anything it does not understand', () => {
    expect(() => parseHiveCsamResponse({}, 0.5)).toThrow();
    expect(() => parseHiveCsamResponse(wrap({ something: 'new' }), 0.5)).toThrow();
    expect(() => parseHiveCsamResponse(wrap(null), 0.5)).toThrow();
    expect(() =>
      parseHiveCsamResponse(wrap({ file: { reasons: [] }, hashes: [] }, 500), 0.5)
    ).toThrow();
  });
});
