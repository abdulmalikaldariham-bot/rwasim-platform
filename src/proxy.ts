import type { NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/proxy';

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

// ‎/swot: أداة سوات العامة، يدخلها الفريق دون حسابات وتحمي بياناتها دوال swot_* في قاعدة البيانات
export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|brand/|fonts/|swot(?:/|$)).*)'],
};
