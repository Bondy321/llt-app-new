import { Keyboard, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import { SEARCH_FILTERS, COLORS } from './chatShared';
import styles from './chatStyles';

export default function ChatSearch({
  searchQuery, setSearchQuery, searchFilter, setSearchFilter, internalDriverChat,
  activeSearchResultIndex, setActiveSearchResultIndex, filteredSearchResults,
  cycleSearchResult, hasMoreHistory, loadingOlderMessages, handleLoadOlderMessages,
}) {
  const count = filteredSearchResults.length;
  const searching = Boolean(searchQuery.trim()) || searchFilter !== 'all';
  const position = Math.min(activeSearchResultIndex + 1, count);
  const label = !searching ? 'Search messages or names'
    : count === 1 ? '1 match' : count ? `${position} of ${count} matches`
    : hasMoreHistory ? 'No matches loaded' : 'No matches';
  const changeQuery = text => {
    setActiveSearchResultIndex(0);
    setSearchQuery(text);
  };
  const filters = SEARCH_FILTERS.filter(({ key }) =>
    !internalDriverChat || (key !== 'media' && key !== 'drivers'));
  return (
    <View style={styles.searchPanel}>
      <View style={styles.searchInputRow}>
        <TextInput autoFocus style={styles.searchInput} placeholder="Find in chat"
          placeholderTextColor={COLORS.secondaryText} value={searchQuery}
          onChangeText={changeQuery} autoCorrect={false} autoCapitalize="none"
          maxLength={150} returnKeyType="search" onSubmitEditing={() => Keyboard.dismiss()}
          accessibilityLabel="Search chat messages" />
        {!!searchQuery && <TouchableOpacity onPress={() => changeQuery('')} style={styles.searchNavBtn}
          accessibilityRole="button" accessibilityLabel="Clear chat search">
          <MaterialCommunityIcons name="close-circle" size={19} color={COLORS.secondaryText} />
        </TouchableOpacity>}
        <TouchableOpacity style={[styles.searchNavBtn, count < 2 && styles.searchNavBtnDisabled]}
          onPress={() => cycleSearchResult(1)} disabled={count < 2} accessibilityRole="button"
          accessibilityHint="Go to the older match" accessibilityLabel="Previous search result">
          <MaterialCommunityIcons name="chevron-up" size={23} color={COLORS.primaryBlue} />
        </TouchableOpacity>
        <TouchableOpacity style={[styles.searchNavBtn, count < 2 && styles.searchNavBtnDisabled]}
          onPress={() => cycleSearchResult(-1)} disabled={count < 2} accessibilityRole="button"
          accessibilityHint="Go to the newer match" accessibilityLabel="Next search result">
          <MaterialCommunityIcons name="chevron-down" size={23} color={COLORS.primaryBlue} />
        </TouchableOpacity>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.searchFiltersRow}>
        {filters.map(({ key, label: name }) => {
          const active = searchFilter === key;
          return <TouchableOpacity key={key} accessibilityRole="button" accessibilityState={{ selected: active }}
            accessibilityLabel={`Filter chat by ${name}`} style={[styles.searchFilterChip, active && styles.searchFilterChipActive]}
            onPress={() => { setActiveSearchResultIndex(0); setSearchFilter(key); }}>
            <Text style={[styles.searchFilterLabel, active && styles.searchFilterLabelActive]}>{name}</Text>
          </TouchableOpacity>;
        })}
      </ScrollView>
      {searching && <View style={styles.searchMetaRow}>
        <Text style={styles.searchMetaText} numberOfLines={1} accessibilityLiveRegion="polite">{label}</Text>
        {hasMoreHistory && <TouchableOpacity accessibilityRole="button" disabled={loadingOlderMessages}
          accessibilityLabel="Search older messages" onPress={handleLoadOlderMessages} hitSlop={6}>
          <Text style={styles.searchOlder}>{loadingOlderMessages ? 'Loading…' : 'Search older'}</Text>
        </TouchableOpacity>}
      </View>}
    </View>
  );
}
