import { describe, expect, it } from 'vitest';
import { spanFor } from '../apps/api/src/span.js';

const stops = ['A', 'B', 'C', 'D'].map((code, i) => ({ code, seq: i + 1 }));

describe('spanFor', () => {
  it('builds half-open ranges', () => {
    expect(spanFor(stops, 'A', 'D')?.range).toBe('[1,4)');
    expect(spanFor(stops, 'A', 'B')?.range).toBe('[1,2)');
    expect(spanFor(stops, 'B', 'D')?.range).toBe('[2,4)');
  });

  it('rejects unknown, reversed and zero-length journeys', () => {
    expect(spanFor(stops, 'A', 'Z')).toBeNull();
    expect(spanFor(stops, 'Z', 'D')).toBeNull();
    expect(spanFor(stops, 'D', 'A')).toBeNull();
    expect(spanFor(stops, 'B', 'B')).toBeNull();
  });
});
