import { describe, expect, it } from 'vitest';
import { selectTourDirectoryEntries } from './selectTourDirectoryEntries';

const options = { search: '', status: 'all', dateScope: 'all', todayMs: Date.UTC(2026, 11, 12), exactId: null };
const tours = {
  PAST_A: { name: 'August', startDate: '01/08/2026', endDate: '05/08/2026' },
  PAST_B: { name: 'October', startDate: '2026-10-01', endDate: '2026-10-05' },
  LIVE: { name: 'Cairngorms', startDate: '10/12/2026', endDate: '15/12/2026' },
  '5200L_16': { name: 'Skye', startDate: '18/12/2026', endDate: '20/12/2026', driverName: 'Moira' },
};
const ids = overrides => selectTourDirectoryEntries(tours, { ...options, ...overrides }).map(([id]) => id);

describe('tour directory results', () => {
  it('puts live and upcoming first, then most recent past departures across both date formats', () => {
    expect(ids({})).toEqual(['LIVE', '5200L_16', 'PAST_B', 'PAST_A']);
    expect(ids({ dateScope: 'past' })).toEqual(['PAST_B', 'PAST_A']);
  });
  it('allows an exact deep link across date scopes while retaining assignment filters', () => {
    expect(ids({ search: '5200L 16', dateScope: 'past', exactId: '5200L_16' })).toEqual(['5200L_16']);
    expect(ids({ search: '5200L 16', dateScope: 'past', exactId: '5200L_16', status: 'unassigned' })).toEqual([]);
  });
});
