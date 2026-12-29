import { describe, expect, it } from 'vitest';
import { formatDate, saoPauloDayBounds } from './index';

describe('formatDate', () => {
  it('keeps a date-only value on its calendar day', () => {
    expect(formatDate('1954-03-12')).toBe('12/03/1954');
  });

  it('shows an instant on its São Paulo day', () => {
    expect(formatDate('2026-12-29T01:30:00Z')).toBe('28/12/2026');
  });
});

describe('saoPauloDayBounds', () => {
  it('uses the São Paulo day, not the UTC one, late in the evening', () => {
    expect(saoPauloDayBounds(new Date('2026-12-29T01:30:00Z'))).toEqual({
      start: '2026-12-28T00:00:00-03:00',
      end: '2026-12-29T00:00:00-03:00',
    });
  });

  it('rolls over month and year', () => {
    expect(saoPauloDayBounds(new Date('2026-12-31T15:00:00Z')).end).toBe('2027-01-01T00:00:00-03:00');
  });
});
