import { Badge, Group, Paper, Stack, Text } from '@mantine/core';

const text = value => typeof value === 'string' ? value.trim() : '';

// Match the passenger reader. Stored content takes precedence over old activity lists.
function dayText(day) {
  if (text(day?.content)) return text(day.content);
  if (!Array.isArray(day?.activities)) return '';
  return day.activities.map(activity => [text(activity?.time), text(activity?.description)]
    .filter(Boolean).join(' ')).filter(Boolean).join('\n');
}

export default function PassengerItineraryPreview({ itinerary }) {
  const days = Array.isArray(itinerary?.days) ? itinerary.days : [];
  if (!days.length) return <Text size="sm" c="dimmed">No passenger itinerary to preview.</Text>;
  return (
    <Stack gap="sm" style={{ overflowWrap: 'anywhere' }}>
      {text(itinerary.title) && <Text fw={600}>{text(itinerary.title)}</Text>}
      {days.map((day, index) => {
        const content = dayText(day);
        return (
          <Paper key={index} p="md" radius="md" withBorder>
            <Group gap="xs" mb="xs">
              <Badge variant="light">Day {index + 1}</Badge>
              {text(day?.title) && <Text size="sm" fw={600}>{text(day.title)}</Text>}
            </Group>
            {content
              ? <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{content}</Text>
              : <Text size="sm" c="orange.9">No details for this day.</Text>}
          </Paper>
        );
      })}
    </Stack>
  );
}
