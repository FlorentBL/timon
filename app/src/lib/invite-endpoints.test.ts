import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addressWithoutInviteToken, inviteEndpoints, inviteTokenFrom, lookupInvitation, resolveInviteEndpoints,
} from './invite-endpoints';

const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const TOKEN = 'inv-witness-token-a/b?c';

test('a provider that reads the token from the body never gets it in an address', async () => {
  const endpoints = await resolveInviteEndpoints(answer(200, { provider: 'multi-user', inviteLookup: 'body' }));
  assert.ok(endpoints);
  assert.equal(endpoints.lookupMode, 'body');
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const invitation = await lookupInvitation(endpoints, TOKEN, async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ email: 'ada@example.com', name: 'Ada' }), { status: 200 });
  });
  assert.deepEqual(invitation, { email: 'ada@example.com', name: 'Ada' });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.ok(call);
  assert.equal(call.url, '/api/ui/plugins/multi-user/invite/lookup');
  assert.equal(call.init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(call.init?.body)), { token: TOKEN });
  assert.ok(!call.url.includes('inv-witness'), 'the token is not in the address');
  assert.equal(endpoints.accept, '/api/ui/plugins/multi-user/invite/accept');
});

test('a provider, or a daemon, from before the change keeps the old path, the token encoded', async () => {
  for (const payload of [{ provider: 'multi-user' }, { provider: 'multi-user', inviteLookup: 'path' }, { provider: 'multi-user', inviteLookup: 'other' }]) {
    const endpoints = await resolveInviteEndpoints(answer(200, payload));
    assert.ok(endpoints);
    assert.equal(endpoints.lookupMode, 'path');
    const { url, init } = endpoints.lookup('a/b?c');
    assert.equal(url, '/api/ui/plugins/multi-user/invite/a%2Fb%3Fc');
    assert.equal(init.method, undefined, 'a GET');
    assert.equal(init.body, undefined);
  }
});

test('an unknown, spent or malformed invitation reads as none; so does a failed call', async () => {
  const endpoints = inviteEndpoints('multi-user', 'body');
  for (const fetcher of [
    answer(404, { error: 'invitation_not_found' }),
    answer(410, { error: 'invitation_spent' }),
    answer(200, { name: 'no email' }),
    answer(200, { email: '' }),
    async () => new Response('not json', { status: 200 }),
    async () => { throw new Error('offline'); },
  ]) {
    assert.equal(await lookupInvitation(endpoints, TOKEN, fetcher), null);
  }
});

test('the token is read from the fragment of a current link, or the query of an older one', () => {
  assert.equal(inviteTokenFrom({ search: '', hash: '#token=abc' }), 'abc');
  assert.equal(inviteTokenFrom({ search: '?token=old', hash: '' }), 'old');
  assert.equal(inviteTokenFrom({ search: '?token=old', hash: '#token=new' }), 'new', 'the fragment wins');
  assert.equal(inviteTokenFrom({ search: '?lang=fr', hash: '#section' }), '');
  assert.equal(inviteTokenFrom({ search: '', hash: '#token=a%2Bb' }), 'a+b');
});

test('the address put back in the bar holds no token and keeps everything else', () => {
  assert.equal(addressWithoutInviteToken({ pathname: '/invite', search: '', hash: '#token=abc' }), '/invite');
  assert.equal(addressWithoutInviteToken({ pathname: '/invite', search: '?token=abc&lang=fr', hash: '' }), '/invite?lang=fr');
  assert.equal(addressWithoutInviteToken({ pathname: '/invite', search: '?lang=fr', hash: '#token=abc&x=1' }), '/invite?lang=fr#x=1');
  assert.equal(addressWithoutInviteToken({ pathname: '/invite', search: '?lang=fr', hash: '#section' }), '/invite?lang=fr#section');
  for (const address of [
    { pathname: '/invite', search: '?token=secret-1', hash: '#token=secret-2' },
    { pathname: '/invite', search: '?a=1&token=secret-1', hash: '' },
  ]) assert.ok(!addressWithoutInviteToken(address).includes('secret'));
});

test('without a provider, or when the daemon cannot say, there is nothing to call', async () => {
  const calls: string[] = [];
  for (const fetcher of [
    answer(200, { provider: null }),
    answer(200, { provider: '' }),
    answer(200, { provider: 42 }),
    answer(500, { error: 'boom' }),
    async () => { throw new Error('offline'); },
  ]) {
    const endpoints = await resolveInviteEndpoints(async (input) => {
      calls.push(input);
      return fetcher();
    });
    assert.equal(endpoints, null);
  }
  assert.ok(calls.every((url) => url === '/api/ui/auth/account-provider'), 'no core invitation route is tried');
});

test('a provider id cannot climb out of the plugin proxy', () => {
  assert.equal(inviteEndpoints('../users').accept, '/api/ui/plugins/..%2Fusers/invite/accept');
});
