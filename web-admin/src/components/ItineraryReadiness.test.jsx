import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter, useLocation } from 'react-router-dom';
import ItineraryReadiness from './ItineraryReadiness';
import { postAdminAction } from '../services/adminActionService';
import { releaseInfo } from '../features/tours/presentation/itineraryReleaseModel';

vi.mock('../services/adminActionService', () => ({ postAdminAction: vi.fn() }));

const base = {
  tourId: 'A_1', tourCode: 'A 1', name: 'Inverness', startDate: '2026-12-19', releaseDate: '2026-12-16',
  daysUntilStart: 5, state: 'unverified', decision: 'auto', revision: 'first', canApprove: true,
  itinerary: { days: [{ content: 'Visit the castle', activities: [{ description: 'Old text' }] },
    { activities: [{ time: '11:30', description: 'City walk' }] }] },
};
const rows = [
  { ...base, tourId: 'B_1', tourCode: 'B 1', name: 'Ayr', daysUntilStart: 1, state: 'released' },
  { ...base, tourId: 'C_1', tourCode: 'C 1', name: 'Mystery trip', state: 'mystery', canApprove: false, itinerary: null },
  base,
];
const list = tours => ({ success: true, today: '2026-12-14', tours });
const click = name => fireEvent.click(screen.getByRole('button', { name }));
function Probe() {
  const location = useLocation();
  return <div data-testid="url">{location.search}</div>;
}
function mount(search = '') {
  render(<MantineProvider><MemoryRouter initialEntries={[`/itineraries${search}`]}>
    <ItineraryReadiness /><Probe />
  </MemoryRouter></MantineProvider>);
}

beforeEach(() => { postAdminAction.mockReset().mockResolvedValue(list(rows)); });
afterEach(() => { vi.useRealTimers(); });

