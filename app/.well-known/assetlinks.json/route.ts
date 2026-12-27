export const dynamic = 'force-static';

// Public Play app-signing certificate, verified against the APK delivered for build 86.
// When rotating keys, keep the old fingerprint while Play still serves that signer.
const playSigningSha256 = '75:56:64:5E:98:CD:76:D3:01:44:0E:C7:DB:62:EA:66:8A:CF:AF:CF:E3:27:9B:C8:58:80:21:7C:71:E2:11:71';

export function GET() {
  return Response.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'uk.co.joywise.dailyhangul',
      sha256_cert_fingerprints: [playSigningSha256],
    },
  }], { headers: { 'Cache-Control': 'public, max-age=3600' } });
}
