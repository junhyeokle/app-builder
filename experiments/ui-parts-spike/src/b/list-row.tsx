// Not in reusables: written by us in the same class-string style.
import { Pressable, View } from 'react-native';
import { Text } from './text';
export function ListRow({ title, subtitle, right, onPress }: { title: string; subtitle?: string; right?: string; onPress?: () => void }) {
  return (
    <Pressable role="button" onPress={onPress} className="min-h-14 flex-row items-center justify-between border-b border-border bg-card px-4 py-2 active:bg-accent">
      <View className="gap-0.5"><Text className="font-medium">{title}</Text>{subtitle ? <Text className="text-muted-foreground text-sm">{subtitle}</Text> : null}</View>
      {right ? <Text className="text-muted-foreground">{right}</Text> : null}
    </Pressable>
  );
}
