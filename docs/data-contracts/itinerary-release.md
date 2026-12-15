# Passenger itinerary release

All calendar boundaries use Europe/London. For a Thursday departure, preparation
opens the preceding Thursday, staff review exceptions on Saturday and the
passenger window opens on Monday at 00:00 UK time. Passenger access is evaluated
on demand even if the hourly notification sweep is late.

| When | What happens |
| --- | --- |
| Seven days before | The independent LLT sync Batch worker can request new text from the verified report. The daily import can always preserve operator edits and reuse matching text. |
| Five days before | Admin → Itinerary Readiness prioritises unresolved departures. Compare the preview with the correct tour and source. Correct copied notes at source before the next 07:00 report. |
| Three days before | A ready letter appears after midnight. A passenger still waiting sees a finalisation message. Booking, party, seats and pickups are independent. |
| 08:00 UK onwards | Eligible devices can receive the queued notice, subject to delivery preferences and a final release check. |
| On tour | Corrections and holds continue to update the trip. A first sweep never announces an already departed tour retrospectively. |

## Authority and review

The server reads the exact departure and never accepts a release date or role
from the client. A valid active tour and substantive passenger days are required.
The importer accepts UK 07:00, 12:00 and 16:00 reports. When any of
itinerarySource, sourceLifecycle or rosterSync carries reportHour, all three
must agree on the integer hour and date. A mixed snapshot is transient. The
hour is excluded from staff review and notification content identity.
Older records with no hours retain their existing morning-only policy.
The active source, roster and ready letter must have matching report dates and
managed source/content hashes. A managed report must come from preparation week,
at least as recent as the previous UK day during preparation, or D-4 once the
window opens. This allows for the morning import after midnight. A recent
driver-authored revision is also eligible. Old, unverified or operator-preserved
letters require review. A hash can establish whether text changed. Staff still
need to check whether the source actually describes the right departure.

The 30-day admin queue includes trips underway using the canonical start index.
Unindexed departures need the existing date repair process. The MFA-protected
manageItineraryRelease endpoint returns only the safe passenger preview and
review fields. Each change compares the exact reviewed revision in a transaction.

- Approve only after checking the preview. A different date, source or letter
  invalidates that approval. Approval cannot release before D-3, override an
  active source conflict or publish an unfinished replacement.
- Withhold hides a departure until staff act, even across imports. Reset returns
  it to automatic checks. Neither changes the driver notes or deletes a letter.
- Mystery departures remain a surprise unless staff approve a passenger-safe plan.
- Fix source conflicts in the booking system. The importer matches held rendering
  keys, and a changed source is eligible for a new check. The next verified
  import and Batch result can release a late correction without a manual push.

## Delivery and verification

Passenger login and getPassengerTripSnapshot share the same policy. Withheld
content is absent. A changed departure invalidates a saved version. Direct reads
of raw itineraries are restricted to operational access. See [passenger trip](passenger-trip.md)
for cache migration and the device checks. Offline devices cannot withdraw an
already downloaded plan until they reconnect. Existing installations may retain
old local copies until updated. Already accepted pushes cannot be recalled.

The private itinerary_release_notifications/v1/{tourId} node records the current
publication digest, sequence, stable source ID and pending handoff. Repeated
events repair an incomplete handoff. A withdrawal removes itinerary notices and
invalidates queued work, including retries. Other notice types are untouched.

Deploy only as a coordinated release. Include LLT sync daily and Batch jobs,
the login and snapshot functions, mutateTour, manageItineraryRelease, deleteTourData,
passenger trip tour signals, sendItineraryNotification, reconcileItinerary*
triggers, releasePassengerItineraries, notification delivery, recovery and receipt
workers. Verify the source projection and queue workers before enabling the
scheduler or publishing clients. Check the admin preview and hold status for
current departures first, since the initial sweep can notify eligible passengers.
Coordinate RTDB rules with the notification retention protocol and fresh evidence
as documented in passenger-trip.md. Never restore direct passenger reads as a
rollback. Publish the matching web admin and mobile build and check a controlled
departure before and after release, offline restart, a hold and a correction.
