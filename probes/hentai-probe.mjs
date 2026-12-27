const UA='Mozilla/5.0 (Linux; Android 16; Infinix X6876) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
const api='https://www.eporner.com/api/v2/video/search/?query=hentai&per_page=6&page=1&thumbsize=big&order=top-weekly&gay=0&lq=0&format=json';
const r=await fetch(api,{headers:{'User-Agent':UA,Accept:'application/json'}});
const data=await r.json();
console.log('search status',r.status,'videos',data.videos?.length);
for(const v of (data.videos||[]).slice(0,3)){
  console.log('\n=== CARD',v.id,'|',v.title,'| len',v.length_sec);
  const embed=`https://www.eporner.com/embed/${v.id}/`;
  const er=await fetch(embed,{headers:{'User-Agent':UA}});
  const html=await er.text();
  console.log('embed',er.status,'bytes',html.length);
  const vid=html.match(/EP\.video\.player\.vid\s*=\s*['"]([^'"]+)['"]/i)?.[1];
  const hashes=[...html.matchAll(/EP\.video\.player\.hash['"]?\s*[:=]\s*['"]([0-9a-f]{16,40})['"]/gi)].map(m=>m[1]);
  const anyHash=[...html.matchAll(/['"]([0-9a-f]{32})['"]/gi)].map(m=>m[1]);
  console.log('vid=',vid,'| player-hash=',hashes.length,'| 32-hex-in-page=',anyHash.length);
  let hash=hashes[0]||anyHash[0];
  console.log('chosen hash',hash);
  if(!hash){continue}
  const H=BigInt('0x'+hash).toString(36);
  const xhr=`https://www.eporner.com/xhr/video/${v.id}?hash=${H}&domain=www.eporner.com&fallback=false&embed=true&supportedFormats=hls,mp4`;
  const xr=await fetch(xhr,{headers:{'User-Agent':UA,Referer:embed,Accept:'application/json'}});
  console.log('xhr',xr.status);
  if(!xr.ok){console.log((await xr.text()).slice(0,200));continue}
  const p=await xr.json();
  console.log('payload keys:',Object.keys(p).join(','));
  console.log('id-ish:',JSON.stringify({id:p.id,vid:p.vid,video_id:p.video_id,duration:p.duration,title:p.title}));
  console.log('mp4',Object.keys(p.sources?.mp4||{}).slice(0,3),'hls',Object.keys(p.sources?.hls||{}).length);
}
