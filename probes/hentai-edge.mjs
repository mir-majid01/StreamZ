const UA='Mozilla/5.0 (Linux; Android 16; Infinix X6876) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
const getHash=async(id)=>{
  const er=await fetch(`https://www.eporner.com/embed/${id}/`,{headers:{'User-Agent':UA}});
  const html=await er.text();
  const vid=html.match(/EP\.video\.player\.vid\s*=\s*['"]([^'"]+)['"]/i)?.[1];
  const hash=html.match(/EP\.video\.player\.hash['"]?\s*[:=]\s*['"]([0-9a-f]{16,40})['"]/i)?.[1];
  return {erStatus:er.status,bytes:html.length,vid,hash};
};
const xhr=async(id,hash)=>{
  const H=BigInt('0x'+hash).toString(36);
  const xr=await fetch(`https://www.eporner.com/xhr/video/${id}?hash=${H}&domain=www.eporner.com&fallback=false&embed=true&supportedFormats=hls,mp4`,{headers:{'User-Agent':UA,Referer:`https://www.eporner.com/embed/${id}/`,Accept:'application/json'}});
  const p=await xr.json().catch(()=>null);
  return {status:xr.status,p};
};
// Case 1: normal video — dump code/message/netblock/fallback
let a=await getHash('FE4iy7YbZek');
let r=await xhr('FE4iy7YbZek',a.hash);
console.log('NORMAL:',JSON.stringify({code:r.p?.code,message:r.p?.message,netblock:r.p?.netblock,fallback:r.p?.fallback,available:r.p?.available,vid:r.p?.vid,dur:r.p?.duration}));
// Case 2: garbage id
let g=await getHash('zzzzzzzzzzz');
console.log('GARBAGE embed:',JSON.stringify(g));
if(g.hash){let gr=await xhr('zzzzzzzzzzz',g.hash);console.log('GARBAGE xhr:',JSON.stringify({status:gr.status,code:gr.p?.code,message:gr.p?.message,vid:gr.p?.vid,available:gr.p?.available,dur:gr.p?.duration,srcs:Object.keys(gr.p?.sources?.mp4||{})}));}
// Case 3: reuse hash from video A but ask for id B (stale-cache style mismatch)
let b=await getHash('NVOqSmhJzed');
let m=await xhr('NVOqSmhJzed',a.hash);
console.log('CROSS-HASH xhr:',JSON.stringify({status:m.status,code:m.p?.code,message:m.p?.message?.slice(0,60),vid:m.p?.vid,available:m.p?.available,dur:m.p?.duration}));
// Case 4: removed video? try an obviously old id pattern from search page 40
const s=await fetch('https://www.eporner.com/api/v2/video/search/?query=hentai&per_page=3&page=40&thumbsize=big&order=latest&gay=0&lq=0&format=json',{headers:{'User-Agent':UA,Accept:'application/json'}});
const sd=await s.json();
for(const v of (sd.videos||[]).slice(0,2)){
  let h=await getHash(v.id);
  if(!h.hash){console.log('OLD',v.id,'no hash, embed bytes',h.bytes);continue}
  let rr=await xhr(v.id,h.hash);
  console.log('OLD',v.id,'card dur',v.length_sec,'->',JSON.stringify({code:rr.p?.code,message:rr.p?.message?.slice(0,50),vid:rr.p?.vid,available:rr.p?.available,dur:rr.p?.duration}));
}
