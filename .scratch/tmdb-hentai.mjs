const key=process.env.EXPO_PUBLIC_TMDB_API_KEY;
if(!key){console.log('NO TMDB KEY in env');process.exit(0)}
const q=new URLSearchParams({with_genres:'16',with_original_language:'ja|ko',sort_by:'popularity.desc',page:'1',include_adult:'true',with_keywords:'198385'});
const r=await fetch(`https://api.themoviedb.org/3/discover/movie?${q}&api_key=${key}`,{headers:{Accept:'application/json'}});
const d=await r.json();
console.log('status',r.status,'results',d.results?.length);
for(const m of (d.results||[]).slice(0,12)) console.log('-',m.id,'|',m.title,'|',m.original_title,'|',m.release_date);
