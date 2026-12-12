import { useEffect, useState } from 'react';
import { getDriverLocationRef } from '../../services/mapRealtimeService';

// A new tour or retry has no usable position until its own subscription responds.
export default function useWebCoachLocation(tourId, online) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!tourId || !online) {
      setSnapshot(null);
      return undefined;
    }
    let active = true;
    const publish = (record, failed) => {
      if (active) setSnapshot({ tourId, attempt, record, failed });
    };
    const ref = getDriverLocationRef(tourId);
    const timer = setTimeout(() => publish(null, true), 10000);
    const onValue = value => {
      clearTimeout(timer);
      publish(value.val(), false);
    };
    const onError = () => {
      clearTimeout(timer);
      publish(null, true);
      active = false;
    };
    ref.on('value', onValue, onError);
    return () => {
      active = false;
      clearTimeout(timer);
      ref.off('value', onValue);
    };
  }, [tourId, online, attempt]);
  const current = online && snapshot?.tourId === tourId && snapshot?.attempt === attempt ? snapshot : null;
  return {
    record: current?.record,
    status: !online ? 'offline' : !tourId ? 'unavailable' : !current ? 'loading' : current.failed ? 'error' : 'ready',
    retry: () => setAttempt(previous => previous + 1),
  };
}
