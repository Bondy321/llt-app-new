import { Alert, Linking } from 'react-native';
import logger, { maskIdentifier } from '../../services/loggerService';
import { toTelephoneUrl } from '../../utils/bookingLeadPhone';

export function callBookingLead(tourId, bookingId, phone, mountedRef) {
  const telephoneUrl = toTelephoneUrl(phone);
  if (!telephoneUrl) return;
  const context = { tourId, bookingRef: maskIdentifier(bookingId) };
  logger.info('PassengerManifest', 'Booking lead phone handoff started', context);
  Linking.openURL(telephoneUrl).catch(() => {
    logger.warn('PassengerManifest', 'Booking lead phone handoff failed', context);
    if (mountedRef.current) {
      Alert.alert('Phone unavailable', 'The phone app could not be opened. Please try again.');
    }
  });
}
