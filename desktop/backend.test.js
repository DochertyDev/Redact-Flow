const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { launchBackend, CAP, validInput } = require('./backend');

function fixture() {
  const child = Object.assign(new EventEmitter(), {
    pid: 42, exitCode: null, signalCode: null, stdout: new PassThrough(), stdin: new PassThrough(),
    kills: 0, kill() { this.kills++; }
  });
  let losses = 0;
  const worker = launchBackend(child, () => losses++);
  const request = () => {
    const size = child.stdin.read(4).readUInt32BE();
    const [protocol, epoch, seq, op] = JSON.parse(child.stdin.read(size));
    return [protocol, epoch, seq, op, 200, {status:'healthy'}];
  };
  return {child, worker, request, losses:() => losses};
}
function pack(frame) {
  const body = Buffer.from(JSON.stringify(frame));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(body.length);
  return Buffer.concat([prefix,body]);
}

test('fragmentation, one outstanding call and no replay after child exit', async () => {
  const {worker,child,request,losses} = fixture();
  for (const b of pack(request())) child.stdout.write(Buffer.from([b]));
  assert.equal(await worker.ready, true);
  const pending = worker.call('scan', {text:'synthetic'});
  assert.equal(request()[2], 2);
  assert.equal(await worker.call('health',{}),null);
  child.emit('exit', 1);
  assert.equal(await pending, null);
  assert.equal(await worker.call('health',{}), null);
  assert.equal(losses(),1);
});

test('bad responses revoke the session and never release data', async () => {
  for (const fault of ['generation','id','op','shape','oversize','empty','partial','utf8','extra','failure']) {
    const {worker,child,request,losses} = fixture();
    const frame = request();
    if (fault === 'generation') frame[1] += '0';
    if (fault === 'id') frame[2]++;
    if (fault === 'op') frame[3] = 'restore';
    if (fault === 'shape') frame[5] = null;
    if (fault === 'failure') frame[4] = 500;
    let bytes = pack(frame);
    if (fault === 'oversize') bytes.writeUInt32BE(CAP+1);
    if (fault === 'empty') bytes.writeUInt32BE(0);
    if (fault === 'partial') bytes = bytes.subarray(0,8);
    if (fault === 'utf8') bytes[8] = 255;
    if (fault === 'extra') bytes = Buffer.concat([bytes,bytes]);
    child.stdout.end(bytes);
    assert.equal(await worker.ready,false,fault);
    assert.equal(losses(),1);
    assert.equal(child.kills,1);
  }
});

test('validate shape and scalar counts before encoding', () => {
  assert.equal(validInput('scan',{text:'😀'.repeat(1000000)}),true);
  assert.equal(validInput('scan',{text:'😀'.repeat(1000000)+'x'}),false);
  for (const text of ['', '\ud800', 123]) assert.equal(validInput('scan',{text}),false);
  assert.equal(validInput('scan',{text:'x',url:'unexpected'}),false);
  assert.equal(validInput('other',{}),false);
});
