// The one inline script of an app frame (see sandbox.js frameDoc). It is a CONSTANT, kept in its own file
// because two sides need the exact same text: the shell puts it in the frame, and the web server (serve.mjs)
// puts its SHA-256 in the page's Content-Security-Policy. The frame's document is `srcdoc`, which inherits the
// shell page's policy — so instead of allowing every inline script ('unsafe-inline'), the policy allows this
// one. Change a character here and the hash follows; nothing else may be inlined.
export const FRAME_BOOT = `(function(){
  for (var k of ['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','RTCDataChannel']) {
    try { Object.defineProperty(window, k, { value: undefined, writable: false, configurable: false }); } catch (e) { /* already locked down, or absent in this browser */ }
  }
  var sink = null;
  window.addEventListener('message', function(e){
    if (e.source !== window.parent) return;
    var d = e.data || {};
    if (d.type === 'load') { boot(d); }
    else if (sink) { sink(d); }
  });
  async function boot(d){
    try {
      var url = URL.createObjectURL(new Blob([d.sdkSource], { type: 'text/javascript' }));
      var mod = await import(url);
      sink = await mod.start(d, function(m, t){ window.parent.postMessage(m, '*', t || []); });
    } catch (err) {
      window.parent.postMessage({ type: 'launch-error', message: String((err && err.stack) || err) }, '*');
    }
  }
  window.parent.postMessage({ type: 'ready' }, '*');
})();
`;
