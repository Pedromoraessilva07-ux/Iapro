const SYMBOLS = ['BTC','ETH','SOL','XRP','DOGE','BNB','ADA','AVAX','LINK','LTC'].map(x => `${x}-USDT-SWAP`);
const OKX = 'https://www.okx.com/api/v5/market/candles';
const CORS = { 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Methods':'GET,OPTIONS', 'Access-Control-Allow-Headers':'Content-Type', 'Content-Type':'application/json; charset=utf-8' };
const json = (data, status=200) => new Response(JSON.stringify(data), {status, headers:CORS});

async function candles(instId, bar) {
  const u = new URL(OKX); u.searchParams.set('instId', instId); u.searchParams.set('bar', bar); u.searchParams.set('limit', '100');
  const r = await fetch(u, {headers:{'Accept':'application/json'}, cf:{cacheTtl:0}});
  if (!r.ok) throw new Error(`OKX HTTP ${r.status} ${instId} ${bar}`);
  const j = await r.json();
  if (j.code !== '0' || !Array.isArray(j.data)) throw new Error(j.msg || `OKX response ${instId} ${bar}`);
  return j.data.map(c=>c.map(Number)).filter(c=>c.length>=9).sort((a,b)=>a[0]-b[0]).filter(c=>c[8]===1);
}
function ema(values, n) { const k=2/(n+1); let v=values[0]; for(let i=1;i<values.length;i++) v=values[i]*k+v*(1-k); return v; }
function rsi(v,n=14) { if(v.length<n+1)return NaN; let g=0,l=0; for(let i=v.length-n;i<v.length;i++){const d=v[i]-v[i-1]; if(d>0)g+=d; else l-=d;} const ag=g/n,al=l/n; if(!al)return ag?100:50; return 100-100/(1+ag/al); }
function atr(cs,n=14) { if(cs.length<n+1)return NaN; const tr=[]; for(let i=1;i<cs.length;i++){const h=cs[i][2],lo=cs[i][3],pc=cs[i-1][4];tr.push(Math.max(h-lo,Math.abs(h-pc),Math.abs(lo-pc)));} return tr.slice(-n).reduce((a,b)=>a+b,0)/n; }
function snap(cs) { if(!cs || cs.length<30)return null; const cl=cs.map(c=>c[4]); return {cs,close:cl.at(-1),e9:ema(cl.slice(-60),9),e21:ema(cl.slice(-80),21),rsi:rsi(cl),atr:atr(cs)}; }
function bias(s) { if(!s)return 'NEUTRO'; if(s.e9>s.e21&&s.close>s.e9&&s.rsi>=50&&s.rsi<72)return 'LONG'; if(s.e9<s.e21&&s.close<s.e9&&s.rsi<=50&&s.rsi>28)return 'SHORT'; return 'NEUTRO'; }
async function monitorSymbol(env, instId) {
  const [c5,c15,c1h,c4h] = await Promise.all([candles(instId,'5m'),candles(instId,'15m'),candles(instId,'1H'),candles(instId,'4H')]);
  const a5=snap(c5),a15=snap(c15),a1=snap(c1h),a4=snap(c4h);
  if(!a5||!a15||!a1||!a4||!Number.isFinite(a15.atr)) return {ok:false,created:0,closed:0};
  let created=0, closed=0;
  const open = await env.DB.prepare("SELECT uid,side,trigger_ts,tp,sl,status FROM signals WHERE inst_id=? AND status='OPEN'").bind(instId).all();
  for(const s of (open.results||[])) {
    for(const c of c5.filter(x=>x[0]>s.trigger_ts)) {
      const hitTP=s.side==='LONG'?c[2]>=s.tp:c[3]<=s.tp;
      const hitSL=s.side==='LONG'?c[3]<=s.sl:c[2]>=s.sl;
      if(!hitTP&&!hitSL) continue;
      const status=hitTP&&hitSL?'INCONCLUSIVE':hitTP?'GREEN':'LOSS';
      const exit=status==='GREEN'?s.tp:status==='LOSS'?s.sl:null;
      await env.DB.prepare('UPDATE signals SET status=?,closed_at=?,exit_price=? WHERE uid=? AND status=\'OPEN\'').bind(status,c[0],exit,s.uid).run();
      closed++; break;
    }
  }
  const b5=bias(a5),b15=bias(a15),b1=bias(a1),b4=bias(a4);
  const aligned=b5===b15&&b5!=='NEUTRO'&&b1!==(b5==='LONG'?'SHORT':'LONG')&&b4!==(b5==='LONG'?'SHORT':'LONG');
  const triggerTs=a5.cs.at(-1)[0];
  if(aligned) {
    const entry=a15.close, risk=1.5*a15.atr;
    if(entry>0&&risk>0) {
      const tp=b5==='LONG'?entry+2*risk:entry-2*risk;
      const sl=b5==='LONG'?entry-risk:entry+risk;
      const uid=`${instId}-${triggerTs}`;
      const res=await env.DB.prepare("INSERT OR IGNORE INTO signals(uid,inst_id,coin,side,trigger_ts,created_at,entry,tp,sl,status) VALUES(?,?,?,?,?,?,?,?,?,'OPEN')").bind(uid,instId,instId.split('-')[0],b5,triggerTs,Date.now(),entry,tp,sl).run();
      if(res.meta?.changes)created++;
    }
  }
  return {ok:true,created,closed};
}
async function runMonitor(env) {
  let ok=0,created=0,closed=0,errors=0;
  // Batch of five limits burst pressure on the public OKX API.
  for(let i=0;i<SYMBOLS.length;i+=5) {
    const batch=await Promise.allSettled(SYMBOLS.slice(i,i+5).map(id=>monitorSymbol(env,id)));
    for(const r of batch){if(r.status==='fulfilled'&&r.value.ok){ok++;created+=r.value.created;closed+=r.value.closed;}else errors++;}
  }
  await env.DB.prepare('INSERT INTO monitor_runs(ran_at,symbols_ok,signals_created,signals_closed,errors) VALUES(?,?,?,?,?)').bind(Date.now(),ok,created,closed,errors).run();
  return {ok,created,closed,errors};
}
async function makeWeeklyReport(env) {
  const end=Date.now(), start=end-7*24*60*60*1000;
  const q=await env.DB.prepare("SELECT SUM(CASE WHEN status='GREEN' THEN 1 ELSE 0 END) greens,SUM(CASE WHEN status='LOSS' THEN 1 ELSE 0 END) losses,SUM(CASE WHEN status='INCONCLUSIVE' THEN 1 ELSE 0 END) inconclusive,SUM(CASE WHEN status='OPEN' THEN 1 ELSE 0 END) open_count FROM signals WHERE created_at>=? AND created_at<?").bind(start,end).first();
  const g=q?.greens||0,l=q?.losses||0,inc=q?.inconclusive||0,o=q?.open_count||0,den=g+l;
  const key=new Date(end).toISOString().slice(0,10);
  await env.DB.prepare('INSERT OR REPLACE INTO weekly_reports(report_key,period_start,period_end,greens,losses,inconclusive,open_count,win_rate,generated_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(key,start,end,g,l,inc,o,den?g/den*100:null,end).run();
}
async function handleRequest(request,env) {
  if(request.method==='OPTIONS') return new Response(null,{status:204,headers:CORS});
  const u=new URL(request.url);
  if(request.method!=='GET')return json({error:'Method not allowed'},405);
  if(u.pathname==='/api/health') {
    const last=await env.DB.prepare('SELECT ran_at,symbols_ok,signals_created,signals_closed,errors FROM monitor_runs ORDER BY ran_at DESC LIMIT 1').first();
    return json({service:'Crypto IA Pro v0.9',status:'online',last_run:last||null,server_time:Date.now(),symbols:SYMBOLS});
  }
  if(u.pathname==='/api/summary') {
    const start=Date.now()-7*86400000;
    const q=await env.DB.prepare("SELECT SUM(CASE WHEN status='GREEN' AND closed_at>=? THEN 1 ELSE 0 END) greens,SUM(CASE WHEN status='LOSS' AND closed_at>=? THEN 1 ELSE 0 END) losses,SUM(CASE WHEN status='INCONCLUSIVE' AND closed_at>=? THEN 1 ELSE 0 END) inconclusive,SUM(CASE WHEN status='OPEN' THEN 1 ELSE 0 END) open_count FROM signals").bind(start,start,start).first();
    const g=q?.greens||0,l=q?.losses||0,den=g+l;
    return json({period_days:7,greens:g,losses:l,inconclusive:q?.inconclusive||0,open:q?.open_count||0,win_rate:den?g/den*100:null});
  }
  if(u.pathname==='/api/signals') {
    const limit=Math.min(200,Math.max(1,Number(u.searchParams.get('limit')||50)));
    const q=await env.DB.prepare('SELECT uid,inst_id,coin,side,trigger_ts,created_at,entry,tp,sl,status,closed_at,exit_price FROM signals ORDER BY created_at DESC LIMIT ?').bind(limit).all();
    return json({signals:q.results||[]});
  }
  if(u.pathname==='/api/weekly') {
    const q=await env.DB.prepare('SELECT * FROM weekly_reports ORDER BY period_end DESC LIMIT 1').first();
    return json({report:q||null});
  }
  return json({error:'Not found',routes:['/api/health','/api/summary','/api/signals','/api/weekly']},404);
}
export default {
  async fetch(request,env){try{return await handleRequest(request,env);}catch(e){return json({error:String(e?.message||e)},500);}},
  async scheduled(event,env,ctx){
    if(event.cron==='5 0 * * MON') ctx.waitUntil(makeWeeklyReport(env));
    else ctx.waitUntil(runMonitor(env));
  }
};
