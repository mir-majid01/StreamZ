// Live probe of the Eporner embed pipeline: does the page's hash extraction
// (the fixed code path) return the hash that belongs to THIS video, and does
// the stream endpoint then answer for it? The same requests the app makes.
const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

function hexToB36(hex) {
  if (!/^[a-f0-9]{32}$/i.test(hex)) throw new Error('bad hash');
  let out = '';
  for (let i = 0; i < 32; i += 8) out += parseInt(hex.slice(i, i + 8), 16).toString(36);
  return out;
}

(async () => {
  // 1. Search hentai, take the first two videos.
  const sRes = await fetch('https://www.eporner.com/api/v2/video/search/?query=hentai&per_page=5&page=1&thumbsize=big&order=latest&gay=0&lq=0&format=json', {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  });
  const data = await sRes.json();
  const videos = (data.videos ?? []).slice(0, 2);
  for (const v of videos) {
    const id = v.id;
    console.log('video:', id, '|', (v.title ?? '').slice(0, 60));
    // 2. Fetch its embed page — exactly what resolveAdultVideoStreams does.
    const embedUrl = `https://www.eporner.com/embed/${id}/`;
    const eRes = await fetch(embedUrl, { headers: { 'User-Agent': UA } });
    const html = await eRes.text();
    console.log('   embed page:', eRes.status, 'len:', html.length);
    // 3. All 32-hex strings on the page, with their surrounding context.
    const hashes = [];
    const re = /([a-f0-9]{32})/gi;
    let m;
    while ((m = re.exec(html))) {
      const start = Math.max(0, m.index - 40);
      hashes.push({ hash: m[1], ctx: html.slice(start, m.index + m[0].length + 10).replace(/\s+/g, ' ') });
    }
    console.log('   32-hex occurrences:', hashes.length);
    for (const h of hashes.slice(0, 6)) console.log('     -', h.hash.slice(0, 8) + '…', 'ctx:', h.ctx.slice(0, 110));
    const specific = html.match(/EP\.video\.player\.hash\s*=\s*['"]([a-f0-9]{32})['"]/i);
    console.log('   EP.video.player.hash present:', Boolean(specific), specific ? specific[1].slice(0, 8) + '…' : '');
    const generic = [...html.matchAll(/["']?hash["']?\s*[:=]\s*['"]([a-f0-9]{32})['"]/gi)].map((x) => x[1].toLowerCase());
    console.log('   generic hash matches:', generic.length, 'unique:', new Set(generic).size);
    if (specific) {
      const b36 = hexToB36(specific[1]);
      const xhrUrl = `https://www.eporner.com/xhr/video/${encodeURIComponent(id)}?hash=${encodeURIComponent(b36)}&domain=www.eporner.com&fallback=false&embed=true&supportedFormats=hls,mp4`;
      const xRes = await fetch(xhrUrl, { headers: { 'User-Agent': UA, Referer: embedUrl, Accept: 'application/json' } });
      const text = await xRes.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch {}
      console.log('   xhr:', xRes.status, 'available:', payload?.available);
      const srcUrls = [
        ...Object.values(payload?.sources?.mp4 ?? {}).map((s) => s.src ?? ''),
        ...Object.values(payload?.sources?.hls ?? {}).map((s) => s.src ?? ''),
      ].filter(Boolean);
      console.log('   stream urls:', srcUrls.length, '| first:', (srcUrls[0] ?? '').slice(0, 90));
      const idInUrl = srcUrls.some((u) => u.toLowerCase().includes(String(id).toLowerCase()));
      const hashInUrl = srcUrls.some((u) => u.toLowerCase().includes(specific[1].toLowerCase()) || u.toLowerCase().includes(b36.toLowerCase()));
      console.log('   id appears in stream url:', idInUrl, '| hash in stream url:', hashInUrl);
      const fields = payload ? Object.keys(payload).slice(0, 20) : [];
      console.log('   xhr payload keys:', fields.join(','));
    }
    console.log('');
  }
})();
