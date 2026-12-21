import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';

const historyKey = 'uniclife.app-updates.v1';
const entrySchema = z.object({
  id: z.string().min(1),
  version: z.string(),
  build: z.string().optional(),
  embedded: z.boolean(),
  startedAt: z.number().finite(),
});
export type UpdateEntry = z.infer<typeof entrySchema>;

// Only record code that actually ran, including a return to an earlier version.
// Never persist the manifest, URLs, errors or account data.
export async function recordLaunch(entry: UpdateEntry): Promise<UpdateEntry[]> {
  const raw = await AsyncStorage.getItem(historyKey);
  let history: UpdateEntry[] = [];
  if (raw) {
    try {
      history = z.array(entrySchema).parse(JSON.parse(raw));
    } catch {
      // A malformed diagnostics cache must not prevent startup.
    }
  }
  if (history[0]?.id === entry.id && history[0]?.build === entry.build) return history.slice(0, 5);
  const next = [entry, ...history.slice(0, 4)];
  await AsyncStorage.setItem(historyKey, JSON.stringify(next));
  return next;
}
