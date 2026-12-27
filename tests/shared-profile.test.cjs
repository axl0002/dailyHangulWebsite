const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file) {
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, name => load(path.resolve(path.dirname(file), name + '.ts')));
  return exports;
}

const code = '0123456789abcdef0123456789abcdef';
const route = load('app/add/[code]/route.ts');
const landing = c => route.GET(new Request('https://dailyhangul.app/add/' + code),
  { params: Promise.resolve({ code: c }) });

test('browser fallback opens the same profile, offers both stores and keeps no cache', async () => {
  const response = await landing(code);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const html = await response.text();
  assert.ok(html.includes('href="dailyhangul://dailyhangul.com/add/' + code + '"'));
  assert.ok(html.includes('https://apps.apple.com/app/id6767769904'));
  assert.ok(html.includes('https://play.google.com/store/apps/details?id=uk.co.joywise.dailyhangul'));
});

test('malformed codes cannot inject markup or a custom destination', async () => {
  const response = await landing('"><script>test</script>');
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'Profile link not found.');
});

test('iOS association is JSON and only matches profile paths', async () => {
  const response = load('app/.well-known/apple-app-site-association/route.ts').GET();
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.deepEqual(await response.json(), { applinks: { details: [{
    appIDs: ['MK29ZT8FZ7.uk.co.joywise.dailyhangul'], components: [{ '/': '/add/*' }],
  }] } });
});

test('Android links authorize only the Hangul Play signer without deployment configuration', async () => {
  const response = load('app/.well-known/assetlinks.json/route.ts').GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.deepEqual(await response.json(), [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'uk.co.joywise.dailyhangul',
      sha256_cert_fingerprints: [
        '75:56:64:5E:98:CD:76:D3:01:44:0E:C7:DB:62:EA:66:8A:CF:AF:CF:E3:27:9B:C8:58:80:21:7C:71:E2:11:71',
      ],
    },
  }]);
});
