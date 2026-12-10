import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksSecret, redactUrl, redactHeaders, scrubText, looksLikeSignIn, createDebugLog, HIDDEN } from '../src/agents/debug.js';

test('debug: names that look like credentials, and the ones that merely contain the same letters', () => {
  for (const name of ['token', 'access_token', 'accessToken', 'X-Auth-Token', 'api_key', 'apiKey', 'x-api-key', 'secret', 'client_secret', 'password', 'passwd', 'signature', 'sig', 'code', 'session', 'sessionid', 'JSESSIONID', 'csrf', 'x-xsrf-token', 'jwt', 'oauth_token', 'otp']) {
    assert.equal(looksSecret(name), true, name);
  }
  for (const name of ['q', 'page', 'keyword', 'accept', 'content-type', 'author', 'user', 'status', 'sort', 'turkey', 'x-request-id', 'cache-control']) {
    assert.equal(looksSecret(name), false, name);
  }
  assert.equal(looksSecret('code', { strict: true }), false, 'a "code" in a sentence is a status code more often than a secret');
  assert.equal(looksSecret('access_token', { strict: true }), true);
});

test('debug: an address loses its userinfo, its secret parameters and its secret fragment, and nothing else', () => {
  assert.equal(redactUrl('https://u:p@a.test/x/y?q=1&token=abc&page=2#/inbox'), 'https://[hidden]@a.test/x/y?q=1&token=[hidden]&page=2#/inbox');
  assert.equal(redactUrl('https://a.test/cb#access_token=abc&state=ok&id_token=zzz'), 'https://a.test/cb#access_token=[hidden]&state=ok&id_token=[hidden]');
  assert.equal(redactUrl('https://a.test/?Api%2DKey=abc'), 'https://a.test/?Api%2DKey=[hidden]', 'an encoded name is read before it is judged');
  assert.equal(redactUrl('https://a.test/p/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghij/x'), 'https://a.test/p/[hidden]/x');
  assert.equal(redactUrl('data:text/plain;base64,c2VjcmV0'), 'data:[hidden]');
  assert.equal(redactUrl('https://a.test/plain?flag&x=1'), 'https://a.test/plain?flag&x=1');
});

test('debug: headers keep their names and lose the values that can be credentials', () => {
  const out = redactHeaders({ Cookie: 'a=b', 'Set-Cookie': 'a=b', Authorization: 'Bearer abc', 'Proxy-Authorization': 'x', 'WWW-Authenticate': 'Basic realm', 'X-Token': 'v', Accept: '*/*', Referer: 'https://a.test/?token=zz' });
  assert.deepEqual(out, { cookie: HIDDEN, 'set-cookie': HIDDEN, authorization: HIDDEN, 'proxy-authorization': HIDDEN, 'www-authenticate': HIDDEN, 'x-token': HIDDEN, accept: '*/*', referer: 'https://a.test/?token=[hidden]' });
});

test('debug: free text loses URLs\' secrets, bearer tokens, JWTs and secret pairs, but not a status code', () => {
  assert.equal(scrubText('GET https://a.test/?token=abc failed'), 'GET https://a.test/?token=[hidden] failed');
  assert.equal(scrubText('Authorization: Bearer abc123456789'), 'Authorization: Bearer [hidden]');
  assert.ok(!scrubText('Authorization: Bearer abc123456789').includes('abc123456789'));
  assert.equal(scrubText('{"password":"hunter2","user":"ada"}'), '{"password":"[hidden]","user":"ada"}');
  assert.equal(scrubText("password='hunter2'"), "password='[hidden]'");
  assert.equal(scrubText('<input type="hidden" name="csrf_token" value="abc">'), '<input type="hidden" name="csrf_token" value="[hidden]">');
  assert.equal(scrubText('status code: 404'), 'status code: 404');
});

test('debug: an address that looks like a sign-in', () => {
  for (const url of ['https://a.test/login', 'https://a.test/users/sign_in', 'https://a.test/signin?next=/', 'https://a.test/oauth2/authorize', 'https://auth.a.test/x', 'https://a.test/api/token']) assert.equal(looksLikeSignIn(url), true, url);
  for (const url of ['https://a.test/api/items', 'https://a.test/', 'https://a.test/search?q=login']) assert.equal(looksLikeSignIn(url), false, url);
});

test('debug: the logs of two tabs never mix, and forgetting a tab empties both of its buffers', () => {
  const log = createDebugLog({ now: () => 1_800_000_000_000 });
  log.startNetwork(1);
  log.onEvent(1, null, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'one' }] });
  log.onEvent(2, null, 'Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'two' }] });
  log.onEvent(1, null, 'Network.requestWillBeSent', { requestId: 'a', timestamp: 1, request: { url: 'https://a.test/', method: 'get', headers: {} } });
  log.onEvent(2, null, 'Network.requestWillBeSent', { requestId: 'a', timestamp: 1, request: { url: 'https://b.test/', method: 'get', headers: {} } }); // tab 2 never asked: nothing recorded
  assert.equal(log.consoleEntries(1).entries[0].text, 'one');
  assert.equal(log.consoleEntries(2).entries[0].text, 'two');
  assert.equal(log.requestList(1).entries.length, 1);
  assert.equal(log.requestList(2).entries.length, 0);
  log.forget(1);
  assert.equal(log.consoleEntries(1).entries.length, 0);
  assert.equal(log.requestList(1).entries.length, 0);
  assert.equal(log.isRecording(1), false);
  log.forgetAll();
  assert.equal(log.consoleEntries(2).entries.length, 0);
});
