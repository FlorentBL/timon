import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { editsOfFile, fullPathOf } from './file-link-targets';

const done = { isError: false };

test("the full path keeps the daemon machine's separator", () => {
  assert.equal(fullPathOf('/home/u/proj/', { kind: 'file', path: 'src/a.ts' }), '/home/u/proj/src/a.ts');
  assert.equal(fullPathOf('C:\\Users\\me\\proj', { kind: 'file', path: 'src/a.ts' }), 'C:\\Users\\me\\proj\\src\\a.ts');
  assert.equal(fullPathOf('/x', { kind: 'outside', path: 'D:/w/a.ts' }), 'D:\\w\\a.ts');
  assert.equal(fullPathOf('/x', { kind: 'outside', path: '/etc/hosts' }), '/etc/hosts');
});

test('only successful edits of that very file are listed, whatever the spelling', () => {
  const calls = [
    { name: 'Edit', input: { file_path: './src/a.ts', old_string: 'a', new_string: 'b' }, result: done },
    { name: 'MultiEdit', input: { file_path: '/p/src/a.ts', edits: [{ old_string: 'c', new_string: 'd' }] }, result: done },
    { name: 'Write', input: { file_path: '/p/src/other.ts', content: 'x' }, result: done },
    { name: 'Write', input: { file_path: '/p/src/a.ts', content: 'running' } },
    { name: 'Read', input: { file_path: '/p/src/a.ts' }, result: done },
  ];
  assert.deepEqual(editsOfFile(calls, '/p', '/p/src/a.ts'), [{ before: 'a', after: 'b' }, { before: 'c', after: 'd' }]);
  assert.equal(editsOfFile(calls, '/p', '/p/src/A.ts').length, 0);
  const windows = [{ name: 'Write', input: { file_path: 'c:\\P\\a.ts', content: 'x' }, result: done }];
  assert.equal(editsOfFile(windows, 'C:\\p', 'C:\\p\\a.ts').length, 1);
});
