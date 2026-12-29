import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // مكتبات الخادم الثقيلة (توليد PDF) لا تُحزم
  serverExternalPackages: ['@sparticuz/chromium', 'puppeteer-core', 'exceljs'],
  experimental: {
    serverActions: { bodySizeLimit: '12mb' },
  },
  poweredByHeader: false,
  // خطوط PDF تُقرأ من القرص وقت التشغيل
  outputFileTracingIncludes: {
    '/api/reports/**': ['./node_modules/@fontsource/ibm-plex-sans-arabic/files/*-normal.woff2'],
    '/reports/**': ['./node_modules/@fontsource/ibm-plex-sans-arabic/files/*-normal.woff2'],
  },
  // مساعدك في التخطيط (تحليل SWOT وبناء الخطة): ملفات ثابتة في public/swot
  async rewrites() {
    return [
      { source: '/swot', destination: '/swot/index.html' },
      { source: '/swot/plan', destination: '/swot/plan.html' },
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      {
        source: '/swot/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      {
        // الرمز جزء من الرابط: لا يُرسل في Referer ولا يُفهرس
        source: '/share/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      },
    ];
  },
};

export default nextConfig;
