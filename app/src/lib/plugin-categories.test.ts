import assert from 'node:assert/strict';
import test from 'node:test';
import { PLUGIN_CATEGORIES } from './plugin-categories';
import * as daemon from '../../../orchestrator/src/plugins/categories';

test('the app names the categories the daemon files plugins under, in its order', () => {
  assert.deepEqual([...PLUGIN_CATEGORIES], [...daemon.PLUGIN_CATEGORIES]);
});
