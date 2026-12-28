// Bayside multiplayer server. Keeps a list of player-made servers ("rooms") and passes messages between the people in each one.
// Nothing is written to disk and no personal data is kept: a room only lives while somebody is in it.
const http=require('http'),{WebSocketServer}=require('ws'),crypto=require('crypto');
const PORT=process.env.PORT||10000,MAXROOMS=80,MAXCONN=300,PERIP=10,VER=3,OLD=1;
const rooms=new Map(),conns=new Set(),ips=new Map();
const clean=(s,n)=>String(s??'').normalize('NFKC').replace(/[\p{C}\p{Zl}\p{Zp}<>]/gu,'').replace(/\s+/g,' ').trim().slice(0,n);
const code=()=>{const A='ABCDEFGHJKMNPQRSTUVWXYZ23456789';let s;do{s='';for(const b of crypto.randomBytes(5))s+=A[b%A.length]}while(rooms.has(s));return s};
const pub=r=>({id:r.id,name:r.name,n:r.p.size,max:r.max,priv:!!r.key,lock:r.lock,owner:r.p.get(r.owner)?.name||''});
// people only see servers that run the same version of the game, because the map changes between versions
const list=v=>[...rooms.values()].filter(r=>!r.hidden&&r.p.size&&(!v||r.v===v)).sort((a,b)=>b.p.size-a.p.size).slice(0,60).map(pub);
const srv=http.createServer((q,s)=>{const H={'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'};const u=(q.url||'/').split('?')[0];
  if(u==='/health'){s.writeHead(200,{...H,'Content-Type':'text/plain'});return s.end('ok')}
  if(u==='/servers'){s.writeHead(200,{...H,'Content-Type':'application/json'});return s.end(JSON.stringify({v:VER,players:[...rooms.values()].reduce((a,r)=>a+r.p.size,0),rooms:list()}))}
  s.writeHead(200,{...H,'Content-Type':'text/html; charset=utf-8'});s.end('<!doctype html><meta name=viewport content="width=device-width"><title>Bayside server</title><body style="font:18px system-ui;background:#0d1318;color:#fff;padding:12vh 8vw"><h1>Bayside multiplayer</h1><p>The server is awake. Games running: '+rooms.size+'</p>')});
const wss=new WebSocketServer({server:srv,maxPayload:16384,perMessageDeflate:false});
const send=(c,o)=>{if(c.ws.readyState===1&&c.ws.bufferedAmount<1e6)c.ws.send(JSON.stringify(o))};
const all=(r,o,x)=>{const m=JSON.stringify(o);for(const c of r.p.values())if(c!==x&&c.ws.readyState===1)c.ws.send(m)};
const card=c=>({s:c.slot,name:c.name,char:c.char,mob:c.mob,mute:c.mute});
/** one player's computer runs the traffic and trains for everybody: the owner if possible, never a phone when a computer is there */
function pickHost(r){let b=null,bs=-1;for(const c of r.p.values()){const v=(c.away?0:4)+(c.mob?0:2)+(c.slot===r.owner?1:0);if(v>bs){bs=v;b=c}}const h=b?b.slot:-1;if(h!==r.host){r.host=h;all(r,{t:'host',s:h})}}
function leave(c,why){const r=c.room;if(!r)return;c.room=null;r.p.delete(c.slot);all(r,{t:'p-',s:c.slot,name:c.name,why});for(const[k,o]of r.obj)if(o.by===c.slot)o.by=-1;
  if(r.owner===c.slot){const n=[...r.p.values()].sort((a,b)=>a.at-b.at)[0];if(n){r.owner=n.slot;all(r,{t:'owner',s:n.slot,name:n.name})}}
  if(r.p.size)pickHost(r);else{clearTimeout(r.kill);r.kill=setTimeout(()=>{if(!r.p.size)rooms.delete(r.id)},90e3)}}
function join(c,r){leave(c);clearTimeout(r.kill);let s=0;while(r.p.has(s))s++;c.slot=s;c.room=r;c.at=Date.now();c.mute=false;r.p.set(s,c);
  if(c.key&&c.key===r.ownerKey&&r.owner!==s){r.owner=s;all(r,{t:'owner',s,name:c.name},c)}if(!r.p.has(r.owner))r.owner=s;
  send(c,{t:'joined',room:pub(r),id:r.id,you:s,owner:r.owner,host:r.host,players:[...r.p.values()].map(card),world:r.world,objs:[...r.obj.values()].map(o=>o.d),props:r.props,set:r.set});all(r,{t:'p+',p:card(c)},c);pickHost(r)}
