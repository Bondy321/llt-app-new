import { useCallback, useEffect, useState } from 'react';
import { db } from '../../../firebase';
import { subscribeCoachTracking } from '../../../services/coachTrackingService';

const initial = { rows: {}, status: null, loaded: false, connected: false, clockOffset: 0,
  complete: false, capped: false, error: null };

export function useCoachTrackingFeed(enabled = true) {
  const [feed, setFeed] = useState(initial);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    let failed = false;
    let receivedStatus = false;
    let finishedRows = false;
    let timer;
    const patch = value => {
      if (active && !failed) setFeed(previous => ({ ...previous, ...value }));
    };
    const fail = error => {
      if (!active || failed) return;
      clearTimeout(timer);
      patch({ ...initial, error, loaded: true });
      failed = true;
    };
    const awaitProgress = () => {
      clearTimeout(timer);
      if (finishedRows && receivedStatus) return;
      timer = setTimeout(() => fail('The tracking feed did not finish loading. Check your connection and retry.'), 25_000);
    };
    awaitProgress();
    const unsubscribe = subscribeCoachTracking(db, {
      onRows: value => {
        if (!active || failed) return;
        finishedRows = value.complete || value.capped;
        patch({ ...value, loaded: true });
        // Each larger query has its own deadline. A partial snapshot alone
        // cannot prove that the remaining fleet or readiness state arrived.
        if (!finishedRows || receivedStatus) awaitProgress();
      },
      onStatus: status => {
        if (!active || failed) return;
        receivedStatus = true;
        patch({ status });
        if (finishedRows) clearTimeout(timer);
      },
      onConnection: connected => patch({ connected }),
      onClock: clockOffset => patch({ clockOffset }),
      onError: fail,
    });
    return () => { active = false; clearTimeout(timer); unsubscribe(); };
  }, [attempt, enabled]);
  const retry = useCallback(() => { setFeed(initial); setAttempt(value => value + 1); }, []);
  return { ...feed, retry };
}
