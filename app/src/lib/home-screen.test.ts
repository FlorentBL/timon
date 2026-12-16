/**
 * Which way a browser adds a standalone app to its home screen: a prompt on
 * Android, two taps on iOS, nothing on a computer.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { addToHomeHref, homeScreenPlatform } from './home-screen';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

test('iPhone and iPad are iOS, the iPad that asks for desktop sites included', () => {
  assert.equal(homeScreenPlatform({ userAgent: IPHONE, coarse: true }), 'ios');
  assert.equal(homeScreenPlatform({ userAgent: IPAD_DESKTOP, platform: 'MacIntel', maxTouchPoints: 5, coarse: true }), 'ios');
});

test('an Android phone is android; a computer is nothing', () => {
  assert.equal(homeScreenPlatform({ userAgent: ANDROID, coarse: true }), 'android');
  assert.equal(homeScreenPlatform({ userAgent: LINUX, coarse: false }), null);
  // A Mac without touch is a computer.
  assert.equal(homeScreenPlatform({ userAgent: IPAD_DESKTOP, platform: 'MacIntel', maxTouchPoints: 0, coarse: false }), null);
  // Android's desktop mode on a mouse: the flow of a computer.
  assert.equal(homeScreenPlatform({ userAgent: ANDROID, coarse: false }), null);
});

test('the sheet sends the person to the app\'s window with the add flag', () => {
  assert.equal(addToHomeHref('/standalone/app_0123456789abcdef'), '/standalone/app_0123456789abcdef?add=1');
});