const ADMIN={
  kick:(r,c,m)=>{const v=r.p.get(m.s);if(v&&v!==c){send(v,{t:'out',why:'The server owner removed you.'});if(m.ban&&v.key)r.ban.add(v.key);leave(v,'kick')}},
  mute:(r,c,m)=>{const v=r.p.get(m.s);if(v&&v!==c){v.mute=!!m.on;all(r,{t:'mute',s:v.slot,on:v.mute})}},
  owner:(r,c,m)=>{const v=r.p.get(m.s);if(v&&v!==c){r.owner=v.slot;r.ownerKey=v.key;all(r,{t:'owner',s:v.slot,name:v.name});pickHost(r)}},
  lock:(r,c,m)=>{r.lock=!!m.on;all(r,{t:'set',lock:r.lock})},
  world:(r,c,m)=>{const w=r.world;if(Number.isFinite(m.hour))w.hour=((m.hour%24)+24)%24;if(typeof m.rain==='boolean')w.rain=m.rain;if(typeof m.stop==='boolean')w.stop=m.stop;if(typeof m.guns==='boolean')w.guns=m.guns;if(['none','light','normal','busy'].includes(m.traffic))w.traffic=m.traffic;all(r,{t:'world',w,jump:Number.isFinite(m.hour)})},
  bring:(r,c,m)=>{const o={t:'bring',s:c.slot,x:+m.x||0,y:+m.y||0,z:+m.z||0};if(m.s===-1)all(r,o,c);else{const v=r.p.get(m.s);if(v)send(v,o)}},
  say:(r,c,m)=>{const x=clean(m.m,120);if(x)all(r,{t:'say',m:x})},
  tidy:r=>{r.obj.clear();r.props=[];all(r,{t:'tidy'})},
  close:r=>{for(const v of[...r.p.values()]){send(v,{t:'out',why:'The server was closed by its owner.'});leave(v)}rooms.delete(r.id)}};
const ACTS=new Set(['hurt','rag','ko','sw','shot','rpg','boom','blow','car','chit']);
const MSG={
  hi(c,m){c.name=clean(m.name,16)||'Player';c.char=/^[MF]\d\d$/.test(m.char)?m.char:'M17';c.mob=!!m.mob;c.key=/^[a-z0-9]{12,40}$/.test(m.key)?m.key:'';c.v=m.v|0;c.ok=c.v>=OLD&&c.v<=VER;send(c,{t:'welcome',v:VER,ok:c.ok,rooms:list(c.v)});if(c.room)all(c.room,{t:'p~',p:card(c)})},
  list(c){send(c,{t:'list',rooms:list(c.v)})},
  create(c,m){if(!c.ok)return send(c,{t:'err',m:'Your game is too old for this server. Get the newest version from the website.'});if(rooms.size>=MAXROOMS)return send(c,{t:'err',m:'Too many servers are running right now. Try again in a bit.'});
    const r={id:code(),v:c.v,name:clean(m.name,28)||c.name+"'s server",max:Math.min(12,Math.max(2,m.max|0||8)),key:clean(m.key,20),hidden:!!m.hidden,lock:false,owner:0,ownerKey:c.key,host:-1,p:new Map(),obj:new Map(),props:[],ban:new Set(),set:{},world:{hour:Number.isFinite(m.hour)?m.hour:17.15,rain:!!m.rain,stop:false,traffic:'normal',guns:true},last:null};rooms.set(r.id,r);join(c,r)},
  join(c,m){const r=rooms.get(clean(m.id,8).toUpperCase());if(!r)return send(c,{t:'err',m:'That server is not there any more.'});if(!c.ok)return send(c,{t:'err',m:'Your game is too old for this server. Get the newest version from the website.'});if(r.v!==c.v)return send(c,{t:'err',m:r.v>c.v?'This server uses a newer version of the game. Get it from the website.':'This server uses an older version of the game. Ask its owner to update.'});const own=c.key&&c.key===r.ownerKey;if(r.ban.has(c.key))return send(c,{t:'err',m:'You can not join this server.'});if(r.lock&&!own)return send(c,{t:'err',m:'The owner has locked this server.'});if(r.p.size>=r.max)return send(c,{t:'err',m:'This server is full.'});if(r.key&&!own&&clean(m.key,20)!==r.key)return send(c,{t:'code',id:r.id,name:r.name,bad:!!m.key});join(c,r)},
  leave(c){leave(c);send(c,{t:'left'});send(c,{t:'list',rooms:list(c.v)})},
  chat(c,m){const r=c.room;if(!r||c.mute)return;const x=clean(m.m,140);if(!x)return;const n=Date.now();c.ch=(c.ch||[]).filter(t=>n-t<8000);if(c.ch.length>5)return;c.ch.push(n);all(r,{t:'chat',s:c.slot,m:x})},
  admin(c,m){const r=c.room;if(r&&r.owner===c.slot&&Object.hasOwn(ADMIN,m.a))ADMIN[m.a](r,c,m)},
  away(c,m){c.away=!!m.on;if(c.room)pickHost(c.room)},
  // a parked or crashed car that has stopped moving: remembered for people who join later
  rest(c,m){const r=c.room,d=m.d;if(!r||!Array.isArray(d)||d.length!==12||!d.every(v=>Number.isFinite(v)))return;const o=r.obj.get(d[0]);if(o&&o.by!==c.slot&&o.by!==-1&&Date.now()-o.at<1200)return;if(r.obj.size>400&&!o)return;r.obj.set(d[0],{d,by:c.slot,at:Date.now()});all(r,{t:'rest',s:c.slot,d},c)},
  gone(c,m){const r=c.room;if(!r||!Number.isInteger(m.n))return;r.obj.delete(m.n);all(r,{t:'gone',s:c.slot,n:m.n},c)},
  prop(c,m){const r=c.room;if(!r||typeof m.k!=='string'||m.k.length>12||!Number.isInteger(m.i))return;if(r.props.length<400)r.props.push([m.k,m.i]);all(r,{t:'prop',s:c.slot,k:m.k,i:m.i,v:Array.isArray(m.v)?m.v.slice(0,2).map(Number):[0,0]},c)},
  // punches, shots, dents, explosions: passed on to everybody else, small and only the known kinds
  act(c,m){const r=c.room;if(!r||!ACTS.has(m.k))return;const o={t:'act',s:c.slot,k:m.k};for(const k of['to','d','v','w','l','p','q','n','h','b','x','e','by']){const v=m[k];if(v===undefined)continue;if(typeof v==='number'){if(Number.isFinite(v))o[k]=v}else if(typeof v==='string')o[k]=v.slice(0,8);else if(Array.isArray(v)&&v.length<=64&&v.every(n=>typeof n==='number'&&Number.isFinite(n)))o[k]=v}all(r,o,c)},
  fun(c,m){const r=c.room;if(r&&typeof m.k==='string'&&m.k.length<12)all(r,{t:'fun',s:c.slot,k:m.k,x:+m.x||0},c)}};
