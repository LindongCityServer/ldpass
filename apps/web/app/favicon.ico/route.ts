// Older bookmarks and browsers request this conventional URL directly.
export function GET() {
  return new Response(null, {
    status: 307,
    headers: {
      Location: '/brand/ldpass_favicon_32.png',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}
