import React, { useMemo } from 'react';
import { View } from 'react-native';
import { Calendar as LibCalendar, LocaleConfig } from 'react-native-calendars';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useTokens } from './context';

LocaleConfig.locales.ko = {
  monthNames: ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'],
  monthNamesShort: ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'],
  dayNames: ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'],
  dayNamesShort: ['일', '월', '화', '수', '목', '금', '토'],
  today: '오늘',
};
LocaleConfig.defaultLocale = 'ko';

export type CalendarProps = {
  /** Chosen day as "2026-12-14". */
  selected?: string;
  onSelect: (date: string) => void;
  /** Days that have something on them (shown with a dot). */
  marked?: string[];
  /** Earliest pickable day, "2026-12-10". */
  minDate?: string;
  maxDate?: string;
  /** Month to show first, any day of it. Defaults to the selected day. */
  month?: string;
};

/** Library: react-native-calendars, restyled from tokens. Day cells and arrows are 44 pt. */
export function Calendar({ selected, onSelect, marked = [], minDate, maxDate, month }: CalendarProps) {
  const t = useTokens();
  const theme = useMemo(() => ({
    backgroundColor: t.c.surface, calendarBackground: t.c.surface,
    textSectionTitleColor: t.c.textMuted, dayTextColor: t.c.text, todayTextColor: t.c.primary, textDisabledColor: t.c.border,
    selectedDayBackgroundColor: t.c.primary, selectedDayTextColor: t.c.onPrimary, dotColor: t.c.primary, selectedDotColor: t.c.onPrimary,
    monthTextColor: t.c.text, arrowColor: t.c.primary, disabledArrowColor: t.c.border,
    textDayFontSize: 16, textMonthFontSize: 18, textDayHeaderFontSize: 13, textMonthFontWeight: t.font(t.mood.headingWeight).fontWeight, textDayHeaderFontWeight: t.font('600').fontWeight,
    textDayFontFamily: t.font('400').fontFamily, textMonthFontFamily: t.font(t.mood.headingWeight).fontFamily, textDayHeaderFontFamily: t.font('600').fontFamily,
    'stylesheet.day.basic': {
      base: { width: t.minTouch, height: t.minTouch, alignItems: 'center', justifyContent: 'center' },
      selected: { backgroundColor: t.c.primary, borderRadius: t.r.pill ? 22 : 0 },
      today: { borderWidth: t.bw, borderColor: t.c.primary, borderRadius: t.r.pill ? 22 : 0 },
    },
    'stylesheet.calendar.header': {
      header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingLeft: 0, paddingRight: 0, marginTop: 6, marginBottom: 6 },
      arrow: { width: t.minTouch, height: t.minTouch, padding: 0, alignItems: 'center', justifyContent: 'center' },
      week: { marginTop: 4, flexDirection: 'row', justifyContent: 'space-around' },
    },
  }) as Record<string, unknown>, [t]);
  const marks = useMemo(() => {
    const m: Record<string, { marked?: boolean; selected?: boolean }> = {};
    marked.forEach((d) => { m[d] = { marked: true }; });
    if (selected) m[selected] = { ...m[selected], selected: true };
    return m;
  }, [marked, selected]);
  return (
    <View style={[{ borderRadius: t.r.lg, backgroundColor: t.c.surface }, t.elev[t.cardElev]]}>
    <View style={{ borderRadius: t.r.lg, overflow: 'hidden', borderWidth: t.edgeWidth, borderColor: t.edge, backgroundColor: t.c.surface, paddingBottom: t.s.sm }}>
      <LibCalendar
        // the library caches styles from the first theme, so a new mood/scheme/density needs a fresh instance
        key={`${t.moodKey}-${t.scheme}-${t.density}-${t.fontsLoaded}`}
        current={month ?? selected}
        theme={theme}
        minDate={minDate}
        maxDate={maxDate}
        markedDates={marks}
        onDayPress={(d: { dateString: string }) => onSelect(d.dateString)}
        renderArrow={(dir: 'left' | 'right') => (dir === 'left' ? <ChevronLeft size={24} color={t.c.primary} /> : <ChevronRight size={24} color={t.c.primary} />)}
        enableSwipeMonths
        monthFormat="yyyy년 M월"
        hideExtraDays
      />
    </View>
    </View>
  );
}
