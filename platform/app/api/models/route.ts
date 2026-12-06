import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getModelCatalog } from '@/lib/model-catalog';

// The generation models the creator can pick (lib/model-catalog.ts), for
// the model picker. Signed-in only. Includes the catalogue's per-1M-token
// prices and max output tokens, for the picker's detail card.
export async function GET() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try {
    return NextResponse.json(await getModelCatalog());
  } catch (err) {
    console.error('[platform] model catalogue could not be loaded:', (err as Error).message);
    return NextResponse.json({ error: '모델 목록을 불러오지 못했어요. 잠시 후 다시 시도해주세요.' }, { status: 503 });
  }
}
