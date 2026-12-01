// Google Play signs the APK delivered to users with the app-signing key.
export const dynamic = 'force-dynamic';

export function GET() {
  const fingerprint = process.env.HANGUL_PLAY_SIGNING_SHA256?.trim().toUpperCase();
  const verified = fingerprint && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fingerprint);
  return Response.json(verified ? [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'uk.co.joywise.dailyhangul',
      sha256_cert_fingerprints: [fingerprint],
    },
  }] : [], { headers: { 'Cache-Control': verified ? 'public, max-age=3600' : 'no-store' } });
}