describe('Passenger itinerary review', () => {
  it('flags the UK five- and three-day boundaries using server days and excludes intentional surprises', () => {
    for (const state of ['missing', 'conflict', 'pending', 'held', 'unverified']) {
      expect(releaseInfo({ ...base, state, daysUntilStart: 6 }).attention).toBe(false);
      expect(releaseInfo({ ...base, state, daysUntilStart: 5 }).attention).toBe(true);
      expect(releaseInfo({ ...base, state, daysUntilStart: 4 }).overdue).toBe(false);
      expect(releaseInfo({ ...base, state, daysUntilStart: 3 }).overdue).toBe(true);
    }
    for (const state of ['mystery', 'released', 'scheduled']) {
      expect(releaseInfo({ ...base, state, daysUntilStart: 1 }).attention).toBe(false);
    }
  });

  it('orders alerts first, preserves search and filter links and supports clearing them', async () => {
    mount('?other=keep');
    expect((await screen.findAllByRole('listitem'))[0]).toHaveTextContent('Inverness');
    expect(postAdminAction).toHaveBeenCalledWith('manageItineraryRelease', { action: 'list' }, { timeoutMs: 65_000 });
    click(/Needs attention 1/);
    expect(screen.queryByText('Ayr')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'B_1' } });
    expect(screen.getByTestId('url')).toHaveTextContent('?other=keep&status=attention&q=B_1');
    click('Clear filters');
    expect(screen.getByTestId('url')).toHaveTextContent('?other=keep');
    expect(screen.getByText('Ayr')).toBeInTheDocument();
  });

  it('previews passenger text and sends only the exact revision after explicit confirmation', async () => {
    let complete;
    postAdminAction.mockResolvedValueOnce(list(rows)).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    mount('?q=A_1');
    await screen.findByText('Inverness');
    click(/Review Inverness/);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Visit the castle')).toBeInTheDocument();
    expect(dialog.getByText('11:30 City walk')).toBeInTheDocument();
    expect(dialog.queryByText('Old text')).not.toBeInTheDocument();
    click('Approve this version');
    expect(dialog.getByText(/from Wed,? 16 Dec/)).toBeInTheDocument();
    expect(postAdminAction).toHaveBeenCalledTimes(1);
    click('Confirm approval');
    expect(postAdminAction).toHaveBeenLastCalledWith('manageItineraryRelease', {
      action: 'review', tourId: 'A_1', revision: 'first', mode: 'approved',
    });
    expect(dialog.getByRole('button', { name: 'Confirm approval' })).toBeDisabled();
    await act(async () => complete({ success: true, tour: { ...base, decision: 'approved', state: 'scheduled', revision: 'next' } }));
    expect(await screen.findByText(/Approved by staff.*Ready for/)).toBeInTheDocument();
  });

  it('withholds and resets with fresh revisions and never offers approval on a blank mystery trip', async () => {
    const mystery = rows[1];
    postAdminAction.mockResolvedValueOnce(list([mystery]))
      .mockResolvedValueOnce({ success: true, tour: { ...mystery, decision: 'withheld', state: 'held', revision: 'second' } })
      .mockResolvedValueOnce({ success: true, tour: { ...mystery, revision: 'third' } });
    mount();
    await screen.findByRole('button', { name: /Review Mystery/ });
    click(/Review Mystery/);
    expect(await screen.findByText('No passenger itinerary to preview.')).toBeInTheDocument();
    expect(screen.queryByText('Approve this version')).not.toBeInTheDocument();
    click('Withhold');
    click('Cancel');
    expect(postAdminAction).toHaveBeenCalledTimes(1);
    click('Withhold');
    click('Confirm hold');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    click(/Review Mystery/);
    await screen.findByRole('dialog');
    click('Reset to automatic');
    click('Confirm reset');
    expect(postAdminAction).toHaveBeenLastCalledWith('manageItineraryRelease', {
      action: 'review', tourId: 'C_1', revision: 'second', mode: 'auto',
    });
    await screen.findByText(/Automatic.*surprise/);
  });

  it.each(['ITINERARY_CHANGED', 'ITINERARY_NOT_READY', 'REQUEST_TIMEOUT'])('reloads on %s without replaying a review', async code => {
    postAdminAction.mockResolvedValueOnce(list(rows))
      .mockRejectedValueOnce(Object.assign(new Error('private details'), { code }))
      .mockResolvedValueOnce(list([{ ...base, state: 'missing', revision: 'new' }]));
    mount();
    await screen.findByText('Inverness');
    click(/Review Inverness/);
    await screen.findByRole('dialog');
    click('Approve this version');
    click('Confirm approval');
    expect(await screen.findByText('Missing details')).toBeInTheDocument();
    expect(screen.queryByText(/private details/)).not.toBeInTheDocument();
    expect(postAdminAction).toHaveBeenCalledTimes(3);
    expect(postAdminAction).toHaveBeenLastCalledWith('manageItineraryRelease', { action: 'list' }, { timeoutMs: 65_000 });
  });

  it('rejects malformed responses without reporting an empty or healthy queue, and can retry', async () => {
    postAdminAction.mockResolvedValueOnce(list([{ ...base, revision: null }]));
    mount();
    expect(await screen.findByText('Itineraries unavailable')).toBeInTheDocument();
    click('Refresh');
    await screen.findByText('Inverness');
  });

  it('lets staff see conflicting text but does not let them approve it', async () => {
    postAdminAction.mockResolvedValueOnce(list([{ ...base, state: 'conflict', canApprove: false }]));
    mount();
    await screen.findByText('Inverness');
    click(/Review Inverness/);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/notes may describe a different tour/)).toBeInTheDocument();
    expect(dialog.getByText('Visit the castle')).toBeInTheDocument();
    expect(dialog.queryByText('Approve this version')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Withhold' })).toBeEnabled();
  });

  it('does not trust a confirmation for a different tour', async () => {
    postAdminAction.mockResolvedValueOnce(list(rows)).mockResolvedValueOnce({
      success: true, tour: { ...rows[0], state: 'held', decision: 'withheld' },
    });
    mount();
    await screen.findByText('Inverness');
    click(/Review Inverness/);
    await screen.findByRole('dialog');
    click('Withhold');
    click('Confirm hold');
    expect(await screen.findByText(/could not be confirmed/)).toBeInTheDocument();
    expect(postAdminAction).toHaveBeenLastCalledWith('manageItineraryRelease', { action: 'list' }, { timeoutMs: 65_000 });
  });
});
