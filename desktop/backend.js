const { randomBytes } = require('node:crypto');
const CAP = 20 * 1024 * 1024;
const operations = ['health', 'scan', 'manual', 'revert', 'confirm', 'prepare', 'status', 'retained', 'restore', 'discard'];
const str = x => typeof x === 'string' && x.isWellFormed();
const count = x => Number.isSafeInteger(x) && x >= 0;
const namespace = x => str(x) && /^[0-9a-f]{32}$/.test(x);
const retained = x => Array.isArray(x) && x.length <= 10 && x.every(namespace) && new Set(x).size === x.length;
const reportKeys = ['altered','unknown','repairable','first_line','unused','missing_repeats'];
const report = x => fields(x,reportKeys) && reportKeys.every(k => count(x[k]));
const errors = { INVALID_REQUEST:422, TOKEN_MAP_NOT_FOUND:404, EXPORT_UNAVAILABLE:404,
  EXPORT_TOO_LARGE:413, INVALID_REPLY:409, TOKEN_EDIT_CONFLICT:409, MANUAL_TOKEN_OVERLAP:400, INVALID_TOKEN_RANGE:400 };

const uuid = x => str(x) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
const fields = (obj, names) => obj && Object.getPrototypeOf(obj) === Object.prototype &&
  Object.keys(obj).length === names.length && names.every(k => Object.hasOwn(obj, k));
const text = (s, max) => {
  if (!str(s) || !s.length || s.length > 2 * max) return false;
  if (s.length <= max) return true;
  let n = 0;
  for (const point of s) if (++n > max) return false;
  return true;
};

// Check the only variable collections and bound each string before JSON encoding.
// A valid Unicode scalar costs at most six bytes in JSON, including escapes.
function validInput(op, data) {
  if (op === 'health') return fields(data, []);
  if (op === 'scan') {
    const cfg = data?.presidio_config;
    return (fields(data, ['text']) || (fields(data, ['text','presidio_config']) &&
      (cfg == null || fields(cfg, []) || (fields(cfg, ['entities']) && Array.isArray(cfg.entities) &&
        cfg.entities.length <= 128 && cfg.entities.every(e => text(e, 128)))))) && text(data.text, 1000000);
  }
  if (!uuid(data?.token_map_id)) return false;
  const has = (...keys) => fields(data, ['token_map_id', ...keys]);
  switch (op) {
    case 'status': case 'discard': case 'retained': return has();
    case 'manual': return has('start','end','entity_type','text_to_tokenize') &&
      count(data.start) && count(data.end) && data.start < data.end && data.end <= 1000000 &&
      text(data.entity_type, 64) && text(data.text_to_tokenize, 1000000);
    case 'revert': return has('token') && text(data.token, 128);
    case 'prepare': return has('revision') && count(data.revision) && data.revision > 0;
    case 'restore': return has('namespace','text') && namespace(data.namespace) && text(data.text, 3000000);
    case 'confirm': {
      if (!has('updates') || !Array.isArray(data.updates) || !data.updates.length || data.updates.length > 100000) return false;
      let remaining = CAP - 256;
      for (const u of data.updates) {
        if (!fields(u, ['token','entity_type','original_value']) || !text(u.token,128) ||
            !text(u.entity_type,64) || !text(u.original_value,1000000)) return false;
        remaining -= 64 + 6 * (u.token.length + u.entity_type.length + u.original_value.length);
        if (remaining < 0) return false;
      }
      return true;
    }
    default: return false;
  }
}

