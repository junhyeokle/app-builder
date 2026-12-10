// (c) react-native-calendars (MIT), themed through tokens.
import React, { useState } from 'react';
import { Calendar } from 'react-native-calendars';
import { View } from 'react-native';
import { useTokens } from './tokens';

export function MonthCalendar() {
  const t = useTokens();
  const [sel, setSel] = useState('2026-12-14');
  const theme = {
    backgroundColor: t.c.surface, calendarBackground: t.c.surface, textSectionTitleColor: t.c.textMuted,
    selectedDayBackgroundColor: t.c.primary, selectedDayTextColor: t.c.onPrimary, todayTextColor: t.c.primary,
    dayTextColor: t.c.text, textDisabledColor: t.c.border, arrowColor: t.c.primary, monthTextColor: t.c.text,
    textMonthFontWeight: t.headingWeight, textDayHeaderFontWeight: '600' as const,
    // library draws selected day as a circle; radius token cannot be applied via theme -> use stylesheet override
    'stylesheet.day.basic': { base: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }, selected: { backgroundColor: t.c.primary, borderRadius: Math.min(t.r.md, 16) } },
  } as any;
  return (
    // key forces remount: the library caches styles from the first theme (known limitation)
    <View style={[{ borderRadius: t.r.lg, overflow: 'hidden', borderWidth: t.borderWidth, borderColor: t.c.border, backgroundColor: t.c.surface }, t.shadow]}>
      <Calendar key={`${t.mood.name}-${t.scheme}`} current="2026-12-01" theme={theme} onDayPress={(d) => setSel(d.dateString)} markedDates={{ [sel]: { selected: true } }} />
    </View>
  );
}
