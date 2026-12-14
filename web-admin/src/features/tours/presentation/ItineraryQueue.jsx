import { useSearchParams } from 'react-router-dom';
import { Badge, Button, Group, Paper, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronRight, IconSearch } from '@tabler/icons-react';
import { displayDay, filters, releaseInfo, selectReleases } from './itineraryReleaseModel';
import styles from './ItineraryQueue.module.css';

const milestones = [
  ['7 days', 'Prepare', 'Use the latest tour notes.'],
  ['5 days', 'Check', 'Resolve flagged departures.'],
  ['3 days', 'Release', 'Show ready itineraries to passengers.'],
];

function Departure({ row, disabled, onOpen }) {
  const info = releaseInfo(row);
  return (
    <li className={styles.row}>
      <div className={styles.departure}>
        <Text fw={600} size="sm">{displayDay(row.startDate)}</Text>
        <Text size="xs" c={info.overdue ? 'red.8' : 'dimmed'} fw={info.overdue ? 600 : 400}>{info.countdown}</Text>
      </div>
      <div className={styles.tour}>
        <Text fw={600} size="sm">{row.name || row.tourId}</Text>
        <Text size="xs" c="dimmed">{row.tourCode || row.tourId} · {info.decision}</Text>
      </div>
      <div className={styles.status}>
        <Group gap={6}>
          <Badge variant="light" color={info.color}>{info.label}</Badge>
          {info.attention && <Text size="xs" fw={600} c={info.overdue ? 'red.8' : 'orange.9'}>
            {info.overdue ? 'Needs attention now' : 'Needs attention'}
          </Text>}
        </Group>
        <Text size="xs" c="gray.7" mt={4}>
          {row.state === 'scheduled' ? `From ${displayDay(row.releaseDate)}` : info.detail}
        </Text>
      </div>
      <Button variant={info.attention ? 'filled' : 'light'} size="xs" className={styles.action}
        aria-label={`Review ${row.name || row.tourId} (${row.tourCode || row.tourId})`}
        rightSection={<IconChevronRight size={14} />} onClick={() => onOpen(row)} disabled={disabled}>Review</Button>
    </li>
  );
}

export default function ItineraryQueue({ tours, disabled, onOpen }) {
  const [params, setParams] = useSearchParams();
  const status = Object.hasOwn(filters, params.get('status')) ? params.get('status') : 'all';
  const q = params.get('q') || '';
  const results = selectReleases(tours, q, status);
  function change(name, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: name === 'q' });
  }
  return (
    <Stack gap="lg">
      <div className={styles.milestones} aria-label="Days before departure" role="group">
        {milestones.map(([days, heading, detail]) => (
          <div className={styles.step} key={days}>
            <Text className={styles.days} size="xs" fw={700}>{days} before</Text>
            <Text fw={700} size="md">{heading}</Text>
            <Text size="sm">{detail}</Text>
          </div>
        ))}
      </div>
      <Paper radius="md" withBorder>
        <Group p="md" justify="space-between">
          <Title order={3} size="lg">Departures</Title>
          <TextInput value={q} onChange={event => change('q', event.currentTarget.value)}
            type="search" aria-label="Find a tour" placeholder="Search by tour or code"
            leftSection={<IconSearch size={17} />} w={{ base: '100%', xs: 300 }} />
        </Group>
        <Group px="md" pb="md" gap="xs" role="group" aria-label="Filter departures">
          {Object.entries(filters).map(([key, [label, predicate]]) => (
            <UnstyledButton key={key} className={styles.filter} aria-pressed={key === status}
              onClick={() => change('status', key === 'all' ? '' : key)}>
              {label} <span>{tours.filter(predicate).length}</span>
            </UnstyledButton>
          ))}
        </Group>
        <Text size="xs" c="dimmed" px="md" pb="sm" role="status">
          {results.length} {results.length === 1 ? 'departure' : 'departures'} shown · Flagged tours first
        </Text>
        {results.length ? (
          <ul className={styles.rows}>
            {results.map(row => <Departure key={row.tourId} row={row} disabled={disabled} onOpen={onOpen} />)}
          </ul>
        ) : <Stack align="center" py="xl" px="md">
          <Text size="sm" ta="center">{q || status !== 'all'
            ? 'No matching tours in this 30-day view.' : 'No current or upcoming tours in this 30-day view.'}</Text>
          {(q || status !== 'all') && <Button variant="light" onClick={() => {
            const next = new URLSearchParams(params);
            next.delete('q');
            next.delete('status');
            setParams(next);
          }}>Clear filters</Button>}
        </Stack>}
      </Paper>
    </Stack>
  );
}