function valid(op, input, status, data) {
  if (!data || typeof data !== 'object') return false;
  if (status !== 200) return op !== 'health' && Number.isInteger(status) && str(data.code) &&
    (fields(data,['code']) || fields(data,['code','details'])) &&
    Object.hasOwn(errors, data.code) && errors[data.code] === status &&
    (data.details == null || (data.code === 'INVALID_REPLY' && report(data.details)));
  switch (op) {
    case 'health': return fields(data,['status']) && data.status === 'healthy';
    case 'status': return fields(data,['revision','expires_in_ms','retained']) &&
      count(data.revision) && data.revision > 0 && count(data.expires_in_ms) && retained(data.retained);
    case 'discard': case 'confirm': return !Array.isArray(data) && !Object.keys(data).length;
    case 'scan': case 'manual': case 'revert':
      return fields(data, ['revision','sanitized_text','token_map_id','tokens','processing_time_ms','additional_occurrences']) &&
        (data.additional_occurrences === null || count(data.additional_occurrences)) &&
        count(data.revision) && data.revision > 0 && str(data.sanitized_text) &&
        Number.isFinite(data.processing_time_ms) && str(data.token_map_id) &&
        uuid(data.token_map_id) &&
        (op === 'scan' ? data.revision === 1 : data.token_map_id === input.token_map_id) &&
        Array.isArray(data.tokens) && data.tokens.every(t =>
          fields(t,['start','end','score','entity_type','original_value','token']) && count(t.start) && count(t.end) &&
          t.end > t.start && str(t.original_value) && str(t.token) && str(t.entity_type) && Number.isFinite(t.score));
    case 'prepare': return fields(data,['revision','namespace','payload','retained','limit']) &&
      data.revision === input.revision && count(data.revision) &&
      namespace(data.namespace) && str(data.payload) && data.limit === 10 &&
      retained(data.retained) && data.retained.includes(data.namespace);
    case 'retained': return retained(data);
    case 'restore': return fields(data,['report','replacements','detokenized_text','processing_time_ms']) &&
      report(data.report) && !data.report.altered && !data.report.unknown &&
      count(data.replacements) && str(data.detokenized_text) && Number.isFinite(data.processing_time_ms);
    default: return false;
  }
}

function launchBackend(child, onLoss = () => {}) {
  const generation = randomBytes(16).toString('hex');
  let sequence = 0, stopped = false, pending;
  let header = true, buffer = Buffer.alloc(4), used = 0;
  function stop(intentional = false) {
    if (stopped) return;
    stopped = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.resolve(null);
      pending = null;
    }
    buffer = null;
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (intentional !== true) onLoss();
  }
  for (const stream of [child, child.stdin, child.stdout]) stream.on('error', stop);
  child.once('exit', stop);
  child.stdout.once('close', stop);
  child.stdout.once('end', stop);
  child.stdout.on('data', chunk => {
    if (!pending || stopped) return stop();
    let offset = 0;
    while (offset < chunk.length) {
      const n = chunk.copy(buffer, used, offset);
      offset += n;
      used += n;
      if (used < buffer.length) return;
      if (header) {
        const size = buffer.readUInt32BE();
        if (!size || size > CAP) return stop();
        buffer = Buffer.alloc(size);
        header = false;
        used = 0;
        continue;
      }
      if (offset !== chunk.length) return stop();
      try {
        const frame = JSON.parse(new TextDecoder('utf8', {fatal:true, ignoreBOM:true}).decode(buffer));
        if (!Array.isArray(frame) || frame.length !== 6) return stop();
        const [protocol, epoch, seq, op, status, data] = frame;
        if (protocol !== 'RF2' || epoch !== generation || seq !== sequence || op !== pending.op ||
            !valid(op, pending.input, status, data)) return stop();
        header = true;
        buffer = Buffer.alloc(4);
        used = 0;
        clearTimeout(pending.timer);
        pending.resolve({status, data});
        pending = null;
      } catch { stop(); }
    }
  });
  async function call(op, input) {
    if (stopped || pending) return null;
    if (!validInput(op, input)) return {status:422, data:{code:'INVALID_REQUEST'}};
    try {
      const body = Buffer.from(JSON.stringify(['RF2', generation, sequence+1, op, input]));
      if (body.length > CAP) return null;
      const prefix = Buffer.alloc(4);
      prefix.writeUInt32BE(body.length);
      return await new Promise(resolve => {
        sequence++;
        pending = {op, input, resolve, timer:setTimeout(stop, op === 'retained' ? 5000 : 90000)};
        child.stdin.write(prefix);
        child.stdin.write(body);
      });
    } catch { stop(); return null; }
  }
  return {stop: () => stop(true), call, ready:call('health', {}).then(r => r?.status === 200 && !stopped)};
}
module.exports = {launchBackend, operations, CAP, validInput};
