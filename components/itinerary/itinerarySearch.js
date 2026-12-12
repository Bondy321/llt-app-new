import { buildItineraryItems } from '../../utils/itineraryPresentation';

export function indexItineraryDays(days = [], formatDayLabel, getDayDate) {
  return days.map((day, index) => {
    const number = day.day || index + 1;
    const date = getDayDate(number);
    const longDate = date?.toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    });
    const numericDate = date?.toLocaleDateString('en-GB');
    return {
      day, number,
      label: [formatDayLabel(number), longDate, numericDate].join(' ').toLowerCase(),
      items: buildItineraryItems(day.content),
    };
  });
}

export function searchItineraryDays(indexedDays, searchQuery) {
  const query = searchQuery.trim().toLowerCase();
  const requestedDay = /^day\s+(\d+)$/.exec(query);
  const visibleDays = [];
  const timelineItemsByDay = {};
  for (const { day, number, label, items } of indexedDays) {
    const matchesDay = requestedDay ? number === Number(requestedDay[1]) : label.includes(query);
    const visibleItems = matchesDay ? items : items.filter(item => item.text.toLowerCase().includes(query));
    if (matchesDay || visibleItems.length) {
      visibleDays.push(day);
      timelineItemsByDay[number] = visibleItems;
    }
  }
  return { visibleDays, timelineItemsByDay };
}
