import { beforeEach, describe, expect, it, vi } from 'vitest';

const getMock = vi.fn();
const updateMock = vi.fn();
const runTransactionMock = vi.fn();
const refMock = vi.fn((_db, path = '') => ({ path }));
const postAdminActionMock = vi.fn();

vi.mock('firebase/database', () => ({
  ref: refMock,
  push: vi.fn(),
  update: updateMock,
  remove: vi.fn(),
  get: getMock,
  onValue: vi.fn(),
  runTransaction: runTransactionMock,
}));

vi.mock('../firebase', () => ({
  db: { __mock: true },
}));
vi.mock('./adminActionService', () => ({
  postAdminAction: postAdminActionMock,
}));

const dateIndexes = (values = {}) => {
  const parse = value => { const [d, m, y] = (value || '').split('/').map(Number); return y ? Date.UTC(y, m - 1, d) : undefined; };
  return Object.fromEntries([['startDateEpochMs', parse(values.startDate)], ['endDateEpochMs', parse(values.endDate)]].filter(([, value]) => value !== undefined));
};

const buildSnapshot = (value) => ({
  exists: () => value !== null && value !== undefined,
  val: () => value,
});

describe('tourService CSV preview integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds existing tour indices and returns update/create actions', async () => {
    getMock.mockImplementation(async ({ path }) => ({
      exists: () => true,
      val: () => path === 'tours' ? ({
        tour_alpha: { tourCode: 'AB12 1', name: 'Alpha' },
        tour_beta: { tourCode: 'CD34 2', name: 'Beta' },
      }) : ({ 'D-ALICE': { name: 'Alice' } }),
    }));

    const { previewTourCSVImport } = await import('./tourService.js');

    const csv = [
      'Tour Code,Name,Days',
      'AB12 1,Alpha Updated,1',
      'EF56 3,Brand New,2',
    ].join('\n');

    const result = await previewTourCSVImport(csv, { mode: 'upsert' });

    expect(refMock).toHaveBeenCalledWith({ __mock: true }, 'tours');
    expect(refMock).toHaveBeenCalledWith({ __mock: true }, 'drivers');
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(result.summary.total).toBe(2);

    expect(result.rows[0].existsInDb).toBe(true);
    expect(result.rows[0].action).toBe('update');
    expect(result.rows[0].existingTourId).toBe('tour_alpha');

    expect(result.rows[1].existsInDb).toBe(false);
    expect(result.rows[1].action).toBe('create');
    expect(result.rows[1].existingTourId).toBeNull();
    expect(result.rows[1].tour).not.toHaveProperty('driverName');
    expect(result.rows[1].tour).not.toHaveProperty('driverPhone');
  });
});

describe('generateTourId normalization', () => {
  it('normalizes casing/spacing and removes firebase-invalid key characters', async () => {
    const { generateTourId } = await import('./tourService.js');

    expect(generateTourId(' 5112d 8 ')).toBe('5112D_8');
    expect(generateTourId('ops.#$[]/ tour')).toBe('OPS_TOUR');
  });

  it('falls back to generated id when normalization removes all content', async () => {
    const { generateTourId } = await import('./tourService.js');

    expect(generateTourId(' ///  ###  ')).toMatch(/^TOUR_[A-Z0-9]+_[A-Z0-9]{4}$/);
  });
});

