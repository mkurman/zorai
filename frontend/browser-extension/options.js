(async function () {
  const $ = (id) => document.getElementById(id);
  const labels = globalThis.ZoraiStatusText;
  const DEFAULT_PORT = 39217;

  const got = await chrome.storage.local.get(['settings']);
  const settings = got.settings || {};
  $('port').value = settings.port || DEFAULT_PORT;
  $('token').value = settings.token || '';

  function values() {
    return { port: Number($('port').value) || DEFAULT_PORT, token: $('token').value.trim() };
  }

  function show(state, text) {
    $('dot').className = 'dot ' + state;
    $('result').textContent = text;
  }

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await chrome.storage.local.set({ settings: values() });
    show('', 'Saved');
  });

  $('test').addEventListener('click', async () => {
    show('', 'Testing…');
    const res = await chrome.runtime.sendMessage(Object.assign({ type: 'test' }, values()));
    const data = (res && res.data) || { state: 'error', error: res && res.error };
    show(data.state, (labels[data.state] || data.state) + (data.error ? ' — ' + data.error : ''));
  });
})();
