// يربط أداة سوات (public/swot) بمشروع Supabase نفسه. المفتاح هنا عام ومصمم للظهور في المتصفح.
export const dynamic = 'force-dynamic';

export function GET() {
  const config = { url: process.env.NEXT_PUBLIC_SUPABASE_URL ?? '', key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '' };
  return new Response(`window.SWOT_CONFIG = ${JSON.stringify(config)};`, {
    headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}