wss.on('connection',(ws,q)=>{const ip=String(q.headers['x-forwarded-for']||q.socket.remoteAddress||'').split(',')[0].trim();if(conns.size>=MAXCONN||(ips.get(ip)||0)>=PERIP)return ws.close(1013,'busy');ips.set(ip,(ips.get(ip)||0)+1);
  const c={ws,name:'Player',char:'M17',slot:0,room:null,ok:false,alive:true,tok:200,tt:Date.now()};conns.add(c);ws.on('pong',()=>c.alive=true);ws.on('error',()=>{});
  ws.on('message',(b,bin)=>{const n=Date.now();c.tok=Math.min(220,c.tok+(n-c.tt)*.11);c.tt=n;if(--c.tok<0){if(c.tok<-400)ws.terminate();return}
    if(bin){const r=c.room;if(!r||b.length<2||b.length>4096)return;const k=b[0];if(k<1||k>3||(k===3&&r.host!==c.slot))return;const o=Buffer.allocUnsafe(b.length+1);o[0]=c.slot;b.copy(o,1);for(const v of r.p.values())if(v!==c&&v.ws.readyState===1&&v.ws.bufferedAmount<65536)v.ws.send(o);return}
    let m;try{m=JSON.parse(b.toString())}catch(e){return}if(m&&typeof m.t==='string'&&Object.hasOwn(MSG,m.t))try{MSG[m.t](c,m)}catch(e){console.error('msg',m.t,e.message)}});
  ws.on('close',()=>{leave(c);conns.delete(c);const k=(ips.get(ip)||1)-1;k>0?ips.set(ip,k):ips.delete(ip)})});
setInterval(()=>{for(const c of conns){if(!c.alive){c.ws.terminate();continue}c.alive=false;try{c.ws.ping()}catch(e){}}},25e3);
// the world clock moves on by itself so people who join late see the right time
setInterval(()=>{for(const r of rooms.values())if(!r.world.stop)r.world.hour=(r.world.hour+1/75)%24},1000);
srv.listen(PORT,()=>console.log('Bayside server on '+PORT));
