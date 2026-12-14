import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Anchor, Badge, Button, Divider, Group, Modal, Stack, Text, Title } from '@mantine/core';
import { IconCheck, IconExternalLink, IconEyeOff, IconRestore } from '@tabler/icons-react';
import { displayDay, releaseInfo } from './itineraryReleaseModel';
import PassengerItineraryPreview from './PassengerItineraryPreview';

const actionLabels = { approved: 'Approve this version', withheld: 'Withhold', auto: 'Reset to automatic' };

function confirmation(row, mode) {
  if (mode === 'withheld') return 'This will hide the itinerary from passengers until staff lift the hold. Drivers keep access.';
  if (mode === 'auto') return 'This removes the staff decision. Automatic checks may show or hide the itinerary immediately. The three-day rule still applies.';
  return row.daysUntilStart <= 3
    ? 'I’ve checked the tour, dates and details. Passengers may see this version immediately.'
    : `I’ve checked the tour, dates and details. This version can be shown from ${displayDay(row.releaseDate)}.`;
}

const sourceText = {
  ready: 'Source received', pending_generation: 'Update pending', missing_source: 'Source missing',
  operator_preserved: 'Operator version',
};

export default function ItineraryReviewModal({ row, onClose, saving, onSubmit }) {
  const [mode, setMode] = useState(null);
  const info = releaseInfo(row);
  const canApprove = row.canApprove && row.decision !== 'approved' && Array.isArray(row.itinerary?.days) && row.itinerary.days.length > 0;
  return (
    <Modal opened title="Review itinerary" size="lg" centered onClose={onClose}
      closeOnEscape={!saving} closeOnClickOutside={!saving} withCloseButton={!saving}>
      <Stack gap="md">
        <div>
          <Title order={3} style={{ overflowWrap: 'anywhere' }}>{row.name || row.tourId}</Title>
          <Group justify="space-between" gap="xs" mt={4}>
            <Text size="sm">{row.tourCode || row.tourId} · {displayDay(row.startDate)}</Text>
            <Anchor size="sm" component={Link} to={`/tours?q=${encodeURIComponent(row.tourId)}`} target="_blank" rel="noopener noreferrer">
              Open tour <IconExternalLink size={13} />
            </Anchor>
          </Group>
        </div>
        <Alert color={info.color} title={info.label}>
          {info.detail} {row.state !== 'invalid' && `Release window ${row.daysUntilStart <= 3 ? 'opened' : 'opens'} ${displayDay(row.releaseDate)} (UK time).`}
        </Alert>
        <Group gap="xs">
          <Badge variant="light" color="gray">{info.decision}</Badge>
          {Object.hasOwn(sourceText, row.sourceStatus) && <Text size="sm" c="dimmed">{sourceText[row.sourceStatus]}</Text>}
        </Group>
        {row.decision === 'stale' && <Text size="sm" c="orange.9">The last approval no longer applies. Review the updated details.</Text>}
        {(row.state === 'pending' || row.sourceStatus === 'pending_generation') && row.itinerary
          && <Text size="sm" c="orange.9">This preview may still show the previous itinerary.</Text>}
        <Divider label="Passenger itinerary preview" labelPosition="left" />
        <PassengerItineraryPreview itinerary={row.itinerary} />
        {mode ? (
          <Alert color={mode === 'withheld' ? 'orange' : 'blue'} title={`${actionLabels[mode]}?`} role="alert">
            <Text size="sm" mb="sm">{confirmation(row, mode)}</Text>
            <Group justify="flex-end" gap="xs">
              <Button variant="subtle" disabled={saving} onClick={() => setMode(null)}>Cancel</Button>
              <Button color={mode === 'withheld' ? 'orange.9' : 'blue.8'} loading={saving} onClick={() => onSubmit(mode)}>
                Confirm {mode === 'approved' ? 'approval' : mode === 'withheld' ? 'hold' : 'reset'}
              </Button>
            </Group>
          </Alert>
        ) : (
          <Group gap="xs" justify="flex-end">
            {row.decision !== 'auto' && <Button variant="subtle" color="gray.8" leftSection={<IconRestore size={16} />}
              onClick={() => setMode('auto')}>{actionLabels.auto}</Button>}
            {row.decision !== 'withheld' && <Button variant="light" color="orange" c="orange.9" leftSection={<IconEyeOff size={16} />}
              onClick={() => setMode('withheld')}>{actionLabels.withheld}</Button>}
            {canApprove && <Button leftSection={<IconCheck size={16} />} onClick={() => setMode('approved')}>{actionLabels.approved}</Button>}
          </Group>
        )}
      </Stack>
    </Modal>
  );
}