describe('tour identity invariants', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateMock.mockResolvedValue(undefined);
    postAdminActionMock.mockImplementation(async (_name, { values }) => ({ success: true, tour: { ...values, ...dateIndexes(values) } }));
    runTransactionMock.mockImplementation(async (_target, updater) => ({
      committed: updater(null) !== undefined,
    }));
  });

  it('refuses to create a tour when the generated Firebase key already exists', async () => {
    postAdminActionMock.mockRejectedValueOnce(Object.assign(new Error('This tour code already exists.'), { code: 'TOUR_EXISTS' }));
    const { createTour } = await import('./tourService.js');
    await expect(createTour({ name: 'New Highlands', tourCode: '5112D 8' })).rejects.toMatchObject({ code: 'TOUR_EXISTS' });
    expect(postAdminActionMock).toHaveBeenCalledWith('mutateTour', expect.objectContaining({ tourId: '5112D_8', mode: 'create' }), expect.any(Object));
    expect(runTransactionMock).not.toHaveBeenCalled();
  });

  it('creates new tours at the generated key and stores a trimmed display code', async () => {
    const { createTour } = await import('./tourService.js');
    const result = await createTour({
      name: 'Highlands',
      tourCode: ' 5112D 8 ',
      driverName: 'Forged Driver',
      driverPhone: '+44 7000 000000',
      driverId: 'D-FORGED',
      driverAssignmentRevision: 99,
      driverLocationProjectionRevision: 99,
      driverLocationProjectionEpoch: 'forged',
      'driverLocationProjectionRevision/forged': 99,
      itineraryRelease: { decision: 'approved' },
      'itineraryRelease/decision': 'approved',
    });

    expect(result.id).toBe('5112D_8');
    expect(result.tour.tourCode).toBe('5112D 8');
    expect(postAdminActionMock).toHaveBeenCalledWith('mutateTour', expect.objectContaining({
      tourId: '5112D_8', mode: 'create', values: expect.objectContaining({ name: 'Highlands', tourCode: '5112D 8' }),
    }), expect.any(Object));
    const sentValues = postAdminActionMock.mock.calls[0][1].values;
    expect(runTransactionMock).not.toHaveBeenCalled();
    for (const reservedField of ['driverName', 'driverPhone', 'driverId', 'driverAssignmentRevision', 'driverLocationProjectionRevision', 'driverLocationProjectionEpoch',
      'sourceLifecycle', 'sourceLifecycle/managedDisable', 'rosterSync', 'itinerarySource', 'itineraryRelease',
      'itineraryRelease/decision', 'manualPassengerCount']) {
      expect(result.tour).not.toHaveProperty(reservedField);
      expect(sentValues).not.toHaveProperty(reservedField);
    }

  });

  it('rejects tourCode changes on existing tours', async () => {
    getMock.mockResolvedValue(buildSnapshot({ tourCode: '5112D 8' }));

    const { updateTour } = await import('./tourService.js');

    await expect(updateTour('5112D_8', {
      name: 'Changed Tour',
      tourCode: '6000A 1',
    })).rejects.toThrow(/Tour code cannot be changed/);

    expect(updateMock).not.toHaveBeenCalled();
  });

  it('allows updates that keep the existing tourCode identity', async () => {
    getMock.mockResolvedValue(buildSnapshot({ tourCode: '5112D 8' }));

    const { updateTour } = await import('./tourService.js');
    await updateTour('5112D_8', {
      name: 'Highlands Updated',
      tourCode: ' 5112d   8 ',
    });

    expect(postAdminActionMock).toHaveBeenCalledWith('mutateTour', {
      tourId: '5112D_8', mode: 'update', expectedRevision: null,
      values: { name: 'Highlands Updated', tourCode: '5112D 8' },
    }, expect.any(Object));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('sends the editor revision even if the latest read has a newer revision and surfaces server conflicts', async () => {
    getMock.mockResolvedValue(buildSnapshot({ tourCode: 'REV 1', adminMutationRevision: 'latest' }));
    postAdminActionMock.mockRejectedValueOnce(Object.assign(new Error('Refresh before trying again'), { code: 'TOUR_CHANGED' }));
    const { updateTour } = await import('./tourService.js');
    await expect(updateTour('REV_1', { name: 'Stale edit' }, { expectedRevision: 'editor-revision' })).rejects.toMatchObject({ code: 'TOUR_CHANGED' });
    expect(postAdminActionMock).toHaveBeenCalledWith('mutateTour', { tourId: 'REV_1', mode: 'update', values: { name: 'Stale edit' }, expectedRevision: 'editor-revision' }, expect.any(Object));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('uses the current revision when no editor snapshot is supplied', async () => {
    getMock.mockResolvedValue(buildSnapshot({ tourCode: 'REV 2', adminMutationRevision: 'current' }));
    const { updateTour } = await import('./tourService.js');
    await updateTour('REV_2', { name: 'Edit' });
    expect(postAdminActionMock.mock.calls[0][1].expectedRevision).toBe('current');
  });

  it('generates the next available copy code when duplicating a tour', async () => {
    const pathValues = {
      'tours/TOUR_A': {
        name: 'Original Tour',
        tourCode: 'TA 1',
        driverName: 'Assigned Driver',
        driverPhone: '+441234',
        currentParticipants: 12,
      },
      'tours/TA_1_COPY': { name: 'Existing Copy' },
      'tours/TA_1_COPY_2': null,
    };
    getMock.mockImplementation(async ({ path }) => buildSnapshot(pathValues[path]));

    const { duplicateTour } = await import('./tourService.js');
    const result = await duplicateTour('TOUR_A');

    expect(result.id).toBe('TA_1_COPY_2');
    expect(result.tour).toMatchObject({
      name: 'Original Tour (Copy)',
      tourCode: 'TA 1_COPY_2',
      currentParticipants: 0,
    });
    expect(result.tour).not.toHaveProperty('driverName');
    expect(result.tour).not.toHaveProperty('driverPhone');
    expect(result.tour).not.toHaveProperty('driverId');
    expect(result.tour).not.toHaveProperty('driverAssignmentRevision');
    expect(postAdminActionMock).toHaveBeenCalledWith('mutateTour', expect.objectContaining({ tourId: 'TA_1_COPY_2', mode: 'create' }), expect.any(Object));
    expect(runTransactionMock).not.toHaveBeenCalled();
  });

  it('writes canonical UTC date indexes used by bounded admin queries', async () => {
    const { buildTourDateIndexFields, createTour } = await import('./tourService.js');
    expect(buildTourDateIndexFields({ startDate: '22/08/2026', endDate: '24/08/2026' })).toEqual({
      startDateEpochMs: Date.UTC(2026, 7, 22),
      endDateEpochMs: Date.UTC(2026, 7, 24),
    });
    const result = await createTour({
      name: 'Indexed Highlands',
      tourCode: 'INDEX 1',
      startDate: '22/08/2026',
      endDate: '24/08/2026',
    });
    expect(result.tour).toMatchObject({
      startDateEpochMs: Date.UTC(2026, 7, 22),
      endDateEpochMs: Date.UTC(2026, 7, 24),
    });
  });

  it('rejects create and edit operations whose end date precedes the start date', async () => {
    getMock.mockResolvedValue(buildSnapshot({
      tourCode: 'BAD 1',
      startDate: '20/08/2026',
      endDate: '21/08/2026',
    }));
    const { createTour, updateTour } = await import('./tourService.js');

    await expect(createTour({
      name: 'Impossible Tour',
      tourCode: 'BAD 1',
      startDate: '20/08/2026',
      endDate: '19/08/2026',
    })).rejects.toThrow(/end date cannot be before/i);
    await expect(updateTour('BAD_1', {
      startDate: '2026-08-20',
      endDate: '2026-08-19',
    })).rejects.toThrow(/end date cannot be before/i);

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('rejects canonical assignment fields in generic normal-client tour updates', async () => {
    getMock.mockResolvedValue(buildSnapshot({ tourCode: '5112D 8' }));
    const { updateTour } = await import('./tourService.js');

    for (const reservedField of ['driverName', 'driverPhone', 'driverId', 'driverAssignmentRevision',
      'driverLocationProjectionRevision', 'driverLocationProjectionEpoch', 'driverLocationProjectionRevision/forged',
      'driverLocationProjectionEpoch/forged', 'itineraryRelease', 'itineraryRelease/decision', 'manualPassengerCount']) {
      await expect(updateTour('5112D_8', { [reservedField]: 'forged' }))
        .rejects.toThrow(/server-owned/i);
    }
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('validates partial date patches against the stored counterpart and rejects missing tours', async () => {
    getMock.mockResolvedValueOnce(buildSnapshot({
      tourCode: 'DATE 1',
      startDate: '10/08/2026',
      endDate: '12/08/2026',
    }));
    const { updateTour } = await import('./tourService.js');

    await expect(updateTour('DATE_1', { endDate: '09/08/2026' }))
      .rejects.toThrow(/end date cannot be before/i);
    expect(updateMock).not.toHaveBeenCalled();

    getMock.mockResolvedValueOnce(buildSnapshot(null));
    await expect(updateTour('MISSING_1', { name: 'Ghost tour' }))
      .rejects.toThrow(/no longer exists/i);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('explicit inactive updates release source disable ownership even if the value is unchanged', async () => {
    getMock.mockResolvedValue(buildSnapshot({tourCode:'LIFE 1',isActive:false,
      sourceLifecycle:{schemaVersion:1,status:'cancelled',managedDisable:true}}));
    const {updateTour}=await import('./tourService.js');
    await updateTour('LIFE_1',{isActive:false});
    expect(postAdminActionMock).toHaveBeenCalledWith('mutateTour', { tourId: 'LIFE_1', mode: 'update', values: { isActive: false }, expectedRevision: null }, expect.any(Object));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('does not let an edit lower capacity below the trusted booked count', async () => {
    getMock.mockResolvedValue(buildSnapshot({
      tourCode: 'FULL 1',
      maxParticipants: 53,
      currentParticipants: 12,
    }));
    const { updateTour } = await import('./tourService.js');

    await expect(updateTour('FULL_1', { maxParticipants: 10 }))
      .rejects.toThrow(/cannot be lower than the booked participant count/i);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('protects imported booked capacity even when runtime participants is zero', async () => {
    getMock.mockResolvedValue(buildSnapshot({ tourCode: 'IMPORTED 1', sold: 32,
      bookedPassengerCount: 30, maxParticipants: 53, currentParticipants: 0 }));
    const { updateTour } = await import('./tourService.js');
    await expect(updateTour('IMPORTED_1', { maxParticipants: 31 })).rejects.toThrow(/cannot be lower/i);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('exports reported passenger totals without changing the read-only legacy count', async () => {
    const { exportToursToCSV } = await import('./tourService.js');
    const csv = exportToursToCSV({ IMPORTED: { sold: 32, manifestPassengerCount: 30,
      currentParticipants: 0, maxParticipants: 53, isActive: true } });
    expect(csv).toContain('Booked Places (Report),Passenger List Rows (Report),Displayed Passenger Count,Passenger Count Source');
    expect(csv).toContain('"32","30","32","tour.sold"');
    expect(csv).toContain('"53","0"');
  });

  it('duplicates only reusable tour definition fields and drops live operational state', async () => {
    const pathValues = {
      'tours/TOUR_A': {
        name: 'Original Tour',
        tourCode: 'TA 1',
        startDate: '01/09/2026',
        itinerary: { title: 'Plan', days: [{ day: 1 }], updatedAt: 123456, updatedBy: 'D-TEST', revision: 7 },
        itineraryRelease: { mode: 'approved' },
        itineraryMetadata: { driverSourceHash: 'original' },
        participants: { user_1: true },
        safetyAlerts: { alert_1: { status: 'pending' } },
        liveTracking: { user_1: { isSharing: true } },
        driverLocation: { latitude: 1, longitude: 2 },
        driverLocationProjectionRevision: 17,
        driverLocationProjectionEpoch: 'forged',
        bookedPassengerCount: 8,
      },
      'tours/TA_1_COPY': null,
    };
    getMock.mockImplementation(async ({ path }) => buildSnapshot(pathValues[path]));

    const { duplicateTour } = await import('./tourService.js');
    const result = await duplicateTour('TOUR_A');

    expect(result.tour.itinerary).toEqual({ title: 'Plan', days: [{ day: 1 }] });
    expect(result.tour).not.toHaveProperty('itineraryRelease');
    expect(result.tour).not.toHaveProperty('itineraryMetadata');
    expect(result.tour.endDate).toBe('01/09/2026');
    expect(result.tour).not.toHaveProperty('participants');
    expect(result.tour).not.toHaveProperty('safetyAlerts');
    expect(result.tour).not.toHaveProperty('liveTracking');
    expect(result.tour).not.toHaveProperty('driverLocation');
    expect(result.tour).not.toHaveProperty('driverLocationProjectionRevision');
    expect(result.tour).not.toHaveProperty('driverLocationProjectionEpoch');
    expect(result.tour).not.toHaveProperty('bookedPassengerCount');
  });

  it('routes tour deletion through the authenticated cleanup function', async () => {
    postAdminActionMock.mockResolvedValue({ success: true, alreadyDeleted: false, summary: { bookingsDeleted: 2 } });
    const { deleteTour } = await import('./tourService.js');

    await expect(deleteTour(' tour a ')).resolves.toEqual({
      id: 'TOUR_A',
      deleted: true,
      alreadyDeleted: false,
      summary: { bookingsDeleted: 2 },
    });
    expect(postAdminActionMock).toHaveBeenCalledWith('deleteTourData', { tourId: 'TOUR_A' }, expect.any(Object));
  });

  it('treats a retry after a completed server deletion as successful', async () => {
    postAdminActionMock.mockResolvedValue({
      success: true,
      alreadyDeleted: true,
      summary: { alreadyDeleted: true, storageObjectsDeleted: 0 },
    });
    const { deleteTour } = await import('./tourService.js');

    await expect(deleteTour('TOUR_A')).resolves.toMatchObject({
      id: 'TOUR_A',
      deleted: true,
      alreadyDeleted: true,
    });
  });
});


describe('server-owned assignment API surface', () => {
  it('does not export a normal-client canonical update builder', async () => {
    const tourService = await import('./tourService.js');
    expect(tourService).not.toHaveProperty('buildDriverAssignmentUpdates');
  });
});

describe('server-owned driver assignment mutations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    postAdminActionMock.mockResolvedValue({ success: true });
  });

  const setupPathSnapshots = (pathMap) => {
    getMock.mockImplementation(async ({ path }) => buildSnapshot(pathMap[path]));
  };

  it('assign sends expected revisions and never writes canonical paths directly', async () => {
    setupPathSnapshots({
      'tours/TOUR_A': { tourCode: '5100D 1', driverAssignmentRevision: 7 },
      'tour_manifests/TOUR_A': { assigned_drivers: {} },
      'drivers/D-ALICE': { assignmentRevision: 3 },
    });

    const { assignDriver } = await import('./tourService.js');
    await assignDriver('TOUR_A', 'D-ALICE', { name: 'Alice', phone: '+44' });

    expect(postAdminActionMock).toHaveBeenCalledWith('assignDriverToTour', expect.objectContaining({
      operation: 'assign',
      driverId: 'D-ALICE',
      tourId: 'TOUR_A',
      expectedDriverRevision: 3,
      expectedTourRevision: 7,
      idempotencyKey: expect.stringContaining('admin-assignment:assign:TOUR_A:D-ALICE:'),
    }), expect.any(Object));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('unassign resolves the current driver and sends a revision-checked action', async () => {
    setupPathSnapshots({
      'tours/TOUR_A': { tourCode: '5100D 1', driverId: 'D-ALICE', driverAssignmentRevision: 4 },
      'tour_manifests/TOUR_A': { assigned_drivers: { 'D-ALICE': true } },
      'drivers/D-ALICE': { assignmentRevision: 9 },
    });

    const { unassignDriver } = await import('./tourService.js');
    await unassignDriver('TOUR_A');

    expect(postAdminActionMock).toHaveBeenCalledWith('assignDriverToTour', expect.objectContaining({
      operation: 'unassign',
      driverId: 'D-ALICE',
      tourId: 'TOUR_A',
      expectedDriverRevision: 9,
      expectedTourRevision: 4,
      idempotencyKey: expect.stringContaining('admin-assignment:unassign:TOUR_A:D-ALICE:'),
    }), expect.any(Object));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('keeps contact edits inside the same server-owned assignment action', async () => {
    setupPathSnapshots({
      'tours/TOUR_A': { tourCode: '5100D 1' },
      'tour_manifests/TOUR_A': { assigned_drivers: {} },
      'drivers/D-ALICE': { assignments: {} },
    });

    const { applyDriverAssignmentMutation } = await import('./tourService.js');
    await applyDriverAssignmentMutation({
      tourId: 'TOUR_A',
      driverId: 'D-ALICE',
      driverInfo: { name: 'Alice Updated', phone: '+44 7000' },
      isAssigned: true,
      driverProfileUpdates: { name: 'Alice Updated', phone: '+44 7000' },
    });

    expect(postAdminActionMock).toHaveBeenCalledWith('assignDriverToTour', expect.objectContaining({
      operation: 'assign',
      driverProfileUpdates: { name: 'Alice Updated', phone: '+44 7000' },
    }), expect.any(Object));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('reuses the exact assignment attempt after an in-progress continuation', async () => {
    setupPathSnapshots({
      'tours/TOUR_RETRY': { tourCode: '5100D 2', driverAssignmentRevision: 6 },
      'tour_manifests/TOUR_RETRY': { assigned_drivers: {} },
      'drivers/D-RETRY': { assignmentRevision: 4 },
    });
    postAdminActionMock
      .mockRejectedValueOnce(Object.assign(new Error('still running'), { code: 'ASSIGNMENT_IN_PROGRESS' }))
      .mockResolvedValueOnce({ success: true });

    const { assignDriver } = await import('./tourService.js');
    await expect(assignDriver('TOUR_RETRY', 'D-RETRY')).rejects.toMatchObject({
      code: 'ASSIGNMENT_IN_PROGRESS',
    });
    await assignDriver('TOUR_RETRY', 'D-RETRY');

    const firstPayload = postAdminActionMock.mock.calls[0][1];
    const retryPayload = postAdminActionMock.mock.calls[1][1];
    expect(retryPayload.idempotencyKey).toBe(firstPayload.idempotencyKey);
    expect(retryPayload.expectedDriverRevision).toBe(firstPayload.expectedDriverRevision);
    expect(retryPayload.expectedTourRevision).toBe(firstPayload.expectedTourRevision);
  });
});


describe('createTourFromTemplate date anchoring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    postAdminActionMock.mockImplementation(async (_name, { values }) => ({ success: true, tour: values }));
    runTransactionMock.mockImplementation(async (_target, updater) => ({
      committed: updater(null) !== undefined,
    }));
  });

  it('derives endDate from override startDate instead of current date', async () => {
    const { createTourFromTemplate } = await import('./tourService.js');
    const result = await createTourFromTemplate('highlands', {
      startDate: '10/02/2026',
      tourCode: 'HL_TEST_1',
    }, 'ops@llt');

    expect(result.tour.startDate).toBe('10/02/2026');
    expect(result.tour.endDate).toBe('11/02/2026');
    expect(postAdminActionMock).toHaveBeenCalledWith('mutateTour', expect.objectContaining({ mode: 'create', tourId: 'HL_TEST_1' }), expect.any(Object));
    expect(runTransactionMock).not.toHaveBeenCalled();
  });
});
