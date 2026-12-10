// Same simple parts drawn by A (Paper), B (reusables copy-in, Tailwind classes via Uniwind) and C (own RN primitives).
import React, { useState } from 'react';
import { ScrollView, Text as RNText, View } from 'react-native';
import { useTokens } from './tokens';
import * as A from './kit';
import * as C from './c/parts';
import { Button as BButton } from './b/button';
import { Input as BInput } from './b/input';
import { Card as BCard, CardContent as BCardContent, CardHeader as BCardHeader, CardTitle as BCardTitle } from './b/card';
import { Text as BText } from './b/text';
import { ListRow as BListRow } from './b/list-row';

export function Compare({ variant }: { variant: 'a' | 'b' | 'c' }) {
  const t = useTokens();
  const [v, setV] = useState('');
  const title = { a: 'A  Paper override', b: 'B  reusables + Uniwind', c: 'C  own primitives' }[variant];
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.c.bg }} contentContainerStyle={{ padding: t.sp(4), gap: t.sp(3) }}>
      <RNText style={{ color: t.c.textMuted, fontSize: 12 }}>{title}</RNText>
      {variant === 'a' && <>
        <A.Button label="Order" /><A.Button label="Later" mode="outlined" />
        <A.TextField label="Your name" value={v} onChangeText={setV} />
        <A.Card title="Today's special" body="Cold brew with oat milk." />
        <View><A.ListRow title="Latte" subtitle="Hot, 12 oz" right="$4.50" /><A.ListRow title="Mocha" subtitle="Hot, 12 oz" right="$5.00" /></View>
      </>}
      {variant === 'b' && <>
        <BButton><BText>Order</BText></BButton><BButton variant="outline"><BText>Later</BText></BButton>
        <BButton disabled><BText>Disabled</BText></BButton>
        <BInput placeholder="Your name" value={v} onChangeText={setV} />
        <BCard><BCardHeader><BCardTitle>Today's special</BCardTitle></BCardHeader><BCardContent><BText className="text-muted-foreground">Cold brew with oat milk.</BText></BCardContent></BCard>
        <View><BListRow title="Latte" subtitle="Hot, 12 oz" right="$4.50" /><BListRow title="Mocha" subtitle="Hot, 12 oz" right="$5.00" /></View>
      </>}
      {variant === 'c' && <>
        <C.Button label="Order" /><C.Button label="Later" variant="outline" />
        <C.Button label="Disabled" disabled /><C.Button label="Saving" loading />
        <C.TextField label="Your name" value={v} onChangeText={setV} />
        <C.TextField label="Email" value="x@" onChangeText={() => {}} error="Enter a full email" />
        <C.Card title="Today's special" body="Cold brew with oat milk." />
        <View><C.ListRow title="Latte" subtitle="Hot, 12 oz" right="$4.50" /><C.ListRow title="Mocha" subtitle="Hot, 12 oz" right="$5.00" /></View>
      </>}
    </ScrollView>
  );
}
