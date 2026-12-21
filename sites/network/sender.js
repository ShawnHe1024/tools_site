async function fetchResponse({ url, method, headers, body }, signal) {
  const start = performance.now();
  const response = await fetch(url, {
    method, headers, body, signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    cache: 'no-store', redirect: 'error'
  });
  // Stop reading at the preview limit, including for responses without Content-Length.
  const limit = 1024 * 1024;
  const decoder = new TextDecoder();
  let text = '', size = 0, truncated = false;
  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = value.subarray(0, limit - size);
      text += decoder.decode(bytes, { stream: true });
      size += bytes.length;
      if (bytes.length < value.length) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
    text += decoder.decode();
  }
  const responseHeaders = Array.from(response.headers, ([key, value]) => key + ': ' + value).join('\n');
  const ms = Math.round(performance.now() - start);
  return { ms, status: response.status, statusText: response.statusText, headers: responseHeaders, text, size, truncated };
}

// The sandbox has an opaque origin. Only a fresh port is offered to the parent.
// Requests and responses travel exclusively on that port.
if (self !== parent && self.origin === 'null') {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = async ({ data }) => {
    try {
      port1.postMessage({ response: await fetchResponse(data) });
    } catch (error) {
      port1.postMessage({ error: error.message });
    }
  };
  parent.postMessage('http-ready', '*', [port2]);
}
