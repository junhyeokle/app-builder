// Stall detection for a streamed answer, shared by the providers.
//   eventMs     no stream event of any kind (a keep-alive ping counts) for this long
//   progressMs  no new output (text, or a higher output-token count) for this long
// The check runs on an unref'd interval, so it never holds the process open.
// onStall(reason) is called once; the provider aborts its request there.
function createWatchdog({ eventMs, progressMs, onStall }) {
  let lastEvent = Date.now();
  let lastProgress = lastEvent;
  let fired = false;
  const tick = Math.max(5, Math.min(5000, Math.floor(Math.min(eventMs, progressMs) / 4)));
  const timer = setInterval(() => {
    if (fired) return;
    const now = Date.now();
    let reason = null;
    if (now - lastEvent >= eventMs) reason = `no stream event for ${((now - lastEvent) / 1000).toFixed(1)}s`;
    else if (now - lastProgress >= progressMs) reason = `no new output for ${((now - lastProgress) / 1000).toFixed(1)}s`;
    if (reason) {
      fired = true;
      onStall(reason);
    }
  }, tick);
  timer.unref?.();
  return {
    event() {
      lastEvent = Date.now();
    },
    progress() {
      lastEvent = lastProgress = Date.now();
    },
    stop() {
      clearInterval(timer);
    },
  };
}

// An abort controller that also aborts when `outer` does; detach() removes the listener.
function chainedController(outer) {
  const controller = new AbortController();
  let detach = () => {};
  if (outer) {
    if (outer.aborted) controller.abort(outer.reason);
    else {
      const onAbort = () => controller.abort(outer.reason);
      outer.addEventListener('abort', onAbort, { once: true });
      detach = () => outer.removeEventListener('abort', onAbort);
    }
  }
  return { controller, detach };
}

module.exports = { createWatchdog, chainedController };
