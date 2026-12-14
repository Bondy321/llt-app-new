import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { AppState } from 'react-native';
import logger from '../services/loggerService';
const { createPassengerTripController } = require('../services/passenger-trip/tripController');
const { createTripApi } = require('../services/passenger-trip/tripApi');
const { getTripCache } = require('../services/passenger-trip/tripCache');
const { normalizeScope, scopeKey, seedEnvelope } = require('../services/passenger-trip/tripBoundary');
const { registerTripController } = require('../services/passenger-trip/tripLifecycle');
const { itineraryWindow } = require('../services/passenger-trip/itineraryRelease');

export const passengerTripEnabled = () => process.env.EXPO_PUBLIC_PASSENGER_TRIP_ENABLED === 'true';

export default function usePassengerTrip({ scope: offlineScope, bookingData, tourData, isConnected, enabled, onInvalidSession }) {
  const scope = offlineScope ? { authUid: offlineScope.authUid, principalId: offlineScope.principalId,
    bookingRef: offlineScope.cacheOwnerId, tourId: offlineScope.tourId, sessionId: offlineScope.sessionId } : null;
  const ownerKey = enabled && normalizeScope(scope) ? scopeKey(scope) : null;
  const controllerRef = useRef(null);
  const latest = useRef(null);
  latest.current = { scope, bookingData, tourData, isConnected, onInvalidSession };
  const [snapshot, setSnapshot] = useState(null);
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    setSnapshot(null);
    if (!ownerKey) return undefined;
    const initial = latest.current;
    const api = createTripApi();
    const controller = createPassengerTripController({
      scope: initial.scope, seed: seedEnvelope(initial.scope, initial.bookingData, initial.tourData),
      cache: getTripCache(), request: api.request, subscribeSignals: api.subscribeSignals,
      onInvalidSession: (event) => latest.current.onInvalidSession?.(event),
      diagnostics: (event, details) => logger.debug('PassengerTrip', event, details),
    });
    controllerRef.current = controller;
    let lastTick = Date.now();
    setNowMs(lastTick);
    setSnapshot(controller.getState());
    const unsubscribe = controller.subscribe(setSnapshot);
    const unregister = registerTripController(controller);
    controller.setAvailability(initial.isConnected, AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
    const appState = AppState.addEventListener('change', (state) => {
      lastTick = Date.now();
      setNowMs(lastTick);
      controller.setAvailability(latest.current.isConnected, state === 'active');
    });
    // Align the existing clock to UK midnight. No signal is emitted when the
    // calendar alone changes. Foreground/reconnect already recheck all parts.
    let timer;
    const tick = () => {
      const now = Date.now();
      const start = controller.getState().parts.tour?.data?.startDate;
      if (itineraryWindow(start, lastTick)?.open === false && itineraryWindow(start, now)?.open) {
        controller.refresh('release', ['tour', 'itinerary']);
      }
      lastTick = now;
      setNowMs(now);
      timer = setTimeout(tick, 60000 - now % 60000);
    };
    timer = setTimeout(tick, 60000 - lastTick % 60000);
    return () => {
      unsubscribe(); unregister(); appState.remove(); clearTimeout(timer);
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [ownerKey]);
  useEffect(() => {
    controllerRef.current?.setAvailability(isConnected, AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  }, [isConnected]);
  const refresh = useCallback((reason, parts) => controllerRef.current?.refresh(reason, parts) || Promise.resolve(), []);
  return useMemo(() => {
    if (!ownerKey) return null;
    const valid = snapshot && scopeKey(snapshot.scope) === ownerKey ? snapshot : null;
    return { parts: valid?.parts || {}, refresh, nowMs };
  }, [ownerKey, snapshot, refresh, nowMs]);
}
