const $ = (id) => document.getElementById(id);
const log = (msg) => { $('log').textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2); };

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function payload() {
  return {
    library: $('library').value.trim(),
    product: $('product').value.trim(),
    title: $('title').value.trim() || '自动剪辑成片',
    script: $('script').value.trim(),
    duration: Number($('duration').value || 20),
    ratio: $('ratio').value,
    style: $('style').value,
    highlight: $('highlight').value.trim(),
    footer: $('footer').value.trim(),
    output: $('output').value.trim() || undefined,
  };
}

$('btnIndex').onclick = async () => {
  try {
    log('建索引中…');
    log(await post('/api/index', { library: $('library').value.trim() }));
  } catch (e) { log(String(e.message || e)); }
};

$('btnRun').onclick = async () => {
  try {
    log('拆镜 + FFmpeg concat 渲染中，请稍候…');
    log(await post('/api/run', payload()));
  } catch (e) { log(String(e.message || e)); }
};
