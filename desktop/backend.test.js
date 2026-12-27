const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { launchBackend } = require('./backend');

const token = 'a'.repeat(64);
const line = `RF1 18073 ${token}\n`;

function mockChild() {
  return Object.assign(new EventEmitter(), {
    pid: 42, exitCode: null, signalCode: null, stdout: new PassThrough(),
    kills: 0, kill() { this.kills++; }
  });
}

test('only complete per-child records are usable and exit revokes the session', async () => {
  const a = mockChild();
  const b = mockChild();
  const first = launchBackend(a);
  const second = launchBackend(b);
  a.stdout.write(line.slice(0, -1));
  assert.equal(first.current(), null);
  b.stdout.write(`RF1 18074 ${'b'.repeat(64)}\n`);
  await second.ready;
  a.stdout.write('\r\n');
  await first.ready;
  assert.deepEqual(first.current(), { port: 18073, token });
  a.exitCode = 1;
  a.emit('exit');
  assert.equal(first.current(), null);
  assert.equal(second.current().port, 18074);
  second.stop();
  second.stop();
  assert.equal(second.current(), null);
  assert.equal(b.kills, 1);
});

test('invalid records, launch failure, incomplete output and timeout fail closed', async () => {
  for (const output of [
    'Uvicorn running on http://127.0.0.1:8000\n', 'x'.repeat(81),
    ...['0', '-1', '123x', '65536', '08000'].map(port => `RF1 ${port} ${token}\n`),
    'RF1 8000 invalid\n', line + line, line.slice(0, -1), 'error', 'exit', ''
  ]) {
    const child = mockChild();
    const backend = launchBackend(child, 20);
    if (output === 'error') child.emit('error', new Error('spawn failed'));
    else if (output === 'exit') child.emit('exit');
    else if (output) child.stdout.end(output);
    await assert.rejects(backend.ready, /Backend unavailable/);
    assert.equal(backend.current(), null);
    assert.equal(child.kills, 1);
  }
});
