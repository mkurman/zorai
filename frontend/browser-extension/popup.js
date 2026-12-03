(async function () {
  const $ = (id) => document.getElementById(id);
  const labels = globalThis.ZoraiStatusText;
  $('options').addEventListener('click', () => chrome.runtime.openOptionsPage());

  let origin = '';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = new URL(tab && tab.url ? tab.url : '');
    if (url.protocol === 'http:' || url.protocol === 'https:') origin = url.origin;
  } catch (_) {}

  const res = await chrome.runtime.sendMessage({ type: 'status', origin });
  const data = (res && res.data) || { state: (res && res.state) || 'error' };
  $('dot').className = 'dot ' + data.state;
  $('state').textContent = labels[data.state] || data.state;
  if (data.status && data.state === 'connected') {
    const lt = data.status.languageTool && data.status.languageTool.reachable ? 'LanguageTool ready' : 'LanguageTool not reachable';
    $('detail').textContent = lt + (data.status.ai ? ' · AI rewrites on' : ' · AI rewrites off');
  } else if (data.error) {
    $('detail').textContent = data.error;
  }

  const site = $('site');
  if (!data.host) {
    $('site-label').textContent = 'Not available on this page';
    return;
  }
  $('site-label').textContent = 'Enabled on ' + data.host;
  site.checked = !!data.siteEnabled;
  site.disabled = false;
  site.addEventListener('change', async () => {
    site.disabled = true;
    const r = await chrome.runtime.sendMessage({ type: 'site', host: data.host, enabled: site.checked });
    if (!r || !r.ok) site.checked = !site.checked;
    site.disabled = false;
  });
})();
