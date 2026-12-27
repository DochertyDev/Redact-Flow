// One private stdout pipe per child. Never forward its contents to logs.
function launchBackend(child, timeout = 30000) {
  let session = null;
  let stopped = false;
  let buffer = '';
  let timer;
  let rejectStartup;

  function stop() {
    if (stopped) return;
    stopped = true;
    session = null;
    clearTimeout(timer);
    rejectStartup(new Error('Backend unavailable'));
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
  }

  const ready = new Promise((resolve, reject) => {
    rejectStartup = reject;
    timer = setTimeout(stop, timeout);
    child.on('error', stop);
    child.once('exit', stop);
    child.stdout.on('error', stop);
    child.stdout.once('close', stop);
    child.stdout.on('data', chunk => {
      if (stopped) return;
      if (session || buffer.length + chunk.length > 80) return stop();
      buffer += chunk.toString('latin1');
      if (!buffer.includes('\n')) return;
      const match = /^RF1 ([1-9]\d{0,4}) ([a-f0-9]{64})\r?\n$/.exec(buffer);
      if (!match || Number(match[1]) > 65535) return stop();
      buffer = '';
      session = { port: Number(match[1]), token: match[2] };
      clearTimeout(timer);
      resolve();
    });
  });
  return { ready, stop, current: () => session };
}

module.exports = { launchBackend };
