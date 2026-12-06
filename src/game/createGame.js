import { createRecordedAudio, lineId, speakerKey } from "./recordedAudio.cjs";

/** Imperative Three.js scene mounted by React. Each mount owns all resources. */
/** opts.base: the site's base path ("" at a domain root, "/Noir-Transit" on a GitHub Pages project site); every file URL is prefixed with it. */
export function createGame(root, THREE, opts={}) {
  const BASE=opts.base||"";
  const document=root.ownerDocument;
  const win=document.defaultView;
  let disposed=false, rendererResource=null, targetResource=null, audioResource=null;
  const recordings=createRecordedAudio(BASE,win,()=>audioResource?.ctx,p=>{ const a=audioResource; if(!a)return null; return p.startsWith("/audio/voice/")?a.voice:/\/(rain|wind|station|train|tenants|genHum|siren)\.mp3$/.test(p)?a.amb:a.master; });
  const renderScenes=[], timeouts=new Set(), intervals=new Set(), frames=new Set(), databases=new Set(), listeners=[];
  function listen(target,type,handler,options){ target.addEventListener(type,handler,options); listeners.push(()=>target.removeEventListener(type,handler,options)); }
  const addEventListener=(type,handler,options)=>listen(win,type,handler,options);
  function setTimeout(fn,ms){if(disposed)return 0;const id=win.setTimeout(()=>{timeouts.delete(id);if(!disposed)fn();},ms);timeouts.add(id);return id;}
  function clearTimeout(id){win.clearTimeout(id);timeouts.delete(id);}
  function setInterval(fn,ms){if(disposed)return 0;const id=win.setInterval(()=>{if(!disposed)fn();},ms);intervals.add(id);return id;}
  function clearInterval(id){win.clearInterval(id);intervals.delete(id);}
  function requestAnimationFrame(fn){if(disposed)return 0;const id=win.requestAnimationFrame(t=>{frames.delete(id);if(!disposed)fn(t);});frames.add(id);return id;}
  function requestLock(){ const canvas=root.querySelector('#c'); if(disposed||!canvas)return; try{canvas.requestPointerLock?.()?.catch?.(()=>{});}catch{} }
  function dispose(){
    if(disposed)return; disposed=true;
    timeouts.forEach(id=>win.clearTimeout(id)); intervals.forEach(id=>win.clearInterval(id)); frames.forEach(id=>win.cancelAnimationFrame(id));
    listeners.forEach(remove=>remove()); databases.forEach(db=>db.close());
    if(document.pointerLockElement===root.querySelector('#c'))document.exitPointerLock?.();
    recordings.dispose();
    if(audioResource?.ctx&&audioResource.ctx.state!=='closed')audioResource.ctx.close().catch(()=>{});
    const geometries=new Set(), materials=new Set(), textures=new Set();
    for(const scene of renderScenes)scene.traverse(o=>{if(o.geometry)geometries.add(o.geometry);if(o.material)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>materials.add(m));});
    materials.forEach(m=>{Object.values(m).forEach(v=>{if(v?.isTexture)textures.add(v);});m.dispose();});
    geometries.forEach(g=>g.dispose()); textures.forEach(t=>t.dispose()); targetResource?.dispose(); rendererResource?.dispose(); rendererResource?.forceContextLoss();
  }
  try {

/* ============================================================
   NOIR — "Transit" vertical slice (beats 6 → 8)
   Wake in 8001 → phone → corridor of doors → 8007 →
   fridge code → page numbers → dial → Piece #1 + Restock key.
   Engine rules per docs: PS2 320×240 + Bayer dither + posterize,
   three-layer lighting, texel-density texturing, wall-anchored
   props, no soft-locks.
   ============================================================ */

const $=id=>root.querySelector("#"+id);
const pendingTimers=new Set();
let timelineVersion=0;
function later(fn,ms){const id=setTimeout(()=>{pendingTimers.delete(id);fn();},ms);pendingTimers.add(id);return id;}
function clearTimeline(){timelineVersion++;pendingTimers.forEach(id=>clearTimeout(id));pendingTimers.clear();}


/* ---------------- CONFIG (all tunables in one place) ---------------- */
const CFG={
  RW:320, RH:240,                 // internal render
  eye:1.6, radius:0.3, walk:2.5, run:3.9,
  ceilFlat:2.8, ceilHall:3.0,
  fogNear:3.5, fogFar:15,
  ambient:0.62, ambientColor:0x38404e,
  torch:{intensity:1.7,angle:0.44,dist:13,decay:1.4,drain:0.55,recharge:1.6,color:0xffe9c4},
  interactRange:2.6,
  code:"976345615",
  posterize:11.0
};

/* ---------------- Settings (kept between sessions) and key bindings ---------------- */
const SETTINGS_KEY="noir-transit.settings.v1";
const DEFAULT_BINDS={fwd:"KeyW",back:"KeyS",left:"KeyA",right:"KeyD",run:"ShiftLeft",use:"KeyE",torch:"KeyF",journal:"Tab",hint:"KeyH"};
const SET={brightness:1,grain:true,detail:240,vol:.8,volVoice:1,volSfx:1,volAmb:1,volMusic:.6,subSize:"m",subBack:false,calibrated:false,binds:{...DEFAULT_BINDS}};
let storageOK=false;
try{ storageOK=!!win.localStorage; const saved=JSON.parse(win.localStorage.getItem(SETTINGS_KEY)||"null");
  if(saved)Object.assign(SET,saved,{binds:{...DEFAULT_BINDS,...(saved.binds||{})}}); }catch{}
function saveSettings(){ try{ win.localStorage.setItem(SETTINGS_KEY,JSON.stringify(SET)); }catch{} }
/* The engine reads the default key codes everywhere; a rebound key is translated to its action's default code,
   and a default code whose action now lives on another key does nothing. */
function canonKey(code){
  for(const a in SET.binds)if(SET.binds[a]===code)return DEFAULT_BINDS[a];
  for(const a in DEFAULT_BINDS)if(DEFAULT_BINDS[a]===code)return null;
  return code;
}

/* ---------------- Audio (procedural Web Audio) ---------------- */
const AU=audioResource={ctx:null,master:null,ringTimer:null,chaseN:null,out:null,amb:null,voice:null,music:null,
  /* four buses under one output: effects (this.master, what every procedural sound connects to), ambience loops, voice, music */
  init(){ if(this.ctx)return; const C=window.AudioContext||window.webkitAudioContext; this.ctx=new C();
    this.out=this.ctx.createGain(); this.out.gain.value=SET.vol; this.out.connect(this.ctx.destination);
    const bus=v=>{ const g=this.ctx.createGain(); g.gain.value=v; g.connect(this.out); return g; };
    this.master=bus(SET.volSfx); this.amb=bus(SET.volAmb); this.voice=bus(SET.volVoice); this.music=bus(SET.volMusic);
    this.musicStart&&this.musicStart(); },
  noiseBuf(sec=2){ const b=this.ctx.createBuffer(1,this.ctx.sampleRate*sec,this.ctx.sampleRate); const d=b.getChannelData(0);
    for(let i=0;i<d.length;i++)d[i]=Math.random()*2-1; return b; },
  blip(f,dur,type="sine",vol=.2,slide=0){ if(!this.ctx)return; const t=this.ctx.currentTime;
    const o=this.ctx.createOscillator(),g=this.ctx.createGain(); o.type=type; o.frequency.setValueAtTime(f,t);
    if(slide)o.frequency.exponentialRampToValueAtTime(Math.max(20,f+slide),t+dur);
    g.gain.setValueAtTime(vol,t); g.gain.exponentialRampToValueAtTime(.0001,t+dur);
    o.connect(g);g.connect(this.master); o.start(t); o.stop(t+dur+.02); },
  burst(dur=.08,f=800,vol=.3,q=2){ if(!this.ctx)return; const t=this.ctx.currentTime;
    const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(dur+.05);
    const bp=this.ctx.createBiquadFilter(); bp.type="bandpass"; bp.frequency.value=f; bp.Q.value=q;
    const g=this.ctx.createGain(); g.gain.setValueAtTime(vol,t); g.gain.exponentialRampToValueAtTime(.0001,t+dur);
    s.connect(bp);bp.connect(g);g.connect(this.master); s.start(t); s.stop(t+dur+.05); },
  step(run){ this.burst(.05,run?300:240,.10,1.2); },
  knock(){ this.burst(.06,180,.5,1.4); later(()=>this.burst(.06,170,.45,1.4),190); later(()=>this.burst(.06,160,.4,1.4),380); },
  rattle(){ this.burst(.15,700,.22,3); later(()=>this.burst(.12,650,.18,3),120); },
  paper(){ this.burst(.18,2600,.14,1); },
  creak(){ this.blip(160,1.1,"sawtooth",.05,-90); },
  thud(){ this.blip(90,.4,"sine",.5,-50); this.burst(.09,140,.35,1); },
  key(){ this.burst(.05,3200,.2,4); later(()=>this.burst(.05,2600,.16,4),90); },
  ringStart(){ if(this.ringTimer)return;
    const ring=()=>{ const timer=this.ringTimer; for(let i=0;i<9;i++)later(()=>{
      if(this.ringTimer!==timer)return;
      this.blip(920,.05,"sine",.14); this.blip(650,.05,"sine",.14);
    },i*90); };
    this.ringTimer=setInterval(ring,2400); ring(); },
  ringStop(){ clearInterval(this.ringTimer); this.ringTimer=null; },
  drone(){ if(!this.ctx)return; const t=this.ctx.currentTime;
    const o=this.ctx.createOscillator(),o2=this.ctx.createOscillator(),g=this.ctx.createGain();
    o.type="sawtooth";o.frequency.value=52; o2.type="sawtooth";o2.frequency.value=54.5;
    g.gain.setValueAtTime(.0001,t); g.gain.exponentialRampToValueAtTime(.10,t+1.5); g.gain.exponentialRampToValueAtTime(.0001,t+5);
    const lp=this.ctx.createBiquadFilter();lp.type="lowpass";lp.frequency.value=300;
    o.connect(lp);o2.connect(lp);lp.connect(g);g.connect(this.master); o.start(t);o2.start(t);o.stop(t+5.2);o2.stop(t+5.2); },
  dial(){ this.burst(.04,1400,.18,5); },
  /* the dark behind him in the chase: a low growl that rises and opens up as the gap closes */
  chaseStart(){ if(!this.ctx||this.chaseN)return; const o=this.ctx.createOscillator(),o2=this.ctx.createOscillator(),g=this.ctx.createGain(),lp=this.ctx.createBiquadFilter();
    o.type="sawtooth"; o.frequency.value=38; o2.type="sawtooth"; o2.frequency.value=40.3; lp.type="lowpass"; lp.frequency.value=160; g.gain.value=.0001;
    o.connect(lp);o2.connect(lp);lp.connect(g);g.connect(this.master); o.start();o2.start(); this.chaseN={o,o2,g,lp}; },
  chaseSet(c){ const n=this.chaseN; if(!n)return; const t=this.ctx.currentTime; n.g.gain.setTargetAtTime(.02+.2*c*c,t,.15); n.lp.frequency.setTargetAtTime(140+520*c,t,.15); },
  chaseStop(){ const n=this.chaseN; if(!n)return; this.chaseN=null; const t=this.ctx.currentTime; n.g.gain.setTargetAtTime(.0001,t,.2); n.o.stop(t+1.2); n.o2.stop(t+1.2); },
  dead(){ this.blip(420,.9,"square",.06); }
};

const loopVolumes={rain:.85,wind:.4,station:.7,train:.4,tenants:.55,genHum:.55,siren:.14};
const loops=new Map();
function setLoop(name,on){
  const current=loops.get(name);
  if(!on){ current?.stop(.45); loops.delete(name); return; }
  if(current||!AU.ctx)return;
  const handle=recordings.play("/audio/sfx/"+name+".mp3",{
    volume:loopVolumes[name],loop:true,onError:()=>{ if(loops.get(name)===handle)loops.delete(name); },
  });
  if(handle)loops.set(name,handle);
}

function syncAmbience(){
  setLoop("rain",true);
  setLoop("wind",curZone==="street"||curZone==="terrace");
  setLoop("station",curZone==="arrival"||(curZone==="metro"&&!endingFilm));
  setLoop("tenants",curZone==="floor21");
  setLoop("siren",curZone==="alley"&&GS.alley2);
  setLoop("genHum",curZone==="restock"&&GS.generatorOn&&!GS.boxPhase);
  setLoop("train",endingFilm);
}

/* ---------------- Procedural textures (ps2ify: 256², nearest) ---------------- */
function tex(draw,size=256){
  const c=document.createElement("canvas"); c.width=c.height=size;
  const g=c.getContext("2d"); draw(g,size);
  const t=new THREE.CanvasTexture(c);
  t.magFilter=THREE.NearestFilter; t.minFilter=THREE.NearestFilter;
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.anisotropy=1;
  return t;
}
function grime(g,s,n,alpha,col="0,0,0"){ for(let i=0;i<n;i++){ const x=Math.random()*s,y=Math.random()*s,r=4+Math.random()*40;
  const rg=g.createRadialGradient(x,y,0,x,y,r); rg.addColorStop(0,`rgba(${col},${alpha})`); rg.addColorStop(1,`rgba(${col},0)`);
  g.fillStyle=rg; g.fillRect(x-r,y-r,r*2,r*2);} }
function speck(g,s,n,c){ g.fillStyle=c; for(let i=0;i<n;i++)g.fillRect(Math.random()*s,Math.random()*s,1+Math.random()*2,1+Math.random()*2); }

const TEX={};
TEX.wallpaper=tex((g,s)=>{ g.fillStyle="#6e6656";g.fillRect(0,0,s,s);
  for(let x=0;x<s;x+=32){ g.fillStyle=(x/32)%2?"#756c5b":"#685f4f"; g.fillRect(x,0,32,s); }
  g.fillStyle="rgba(120,105,80,.5)";
  for(let y=16;y<s;y+=48)for(let x=16;x<s;x+=32){ g.beginPath();g.arc(x,y,5,0,7);g.fill(); g.fillRect(x-1,y-10,2,6); }
  grime(g,s,26,.16); grime(g,s,8,.12,"60,45,20"); speck(g,s,140,"rgba(40,32,20,.4)");
  g.fillStyle="rgba(30,24,14,.35)"; g.fillRect(0,0,s,6); });
TEX.wallpaperOld=tex((g,s)=>{ g.fillStyle="#5d6062";g.fillRect(0,0,s,s);
  for(let x=0;x<s;x+=32){ g.fillStyle=(x/32)%2?"#63666a":"#585b5e"; g.fillRect(x,0,32,s); }
  g.fillStyle="rgba(110,115,125,.45)";
  for(let y=16;y<s;y+=48)for(let x=16;x<s;x+=32){ g.beginPath();g.arc(x,y,5,0,7);g.fill(); }
  // peeling strips
  for(let i=0;i<4;i++){ const x=Math.random()*s; g.fillStyle="#3f3a32"; g.fillRect(x,Math.random()*s*.4,10+Math.random()*14,60+Math.random()*120);
    g.fillStyle="rgba(200,195,180,.25)"; g.fillRect(x-2,Math.random()*s*.4,3,50);}
  grime(g,s,34,.2); speck(g,s,200,"rgba(30,28,24,.5)"); });
TEX.concrete=tex((g,s)=>{ g.fillStyle="#5a5b58";g.fillRect(0,0,s,s); speck(g,s,900,"rgba(70,72,68,.5)"); speck(g,s,500,"rgba(45,46,44,.5)");
  grime(g,s,20,.15); g.strokeStyle="rgba(35,36,34,.5)";
  for(let i=0;i<5;i++){ g.beginPath(); let x=Math.random()*s,y=0; g.moveTo(x,y);
    while(y<s){ y+=10+Math.random()*20; x+=(Math.random()-0.5)*22; g.lineTo(x,y);} g.stroke(); } });
TEX.woodFloor=tex((g,s)=>{ g.fillStyle="#5c4630";g.fillRect(0,0,s,s);
  for(let y=0;y<s;y+=32){ const off=(y/32)%2*64; g.fillStyle=`rgb(${86+Math.random()*16},${64+Math.random()*12},${42+Math.random()*8})`;
    g.fillRect(0,y,s,32); g.strokeStyle="rgba(30,20,10,.7)"; g.strokeRect(-1,y+.5,s+2,32);
    for(let x=off;x<s;x+=128){ g.beginPath();g.moveTo(x,y);g.lineTo(x,y+32);g.stroke(); } 
    g.strokeStyle="rgba(50,36,22,.4)"; for(let k=0;k<4;k++){ g.beginPath();g.moveTo(0,y+4+k*7+Math.random()*3);g.lineTo(s,y+4+k*7+Math.random()*3);g.stroke(); } }
  grime(g,s,14,.18); });
TEX.planksOld=tex((g,s)=>{ g.fillStyle="#4a3d2e";g.fillRect(0,0,s,s);
  for(let y=0;y<s;y+=36){ g.fillStyle=`rgb(${66+Math.random()*14},${56+Math.random()*10},${42+Math.random()*8})`;
    g.fillRect(0,y,s,36); g.strokeStyle="rgba(20,14,8,.8)"; g.strokeRect(-1,y+.5,s+2,36); }
  speck(g,s,300,"rgba(28,22,14,.5)"); grime(g,s,20,.22); });
TEX.tile=tex((g,s)=>{ g.fillStyle="#7b7f78";g.fillRect(0,0,s,s); g.strokeStyle="#4a4e48";
  for(let y=0;y<=s;y+=64)for(let x=0;x<=s;x+=64){ g.fillStyle=`rgb(${118+Math.random()*14},${122+Math.random()*12},${114+Math.random()*10})`;
    g.fillRect(x+2,y+2,60,60);} grime(g,s,24,.2); speck(g,s,120,"rgba(50,52,48,.5)"); });
TEX.ceiling=tex((g,s)=>{ g.fillStyle="#8a877c";g.fillRect(0,0,s,s); speck(g,s,600,"rgba(120,118,108,.4)");
  grime(g,s,10,.25,"90,72,40"); // water rings
  for(let i=0;i<4;i++){ const x=Math.random()*s,y=Math.random()*s; for(let r=14;r<50;r+=9){ g.strokeStyle="rgba(110,88,50,.28)"; g.beginPath();g.arc(x,y,r,0,7);g.stroke(); } } });
TEX.hallFloor=tex((g,s)=>{ g.fillStyle="#4f504c";g.fillRect(0,0,s,s); speck(g,s,900,"rgba(62,64,60,.6)"); speck(g,s,400,"rgba(38,39,37,.6)");
  grime(g,s,26,.2); g.strokeStyle="rgba(28,29,27,.6)";
  for(let i=0;i<7;i++){ g.beginPath(); let x=Math.random()*s,y=Math.random()*s; g.moveTo(x,y);
    for(let k=0;k<5;k++){x+=(Math.random()-.5)*60;y+=(Math.random()-.5)*60;g.lineTo(x,y);} g.stroke(); } });
TEX.doorWood=tex((g,s)=>{ g.fillStyle="#4e3a26";g.fillRect(0,0,s,s);
  g.strokeStyle="rgba(28,18,10,.6)"; for(let x=0;x<s;x+=8){ g.beginPath();g.moveTo(x+Math.random()*3,0);g.lineTo(x+Math.random()*3,s);g.stroke(); }
  g.strokeStyle="rgba(20,12,6,.9)"; g.lineWidth=4; g.strokeRect(30,24,s-60,s*.38); g.strokeRect(30,s*.5,s-60,s*.42); g.lineWidth=1; grime(g,s,10,.2); });
TEX.metal=tex((g,s)=>{ g.fillStyle="#6a6e70";g.fillRect(0,0,s,s);
  for(let y=0;y<s;y+=4){ g.fillStyle=`rgba(255,255,255,${.03+Math.random()*.04})`; g.fillRect(0,y,s,2);}
  grime(g,s,18,.25,"70,50,30"); speck(g,s,80,"rgba(120,80,40,.4)"); });
TEX.runner=tex((g,s)=>{ g.fillStyle="#4a3230";g.fillRect(0,0,s,s); g.fillStyle="#57403a";
  g.fillRect(14,0,s-28,s); g.strokeStyle="#2e1f1c"; g.strokeRect(14,0,s-28,s);
  g.fillStyle="rgba(90,66,52,.5)"; for(let y=20;y<s;y+=42)g.fillRect(30,y,s-60,4); grime(g,s,20,.3); });
function plateTex(num){ return tex((g,s)=>{ g.fillStyle="#8a8064"; g.fillRect(0,0,s,s);
  g.strokeStyle="#3a3424"; g.lineWidth=10; g.strokeRect(8,8,s-16,s-16);
  // shrink the lettering until the whole label fits inside the border (four characters at 92px ran off both edges)
  let fs=92; g.font="bold "+fs+"px 'Courier New'"; while(fs>24&&g.measureText(num).width>s-26){ fs-=4; g.font="bold "+fs+"px 'Courier New'"; }
  g.fillStyle="#241e10"; g.textAlign="center"; g.textBaseline="middle"; g.fillText(num,s/2,s/2+4); grime(g,s,8,.2); },128); }
TEX.photo=new THREE.TextureLoader().load(BASE+"/assets/thomas-eileen.png");
TEX.photo.minFilter=THREE.LinearFilter; TEX.photo.magFilter=THREE.LinearFilter;
TEX.noteSmall=tex((g,s)=>{ g.fillStyle="#cfc6ac"; g.fillRect(0,0,s,s); grime(g,s,8,.15,"120,100,60");
  g.strokeStyle="#6a5a3a"; for(let y=40;y<s;y+=28){g.beginPath();g.moveTo(24,y);g.lineTo(s-24,y+2);g.stroke();} },128);
TEX.bookRow=tex((g,s)=>{ g.fillStyle="#1c150e"; g.fillRect(0,0,s,s); let x=0;
  const cols=["#6a3a2e","#3a4a3e","#4a3a5a","#6a5a2e","#3a3a4e","#5a2e2e","#2e4a4a"];
  while(x<s){ const w=14+Math.random()*20,h=s*(.7+Math.random()*.28);
    g.fillStyle=cols[(Math.random()*cols.length)|0]; g.fillRect(x,s-h,w-3,h);
    g.fillStyle="rgba(0,0,0,.3)"; g.fillRect(x,s-h,2,h); x+=w; } },128);

/* ---------------- Three.js scene ---------------- */
const renderer=rendererResource=new THREE.WebGLRenderer({canvas:$("c"),antialias:false,preserveDrawingBuffer:true});
renderer.setPixelRatio(1);
const scene=new THREE.Scene(); renderScenes.push(scene);
scene.background=new THREE.Color(0x07070c);
scene.fog=new THREE.Fog(0x07070c,CFG.fogNear,CFG.fogFar);
const camera=new THREE.PerspectiveCamera(72,4/3,0.05,130);

/* ============ ZONE SYSTEM (full game) ============
   Environments live in separate groups at big world offsets; only the
   current zone's group is visible; colliders/interactables are zone-tagged. */
const ZONES={
  arrival: {ox:900,oz:0, bounds:[898.6,921.4,1.2,7.2], fog:[0x090b10,3,22], bg:0x090b10, rain:false},
  street:  {ox:-100,oz:0, bounds:[-101.7,-91.6,-1.7,29.7], fog:[0x0a0c12,3,22], bg:0x0a0c12, rain:true},
  dream1:  {ox: 100,oz:0, bounds:[ 98.4,101.6,-.6,23.6],   fog:[0x54565a,4,30], bg:0x54565a, rain:false},
  floor8:  {ox:   0,oz:0, bounds:[ .35,17.65,.35,8.85],    fog:[0x07070c,CFG.fogNear,CFG.fogFar], bg:0x07070c, rain:false},
  lobbyG:  {ox: 200,oz:0, bounds:[200.35,209.65,.35,5.65], fog:[0x07070c,3,24], bg:0x07070c, rain:false},
  alley:   {ox: 300,oz:0, bounds:[300.35,321.65,.35,5.65], fog:[0x090b10,3,20], bg:0x090b10, rain:true},
  restock: {ox: 400,oz:0, bounds:[400.35,409.65,.35,7.65], fog:[0x0a0908,2.5,18], bg:0x0a0908, rain:false},
  dream2:  {ox: 500,oz:0, bounds:[500.4,503.6,.4,45.6],    fog:[0x1a1c1e,3,16], bg:0x1a1c1e, rain:false},
  floor21: {ox: 600,oz:0, bounds:[600.35,617.65,.35,5.65], fog:[0x07070c,3,24], bg:0x07070c, rain:false},
  terrace: {ox: 700,oz:0, bounds:[700.4,719.6,.4,13.6],    fog:[0x05070c,4,32], bg:0x05070c, rain:true},
  metro:   {ox: 800,oz:0, bounds:[800.4,827.6,.4,9.6],     fog:[0x0b0d10,3,26], bg:0x0b0d10, rain:false},
};
const zoneGroups={}; let ZONE="floor8"; let curZone="floor8";
for(const k in ZONES){ zoneGroups[k]=new THREE.Group(); zoneGroups[k].visible=(k==="floor8"); zoneGroups[k].position.y=0; }
const _sceneAdd=scene.add.bind(scene);
scene.add=function(...o){ for(const m of o){ if(ZONE&&zoneGroups[ZONE])zoneGroups[ZONE].add(m); else _sceneAdd(m); } return scene; };
for(const k in ZONES)_sceneAdd(zoneGroups[k]);
function inZone(name,fn){ const p=ZONE; ZONE=name; fn(); ZONE=p; }
let onZoneEnter={}; // name -> fn fired after travel
function setZone(name){
  if(curZone!==name)phoneTalking=false;
  curZone=name;
  if(typeof figure!=="undefined")figure.visible=false;
  for(const k in zoneGroups)zoneGroups[k].visible=(k===name);
  const z=ZONES[name];
  player.floorY=(z.ground?z.ground(player.x,player.z):0)||0;
  scene.fog.color.setHex(z.fog[0]); scene.fog.near=z.fog[1]; baseFogFar=z.fog[2]; scene.fog.far=z.fog[2];
  scene.background.setHex(z.bg);
  syncAmbience();
}
let baseFogFar=CFG.fogFar;
/* fade + travel */
let travelLock=false;
function fadeTo(cb,ms){ ms=ms||700; const f=$("fader"); f.style.transition=`opacity ${ms}ms`; f.style.opacity=1;
  later(()=>{ cb&&cb(); f.style.opacity=0; },ms+60); }
function travel(zone,x,z,yaw,cb){ if(travelLock)return; travelLock=true;
  fadeTo(()=>{ setZone(zone); player.x=x; player.z=z; if(yaw!==undefined)player.yaw=yaw; player.pitch=0;
    player.floorY=(ZONES[zone].ground?ZONES[zone].ground(x,z):0)||0;
    travelLock=false; onZoneEnter[zone]&&onZoneEnter[zone](); cb&&cb(); autosaveCheckpoint(); },700); }
/* scripted sequence runner: seq([[msFromPrev,fn],...]) */
function seq(steps){ let t=0; const ids=[]; for(const [d,fn] of steps){ t+=d; ids.push(later(fn,t)); } return ids; }

_sceneAdd(new THREE.AmbientLight(CFG.ambientColor,CFG.ambient));
const hemi=new THREE.HemisphereLight(0x40485a,0x1a160f,0.25); _sceneAdd(hemi);

/* PS2 post: low-res RT → posterize + Bayer8 + vignette + scanline + dread warp */
const rt=targetResource=new THREE.WebGLRenderTarget(CFG.RW,CFG.RH,{minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});
const postScene=new THREE.Scene(); renderScenes.push(postScene);
const postCam=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
const postMat=new THREE.ShaderMaterial({
  uniforms:{tDiffuse:{value:rt.texture},res:{value:new THREE.Vector2(CFG.RW,CFG.RH)},time:{value:0},dread:{value:0},levels:{value:CFG.posterize},brightness:{value:1.0},grain:{value:1.0}},
  vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}`,
  fragmentShader:`
    varying vec2 vUv; uniform sampler2D tDiffuse; uniform vec2 res; uniform float time,dread,levels,brightness,grain;
    float B2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
    float B4(vec2 a){return B2(.5*a)*.25+B2(a);}
    float B8(vec2 a){return B4(.5*a)*.25+B4(a);}
    void main(){
      vec2 uv=vUv;
      uv.x+=sin(uv.y*38.+time*3.1)*.002*dread;
      uv.y+=sin(uv.x*22.+time*2.3)*.0012*dread;
      vec2 px=floor(uv*res);
      vec3 c=texture2D(tDiffuse,(px+.5)/res).rgb;
      float d=mix(.5,B8(px),grain);
      c=floor(c*(levels-1.)+d)/(levels-1.);
      c*=brightness;
      // color bleed with dread
      vec3 cb=texture2D(tDiffuse,(px+vec2(1.5,0.))/res).rgb;
      c=mix(c,vec3(cb.r,c.g,c.b),dread*.35);
      // vignette
      float v=distance(vUv,vec2(.5));
      c*=(1.-smoothstep(.35-.18*dread,.95,v))*.92+.08;
      // scanlines
      c*=.94+.06*sin(px.y*3.14159);
      gl_FragColor=vec4(c,1.);
    }`});
postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),postMat));
function onResize(){
  const aspect=innerWidth/Math.max(1,innerHeight);
  camera.aspect=aspect; camera.updateProjectionMatrix();
  CFG.RW=Math.round(CFG.RH*aspect); rt.setSize(CFG.RW,CFG.RH);
  postMat.uniforms.res.value.set(CFG.RW,CFG.RH);
  renderer.setSize(innerWidth,innerHeight);
}
addEventListener("resize",onResize); onResize();

/* ---------------- Materials with texel density ---------------- */
function surf(t,w,h,tile,tint){ // clone texture, repeat = dim/tile (uniform texel density per docs)
  const tx=t.clone(); tx.needsUpdate=true; tx.repeat.set(Math.max(.5,w/tile),Math.max(.5,h/tile));
  tx.offset.set(Math.random(),Math.random());
  const m=new THREE.MeshLambertMaterial({map:tx}); if(tint)m.color=new THREE.Color(tint); return m;
}
const colliders=[]; // {minX,maxX,minZ,maxZ,door?}
const occluders=[]; // wall meshes that block interaction rays, per zone
function addOccluder(m){ m.userData.occZone=ZONE; occluders.push(m); }
function addCollider(x,z,w,d,tag){ const c={minX:x-w/2,maxX:x+w/2,minZ:z-d/2,maxZ:z+d/2,tag,on:true,zone:ZONE}; colliders.push(c); return c; }
function box(w,h,d,mat){ return new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat); }

/* wall builder: axis 'x' (runs along x) or 'z'; from a to b at fixed other coord; gaps = [[start,end]] */
function wall(axis,a,b,fixed,h,y0,mat,tile,thick=0.16,gaps=[]){
  const segs=[]; let cur=a;
  const sorted=gaps.slice().sort((p,q)=>p[0]-q[0]);
  for(const gp of sorted){ if(gp[0]>cur)segs.push([cur,gp[0]]); cur=Math.max(cur,gp[1]); }
  if(cur<b)segs.push([cur,b]);
  for(const [s,e] of segs){ const len=e-s; if(len<=0.01)continue;
    const m=box(axis==="x"?len:thick,h,axis==="x"?thick:len, surf(mat,len,h,tile));
    if(axis==="x"){ m.position.set((s+e)/2,y0+h/2,fixed); addCollider((s+e)/2,fixed,len,thick); }
    else{ m.position.set(fixed,y0+h/2,(s+e)/2); addCollider(fixed,(s+e)/2,thick,len); }
    scene.add(m); addOccluder(m); }
  // lintels over gaps
  for(const gp of sorted){ const len=gp[1]-gp[0], lh=h-2.05; if(lh<=0.02)continue;
    const m=box(axis==="x"?len:thick,lh,axis==="x"?thick:len,surf(mat,len,lh,tile));
    if(axis==="x")m.position.set((gp[0]+gp[1])/2,y0+2.05+lh/2,fixed); else m.position.set(fixed,y0+2.05+lh/2,(gp[0]+gp[1])/2);
    scene.add(m); addOccluder(m); }
}
function floorPlane(x,z,w,d,t,tile,tint){ const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),surf(t,w,d,tile,tint));
  m.rotation.x=-Math.PI/2; m.position.set(x,0.001,z); scene.add(m); return m; }
function ceilPlane(x,z,w,d,h){ const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),surf(TEX.ceiling,w,d,1.4));
  m.rotation.x=Math.PI/2; m.position.set(x,h,z); scene.add(m); }
function baseboard(axis,a,b,fixed,inward){ const len=b-a; const m=box(axis==="x"?len:0.03,0.15,axis==="x"?0.03:len,new THREE.MeshLambertMaterial({color:0x2e2318}));
  if(axis==="x")m.position.set((a+b)/2,0.075,fixed+inward*0.10); else m.position.set(fixed+inward*0.10,0.075,(a+b)/2); scene.add(m); }

/* ---------------- Interactables ---------------- */
const interactables=[]; const ray=new THREE.Raycaster(); ray.far=CFG.interactRange;
function interact(mesh,prompt,fn,opts={}){ const e={mesh,prompt,fn,enabled:true,zone:ZONE,...opts};
  mesh.traverse?mesh.traverse(o=>o.userData.ix=e):(mesh.userData.ix=e); mesh.userData.ix=e; interactables.push(e); return e; }

function isWorldVisible(mesh){ for(let o=mesh;o;o=o.parent)if(!o.visible)return false; return true; }
/* What the reticle is on: nearest enabled interactable in range, unless a wall of this zone stands in front of it. */
const occByZone={};
function pickInteract(){
  ray.setFromCamera({x:0,y:0},camera); ray.far=3.6;
  const objs=[]; interactables.forEach(e=>{ if(e.enabled&&e.zone===curZone&&isWorldVisible(e.mesh))objs.push(e.mesh); });
  const hits=ray.intersectObjects(objs,true);
  if(!hits.length)return null;
  let o=hits[0].object; while(o&&!o.userData.ix)o=o.parent;
  if(!o||!o.userData.ix.enabled||hits[0].distance>(o.userData.ix.range||CFG.interactRange))return null;
  const walls=occByZone[curZone]||(occByZone[curZone]=occluders.filter(m=>m.userData.occZone===curZone));
  const blocked=ray.intersectObjects(walls,false);
  if(blocked.length&&blocked[0].distance<hits[0].distance-.12)return null;
  return o.userData.ix;
}
/* ---------------- Props (own models, built from primitives) ---------------- */
const M={
  wood:new THREE.MeshLambertMaterial({color:0x5a4028}),
  woodDark:new THREE.MeshLambertMaterial({color:0x3c2c1a}),
  woodPale:new THREE.MeshLambertMaterial({color:0x7a6448}),
  cloth:new THREE.MeshLambertMaterial({color:0x4a4438}),
  clothCold:new THREE.MeshLambertMaterial({color:0x565a5e}),
  metal:new THREE.MeshLambertMaterial({color:0x5c6062}),
  metalDark:new THREE.MeshLambertMaterial({color:0x33383a}),
  white:new THREE.MeshLambertMaterial({color:0x9a9a90}),
  paper:new THREE.MeshLambertMaterial({map:TEX.noteSmall}),
  black:new THREE.MeshBasicMaterial({color:0x030304}),
  cardboard:new THREE.MeshLambertMaterial({color:0x554634}),
  phone:new THREE.MeshLambertMaterial({color:0x2a2e2a}),
};
function group(...meshes){ const g=new THREE.Group(); meshes.forEach(m=>g.add(m)); return g; }
function at(m,x,y,z,ry=0){ m.position.set(x,y,z); m.rotation.y=ry; scene.add(m); return m; }


/* Authored model detailing. Dimensions retain the original collision envelopes. */
function propPart(g,w,h,d,x,y,z,mat){const m=box(w,h,d,mat);m.position.set(x,y,z);g.add(m);return m;}
function rod(g,a,b,r,mat,sides=8){
  const v1=new THREE.Vector3(...a),v2=new THREE.Vector3(...b),delta=v2.clone().sub(v1);
  const m=new THREE.Mesh(new THREE.CylinderGeometry(r,r,delta.length(),sides),mat);
  m.position.copy(v1.add(v2).multiplyScalar(.5));m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),delta.normalize());g.add(m);return m;
}
function propLabel(g,text,w,h,x,y,z,ry=0){
  // the square texture is stretched over a wide plate, so the lettering is drawn pre-squeezed and tall: it lands undistorted and large
  const k=Math.max(1,w/h);
  const texture=tex((c,S)=>{c.fillStyle='#b4aa88';c.fillRect(0,0,S,S);c.strokeStyle='#494537';c.lineWidth=S*.04;c.strokeRect(S*.05,S*.05,S*.9,S*.9);c.fillStyle='#1d201e';c.textAlign='center';c.textBaseline='middle';
    c.translate(S/2,S/2);c.scale(1/k,1);c.font='bold '+Math.round(S*.5)+'px monospace';c.fillText(text,0,S*.03,S*.82*k);},256);
  const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshLambertMaterial({map:texture,emissive:0x2e2a20,emissiveMap:texture}));m.position.set(x,y,z);m.rotation.y=ry;g.add(m);return m;
}
function dressProp(g,type){
  const metal=new THREE.MeshPhongMaterial({color:0x76776e,shininess:26}),brass=new THREE.MeshPhongMaterial({color:0xb09a67,shininess:38});
  const dark=M.metalDark,wood=new THREE.MeshLambertMaterial({map:TEX.doorWood,color:0xa69982});
  if(type==='chair'){
    for(const x of[-.16,.16])rod(g,[x,.22,-.17],[x,.22,.17],.014,wood);
    for(const x of[-.12,0,.12])propPart(g,.025,.39,.025,x,.7,-.16,wood);
    propPart(g,.39,.035,.36,0,.487,0,M.cloth);
  }
  if(type==='table'){
    const top=g.children[0];const w=top.geometry.parameters.width,d=top.geometry.parameters.depth,y=top.position.y;
    propPart(g,w-.08,.11,.035,0,y-.08,d/2-.025,wood);propPart(g,w-.08,.11,.035,0,y-.08,-d/2+.025,wood);
  }
  if(type==='bed'){
    for(const x of[-.46,.46]){propPart(g,.05,.58,.07,x,.3,.9,wood);propPart(g,.05,.85,.07,x,.65,-.97,wood);}
    for(const x of[-.3,-.1,.1,.3])propPart(g,.025,.5,.03,x,.61,-.96,wood);
    for(const z of[-.6,-.2,.2,.6])propPart(g,.91,.018,.012,0,.506,z,M.clothCold);
  }
  if(type==='fridge'){
    propPart(g,.65,.08,.012,0,.09,.309,dark);
    for(let i=0;i<8;i++)propPart(g,.032,.045,.016,-.26+i*.075,.09,.32,metal);
    propPart(g,.04,.36,.065,-.26,.79,.345,metal);
    propLabel(g,'HALDANE',.2,.035,0,1.56,.307);
    for(const x of[-.27,.27])propPart(g,.06,.06,.12,x,.03,.18,dark);
  }
  if(type==='stove'){
    propPart(g,.5,.43,.022,0,.4,.322,dark);propPart(g,.39,.28,.026,0,.4,.338,new THREE.MeshPhongMaterial({color:0x131c20,shininess:55}));
    rod(g,[-.24,.69,.35],[.24,.69,.35],.018,metal);
    for(let i=0;i<4;i++){const k=new THREE.Mesh(new THREE.CylinderGeometry(.025,.025,.02,10),dark);k.rotation.x=Math.PI/2;k.position.set(-.2+i*.135,.79,.335);g.add(k);}
  }
  if(type==='sink'){
    rod(g,[0,.97,-.2],[0,1.21,-.2],.023,metal);rod(g,[0,1.21,-.2],[0,1.21,.02],.023,metal);rod(g,[0,1.21,.02],[0,1.14,.02],.023,metal);
    const w=g.children[0].geometry.parameters.width;for(const x of[-w*.25,w*.25]){propPart(g,w*.44,.65,.024,x,.48,.321,wood);rod(g,[x-.07,.75,.35],[x+.07,.75,.35],.012,metal);}
  }
  if(type==='nightstand'){
    propPart(g,.48,.04,.48,0,.57,0,wood);propPart(g,.4,.14,.023,0,.2,.232,wood);
    for(const x of[-.17,.17])for(const z of[-.17,.17])propPart(g,.045,.09,.045,x,.04,z,dark);
  }
  if(type==='door'){
    for(const y of[.57,1.31]){propPart(g,.62,.57,.018,.45,y,.039,wood);for(const x of[.12,.78])propPart(g,.024,.6,.022,x,y,.052,M.woodDark);}
    propPart(g,.056,.19,.025,.8,1,.065,brass);rod(g,[.8,1,.103],[.69,1,.103],.012,brass);
    for(const y of[.3,1,1.8])propPart(g,.045,.09,.025,.018,y,.042,metal);
    const peep=new THREE.Mesh(new THREE.TorusGeometry(.018,.007,5,10),brass);peep.position.set(.45,1.47,.05);g.add(peep);
    propPart(g,.86,.13,.012,.45,.1,.049,dark);
  }
  if(type==='frame'){
    const w=g.children[0].geometry.parameters.width,h=g.children[0].geometry.parameters.height;
    for(const x of[-1,1])propPart(g,.012,h-.014,.012,x*(w/2-.017),0,.022,brass);
    for(const y of[-1,1])propPart(g,w-.024,.012,.012,0,y*(h/2-.017),.022,brass);
  }
  if(type==='crate'){
    for(const x of[-.28,.28]){propPart(g,.032,.51,.02,x,.27,.32,dark);propPart(g,.032,.51,.02,x,.27,-.32,dark);}
    for(const y of[.09,.46])for(const x of[-.28,.28]){const n=new THREE.Mesh(new THREE.SphereGeometry(.009,5,4),metal);n.position.set(x,y,.337);g.add(n);}
    propPart(g,.2,.055,.016,0,.35,.326,dark);
  }
  if(type==='bench'){
    rod(g,[-.77,.45,-.22],[-.77,.68,-.22],.023,metal);rod(g,[.77,.45,-.22],[.77,.68,-.22],.023,metal);
    for(const x of[-.6,.6])for(const z of[-.1,.15]){const n=new THREE.Mesh(new THREE.SphereGeometry(.013,5,4),metal);n.position.set(x,.495,z);g.add(n);}
  }
  if(type==='dumpster'){
    for(const x of[-.75,.75])for(const z of[-.32,.32]){const wheel=new THREE.Mesh(new THREE.CylinderGeometry(.08,.08,.06,8),dark);wheel.rotation.z=Math.PI/2;wheel.position.set(x,.06,z);g.add(wheel);}
    for(const x of[-.55,-.18,.18,.55])propPart(g,.032,.68,.025,x,.5,.412,metal);
    propLabel(g,'NO HOT ASHES',.65,.15,0,.63,.43);rod(g,[-.23,.92,.44],[.23,.92,.44],.02,dark);
  }
  if(type==='vending'){
    propLabel(g,'COLD DRINKS',.65,.12,0,1.73,.37);
  }
  if(type==='elevator'){
    propLabel(g,'HALDANE COURT',.82,.08,0,2.23,.08);
    for(const x of[-.72,.72])propPart(g,.03,2.1,.03,x,1.1,.09,metal);
  }
  if(type==='pill'){
    const label=new THREE.Mesh(new THREE.CylinderGeometry(.0305,.0305,.048,12,1,true),new THREE.MeshLambertMaterial({map:TEX.noteSmall}));label.position.y=.047;g.add(label);
    for(let i=0;i<10;i++){const a=i*.628;propPart(g,.006,.014,.006,Math.cos(a)*.029,.096,Math.sin(a)*.029,M.white);}
  }
  if(type==='sedan'){
    for(const x of[-.56,.56]){propPart(g,.12,.1,.02,x,.54,1.92,new THREE.MeshLambertMaterial({color:0x9b4735}));}
    rod(g,[-.36,.91,.33],[.1,.97,.47],.012,metal);rod(g,[.14,.91,.33],[.6,.97,.47],.012,metal);
  }
  if(type==='radiator'){
    rod(g,[-.36,.12,0],[.36,.12,0],.03,metal);rod(g,[.4,.1,0],[.4,.52,0],.018,metal);
    const valve=new THREE.Mesh(new THREE.SphereGeometry(.044,8,6),M.white);valve.position.set(.4,.53,0);g.add(valve);
  }
  return g;
}

function mkChair(){ const g=group(); const seat=box(.42,.05,.4,M.wood); seat.position.y=.45; g.add(seat);
  const back=box(.42,.5,.05,M.wood); back.position.set(0,.72,-.18); g.add(back);
  for(const[a,b]of[[-.17,-.17],[.17,-.17],[-.17,.17],[.17,.17]]){ const l=box(.05,.45,.05,M.woodDark); l.position.set(a,.225,b); g.add(l);} return dressProp(g,"chair"); }
function mkTable(w=.9,d=.6,h=.72,mat=M.wood){ const g=group(); const top=box(w,.05,d,mat); top.position.y=h; g.add(top);
  for(const[a,b]of[[-1,-1],[1,-1],[-1,1],[1,1]]){ const l=box(.05,h,.05,M.woodDark); l.position.set(a*(w/2-.06),h/2,b*(d/2-.06)); g.add(l);} return dressProp(g,"table"); }
function mkShelf(full){ const g=group();
  const woodM=new THREE.MeshLambertMaterial({map:TEX.doorWood});
  // carcass: two sides, top, bottom, back — open front
  const side=(x)=>{ const s=box(.04,1.9,.32,woodM); s.position.set(x,.95,0); g.add(s); };
  side(-.45); side(.45);
  const top=box(.94,.05,.32,woodM); top.position.set(0,1.9,0); g.add(top);
  const bot=box(.94,.05,.32,woodM); bot.position.set(0,.02,0); g.add(bot);
  const back=box(.9,1.9,.02,new THREE.MeshLambertMaterial({color:0x241a10})); back.position.set(0,.95,-.15); g.add(back);
  // 4 shelves + books
  const bookCols=[0x4a2a24,0x2a3040,0x34402c,0x554a2c,0x3a2c3a,0x4a4034,0x2c3c3c,0x5a3c28]; // muted: old cloth spines, not a paintbox
  for(let i=0;i<4;i++){ const y=.15+i*.44;
    const sh=box(.9,.03,.3,woodM); sh.position.set(0,y,0); g.add(sh);
    const rowFull = full || (i<1) || (i===1 && Math.random()<.5);
    if(rowFull){ let x=-.4; while(x<.4){ const w=.03+Math.random()*.05, h=.28+Math.random()*.1;
      const bk=box(w,h,.22,new THREE.MeshLambertMaterial({color:bookCols[(Math.random()*bookCols.length)|0]}));
      bk.position.set(x+w/2,y+.03+h/2,0); bk.rotation.z=(Math.random()<.12?.18:0); g.add(bk); x+=w+.006; }
      // a couple leaning + a lying book
      const lie=box(.18,.04,.24,new THREE.MeshLambertMaterial({color:bookCols[(Math.random()*bookCols.length)|0]}));
      lie.position.set(.24,y+.055,0); g.add(lie);
    } }
  return g; }
function mkBed(stripped){ const g=group(); const fr=box(1.05,.28,2.0,M.woodDark); fr.position.y=.19; g.add(fr);
  const mat=box(1.0,.16,1.9,stripped?M.clothCold:M.cloth); mat.position.y=.41; g.add(mat);
  if(!stripped){ const bl=box(1.0,.05,1.15,new THREE.MeshLambertMaterial({color:0x3c4438})); bl.position.set(0,.5,.35); g.add(bl);
    const bl2=bl.clone(); bl2.material=new THREE.MeshLambertMaterial({color:0x36402e}); bl2.position.set(.24,.505,.3); bl2.rotation.y=.06; g.add(bl2); // slept one side only
    const pil=box(.44,.09,.3,M.white); pil.position.set(-.24,.52,-.75); g.add(pil); }
  const hb=box(1.05,.7,.06,M.woodDark); hb.position.set(0,.55,-1.0); g.add(hb); return dressProp(g,"bed"); }
function mkWardrobe(open){ const g=group();
  const woodM=new THREE.MeshLambertMaterial({map:TEX.doorWood});
  const woodD=M.woodDark;
  // carcass (hollow-looking): sides, top, bottom, back
  const side=(x)=>{ const s=box(.05,2.0,.62,woodM); s.position.set(x,1.0,0); g.add(s); };
  side(-.66); side(.66);
  const top=box(1.37,.07,.62,woodM); top.position.set(0,2.0,0); g.add(top);
  const cornice=box(1.45,.06,.7,woodD); cornice.position.set(0,2.05,0); g.add(cornice);
  const bot=box(1.37,.07,.62,woodM); bot.position.set(0,.05,0); g.add(bot);
  const back=box(1.3,1.95,.02,new THREE.MeshLambertMaterial({color:0x201810})); back.position.set(0,1.0,-.3); g.add(back);
  // feet
  for(const fx of[-.55,.55])for(const fz of[-.24,.24]){ const ft=box(.08,.12,.08,woodD); ft.position.set(fx,.06,fz); g.add(ft); }
  // clothes rail + a few hanging garments (visible when open)
  const rail=new THREE.Mesh(new THREE.CylinderGeometry(.015,.015,1.2,6),M.metal); rail.rotation.z=Math.PI/2; rail.position.set(0,1.7,-.05); g.add(rail);
  const garМ=[0x2a2620,0x1a2028,0x3a2a22,0x24201a];
  const paneled=(dx,w)=>{ const d=box(w,1.85,.04,woodM);
    const p1=box(w-.14,.7,.02,woodD); p1.position.set(0,.42,.03); d.add(p1);
    const p2=box(w-.14,.7,.02,woodD); p2.position.set(0,-.42,.03); d.add(p2);
    const kn=new THREE.Mesh(new THREE.SphereGeometry(.03,8,8),M.metalDark); kn.position.set(dx>0?-(w/2-.08):(w/2-.08),0,.05); d.add(kn);
    return d; };
  if(open){
    // hanging garments
    for(let i=0;i<4;i++){ const gm=box(.24,.7,.08,new THREE.MeshLambertMaterial({color:garМ[i]})); gm.position.set(-.4+i*.26,1.28,-.05); gm.rotation.z=(Math.random()-.5)*.1; g.add(gm); }
    // left door swung open
    const dl=paneled(-1,.64); dl.position.set(-.66,1.0,.3); dl.rotation.y=1.15; g.add(dl);
    const dr=paneled(1,.64); dr.position.set(.66,1.0,.3); dr.rotation.y=-1.15; g.add(dr);
  } else {
    const dl=paneled(-1,.64); dl.position.set(-.33,1.0,.31); g.add(dl);
    const dr=paneled(1,.64); dr.position.set(.33,1.0,.31); g.add(dr);
  }
  return g; }
function mkNightstand(){ const g=group(); const b=box(.45,.55,.45,M.wood); b.position.y=.275; g.add(b);
  const dr=box(.38,.16,.02,M.woodDark); dr.position.set(0,.4,.23); g.add(dr);
  const kn=box(.04,.04,.03,M.metalDark); kn.position.set(0,.4,.25); g.add(kn); return dressProp(g,"nightstand"); }
function mkFridge(){ const g=group(); const b=box(.72,1.7,.6,new THREE.MeshLambertMaterial({color:0x8a8e84})); b.position.y=.85; g.add(b);
  const line=box(.74,.02,.61,M.metalDark); line.position.y=1.18; g.add(line);
  const h=box(.03,.5,.04,M.metalDark); h.position.set(.3,.85,.32); g.add(h); return dressProp(g,"fridge"); }
function mkStove(){ const g=group(); const b=box(.62,.9,.62,M.white); b.position.y=.45; g.add(b);
  const top=box(.62,.03,.62,M.metalDark); top.position.y=.905; g.add(top);
  for(const[a,c]of[[-.15,-.15],[.15,-.15],[-.15,.15],[.15,.15]]){ const r=new THREE.Mesh(new THREE.CylinderGeometry(.09,.09,.015,10),M.black); r.position.set(a,.925,c); g.add(r);} return dressProp(g,"stove"); }
function mkCounterSink(len){ const g=group(); const b=box(len,.9,.62,M.woodPale); b.position.y=.45; g.add(b);
  const top=box(len,.04,.64,M.metal); top.position.y=.92; g.add(top);
  const basin=box(.5,.06,.4,M.metalDark); basin.position.set(0,.945,0); g.add(basin);
  const tap=box(.04,.24,.04,M.metal); tap.position.set(0,1.05,-.2); g.add(tap); return dressProp(g,"sink"); }
function mkRadiator(){ const g=group(); for(let i=0;i<8;i++){ const f=box(.06,.5,.16,M.metal); f.position.set(-.35+i*.1,.3,0); g.add(f);} 
  const t=box(.8,.05,.16,M.metal); t.position.y=.56; g.add(t); return dressProp(g,"radiator"); }
function mkPhone(){
 const g=group(),shell=new THREE.MeshPhongMaterial({color:0x292f2c,shininess:40}),brass=new THREE.MeshPhongMaterial({color:0xb6a584,shininess:32});
 const base=propPart(g,.31,.055,.26,0,.038,0,shell);propPart(g,.285,.047,.22,0,.081,-.005,shell);
 const dial=new THREE.Mesh(new THREE.CylinderGeometry(.076,.076,.013,24),brass);dial.position.set(0,.114,.052);g.add(dial);
 const cap=new THREE.Mesh(new THREE.CylinderGeometry(.03,.03,.015,18),shell);cap.position.set(0,.121,.052);g.add(cap);
 for(let i=0;i<10;i++){const a=i*.52+.3;const hole=new THREE.Mesh(new THREE.CylinderGeometry(.008,.008,.002,8),M.black);hole.position.set(Math.cos(a)*.056,.122,.052+Math.sin(a)*.056);g.add(hole);}
 rod(g,[-.12,.18,-.08],[.12,.18,-.08],.028,shell,12);
 for(const x of[-.12,.12]){const ear=new THREE.Mesh(new THREE.CylinderGeometry(.04,.03,.052,12),shell);ear.position.set(x,.151,-.08);g.add(ear);propPart(g,.025,.055,.025,x,.113,-.08,brass);}
 const points=[];for(let i=0;i<70;i++){const t=i/69;points.push(new THREE.Vector3(-.14-Math.sin(t*Math.PI)*.1+Math.cos(t*70)*.012,.145-t*.09,-.08+t*.23+Math.sin(t*70)*.012));}
 g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),70,.004,5,false),shell));
 const number=propLabel(g,'8007',.063,.025,0,.133,.05);number.rotation.x=-Math.PI/2;
 return g;
}

/* ── prop makers: platform/street/corridor furniture (PS2-era readable silhouettes) ── */
function mkBench(){ const g=group(); const wood=new THREE.MeshLambertMaterial({map:TEX.doorWood});
  for(let i=0;i<3;i++){ const sl=box(1.7,.05,.13,wood); sl.position.set(0,.46,-.13+i*.14); g.add(sl); }
  for(let i=0;i<2;i++){ const bk=box(1.7,.13,.045,wood); bk.position.set(0,.64+i*.17,.21+i*.02); bk.rotation.x=-.2; g.add(bk); }
  for(const lx of[-.72,.72]){ const leg=box(.09,.46,.42,M.metalDark); leg.position.set(lx,.23,0); g.add(leg);
    const bkl=box(.09,.52,.06,M.metalDark); bkl.position.set(lx,.7,.22); bkl.rotation.x=-.2; g.add(bkl); } return dressProp(g,"bench"); }
function mkVending(on=true){ const g=group();
  const body=box(.9,1.8,.6,new THREE.MeshLambertMaterial({color:on?0x63251e:0x3a2320})); body.position.y=.9; g.add(body);
  const face=tex((gg,s)=>{ gg.fillStyle="#160d0a"; gg.fillRect(0,0,s,s);
    for(let r=0;r<4;r++)for(let c=0;c<3;c++){ gg.fillStyle=["#8a3a2a","#3a5a6a","#6a6a3a","#5a3a5a"][(r+c)%4];
      gg.globalAlpha=.85; gg.fillRect(14+c*34,14+r*36,26,28); } gg.globalAlpha=1;
    gg.fillStyle="#0c0a08"; gg.fillRect(0,s-40,s,40); gg.fillStyle="#c8b070"; gg.font="bold 15px Courier New"; gg.fillText("D R I N K",10,s-16);
    grime(gg,s,9,.4); },128);
  const fp=new THREE.Mesh(new THREE.PlaneGeometry(.72,1.5),on?new THREE.MeshBasicMaterial({map:face}):new THREE.MeshLambertMaterial({map:face}));
  fp.position.set(0,1.0,.31); g.add(fp);
  const slot=box(.3,.1,.04,M.metalDark); slot.position.set(0,.32,.31); g.add(slot);
  if(on){ const gl2=new THREE.PointLight(0x9ab0c0,.4,3.2,2); gl2.position.set(0,1.0,.62); g.add(gl2); } return g; }
function mkWallClock(h,m,dead=true){ const face=tex((g2,s)=>{ g2.clearRect(0,0,s,s);
  g2.fillStyle="#d8d2c0"; g2.beginPath(); g2.arc(s/2,s/2,s*.47,0,7); g2.fill();
  g2.strokeStyle="#26221c"; g2.lineWidth=7; g2.stroke(); g2.fillStyle="#26221c";
  for(let i=0;i<12;i++){ const a=i/12*Math.PI*2; g2.fillRect(s/2+Math.sin(a)*s*.38-2,s/2-Math.cos(a)*s*.38-2,5,5); }
  const ah=(h%12)/12*Math.PI*2+m/60*(Math.PI/6), am=m/60*Math.PI*2;
  g2.strokeStyle="#22201a"; g2.lineWidth=8; g2.beginPath(); g2.moveTo(s/2,s/2); g2.lineTo(s/2+Math.sin(ah)*s*.2,s/2-Math.cos(ah)*s*.2); g2.stroke();
  g2.lineWidth=4; g2.beginPath(); g2.moveTo(s/2,s/2); g2.lineTo(s/2+Math.sin(am)*s*.33,s/2-Math.cos(am)*s*.33); g2.stroke();
  if(dead){ g2.fillStyle="rgba(80,70,52,.22)"; g2.fillRect(0,0,s,s); } },128);
  const g=group(); const rim=new THREE.Mesh(new THREE.CylinderGeometry(.2,.2,.06,16),M.metalDark); rim.rotation.x=Math.PI/2; g.add(rim);
  const fp=new THREE.Mesh(new THREE.CircleGeometry(.175,16),new THREE.MeshLambertMaterial({map:face,transparent:true})); fp.position.z=.035; g.add(fp); return g; }
function mkSedan(){ const g=group(); const bodyM=new THREE.MeshLambertMaterial({color:0x2c3438});
  const lower=box(4.2,.55,1.7,bodyM); lower.position.y=.56; g.add(lower);
  const cab=box(2.2,.52,1.55,bodyM); cab.position.set(-.1,1.06,0); g.add(cab);
  const glassM=new THREE.MeshLambertMaterial({color:0x0e1216});
  const ws=box(.06,.46,1.42,glassM); ws.position.set(1.0,1.02,0); ws.rotation.z=.5; g.add(ws);
  const rs=box(.06,.46,1.42,glassM); rs.position.set(-1.2,1.02,0); rs.rotation.z=-.55; g.add(rs);
  for(const sz of[-.79,.79]){ const sg=box(1.9,.34,.04,glassM); sg.position.set(-.1,1.06,sz); g.add(sg); }
  for(const [wx,wz] of[[-1.45,-.86],[1.45,-.86],[-1.45,.86],[1.45,.86]]){
    const wh=new THREE.Mesh(new THREE.CylinderGeometry(.3,.3,.2,10),new THREE.MeshLambertMaterial({color:0x0b0c0d}));
    wh.rotation.x=Math.PI/2; wh.position.set(wx,.3,wz); g.add(wh); }
  const bmp=box(4.32,.12,1.76,M.metalDark); bmp.position.y=.34; g.add(bmp);
  for(const hx of[2.11]){ for(const hz of[-.55,.55]){ const hl=new THREE.Mesh(new THREE.PlaneGeometry(.24,.14),new THREE.MeshLambertMaterial({color:0x3a3830}));
    hl.position.set(hx,.66,hz); hl.rotation.y=Math.PI/2; g.add(hl); } } return dressProp(g,"sedan"); }
function mkPhoneBooth(){ const g=group(); const fr=new THREE.MeshLambertMaterial({color:0x35424a});
  for(const [cx,cz] of[[-.42,-.42],[.42,-.42],[-.42,.42],[.42,.42]]){ const p=box(.08,2.3,.08,fr); p.position.set(cx,1.15,cz); g.add(p); }
  const roof=box(1.02,.1,1.02,fr); roof.position.y=2.33; g.add(roof);
  const base=box(1.0,.08,1.0,fr); base.position.y=.04; g.add(base);
  const glass=new THREE.MeshLambertMaterial({color:0x141c20,transparent:true,opacity:.65,side:THREE.DoubleSide});
  for(const rp of[[0,-.44,0],[-.44,0,Math.PI/2],[.44,0,Math.PI/2]]){ const pane=new THREE.Mesh(new THREE.PlaneGeometry(.8,1.9),glass);
    pane.position.set(rp[0],1.22,rp[1]); pane.rotation.y=rp[2]; g.add(pane); }
  const shelf=box(.34,.05,.42,M.metalDark); shelf.position.set(0,1.0,-.32); g.add(shelf);
  const ph=mkPhone(); ph.position.set(0,1.03,-.3); g.add(ph);
  const lamp=box(.5,.07,.5,new THREE.MeshBasicMaterial({color:0x8a9880})); lamp.position.y=2.26; g.add(lamp);
  const pl=new THREE.PointLight(0xaab898,.5,3.5,1.8); pl.position.y=2.0; g.add(pl); return g; }
function mkHydrant(){ const g=group(); const m=new THREE.MeshLambertMaterial({color:0x6a2a20});
  const body=new THREE.Mesh(new THREE.CylinderGeometry(.13,.17,.6,8),m); body.position.y=.3; g.add(body);
  const cap=new THREE.Mesh(new THREE.SphereGeometry(.14,8,6),m); cap.position.y=.64; g.add(cap);
  for(const a of[0,Math.PI/2,Math.PI]){ const n=new THREE.Mesh(new THREE.CylinderGeometry(.055,.055,.15,6),m);
    n.rotation.z=Math.PI/2; n.rotation.y=a; n.position.set(Math.sin(a)*.17,.4,Math.cos(a)*.17); g.add(n); } return g; }
function mkHoseCab(){ const g=group(); const body=box(.55,.7,.14,new THREE.MeshLambertMaterial({color:0x6a2620})); g.add(body);
  const glass=new THREE.Mesh(new THREE.PlaneGeometry(.42,.55),new THREE.MeshLambertMaterial({color:0x191410})); glass.position.z=.075; g.add(glass);
  const hose=new THREE.Mesh(new THREE.TorusGeometry(.13,.045,6,12),new THREE.MeshLambertMaterial({color:0x7a3a30})); hose.position.z=.06; g.add(hose);
  const lbl=decal(tex((g2,s)=>{ g2.clearRect(0,0,s,s); g2.fillStyle="#d8cfae"; g2.font="bold 30px Courier New"; g2.textAlign="center";
    g2.fillText("FIRE HOSE",s/2,s/2+10); },256),.4,.09); lbl.position.set(0,.42,.02); g.add(lbl); return g; }
function mkBicycle(){ const g=group(); const mm=new THREE.MeshLambertMaterial({color:0x2e3a30});
  { const hp=new THREE.Mesh(new THREE.BoxGeometry(1.5,.95,.3),new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));
    hp.position.y=.48; g.add(hp); }
  for(const wx of[-.55,.55]){ const w=new THREE.Mesh(new THREE.TorusGeometry(.3,.026,6,14),mm); w.position.set(wx,.31,0); g.add(w); }
  const t1=box(.78,.045,.045,mm); t1.position.set(.05,.54,0); t1.rotation.z=.22; g.add(t1);
  const t2=box(.62,.045,.045,mm); t2.position.set(-.22,.44,0); t2.rotation.z=-.62; g.add(t2);
  const t3=box(.5,.045,.045,mm); t3.position.set(.32,.5,0); t3.rotation.z=-1.1; g.add(t3);
  const seat=box(.2,.05,.09,M.metalDark); seat.position.set(-.34,.76,0); g.add(seat);
  const hb=box(.045,.24,.045,mm); hb.position.set(.52,.72,0); g.add(hb);
  const hbt=box(.05,.045,.34,mm); hbt.position.set(.52,.85,0); g.add(hbt); return g; }
function mkDoor(numTex){
  const g=new THREE.Group(),wood=new THREE.MeshLambertMaterial({map:TEX.doorWood});
  propPart(g,.9,2.05,.07,.45,1.025,0,wood);
  for(const side of[-1,1]){
    for(const y of[.48,1.34]){
      propPart(g,.66,.68,.018,.45,y,side*.044,M.woodDark);
      propPart(g,.60,.62,.02,.45,y,side*.056,wood);
    }
    propPart(g,.08,.25,.025,.79,1.0,side*.065,M.metalDark);
    rod(g,[.77,1.04,side*.1],[.88,1.04,side*.1],.022,M.metal);
    propPart(g,.73,.17,.012,.45,.12,side*.045,M.metalDark);
    if(numTex){const plate=new THREE.Mesh(new THREE.PlaneGeometry(.34,.2),new THREE.MeshLambertMaterial({map:numTex,emissive:0x2a261a,emissiveMap:numTex}));plate.position.set(.45,1.79,side*.066);plate.rotation.y=side<0?Math.PI:0;g.add(plate);}
  }
  for(const y of[.25,1.0,1.78]){const h=new THREE.Mesh(new THREE.CylinderGeometry(.024,.024,.12,8),M.metal);h.position.set(.025,y,0);g.add(h);}
  return g;
}
/* door trim: jambs + header + threshold sill around a doorway. (cx,cy,cz)=center of the opening, ry=orientation, m=material */
function doorTrim(cx,cy,cz,ry=0,m){ m=m||M.woodDark; const g=new THREE.Group();
  const j1=box(.16,2.3,.2,m); j1.position.set(-.54,1.15,0); g.add(j1);
  const j2=box(.16,2.3,.2,m); j2.position.set(.54,1.15,0); g.add(j2);
  const hd=box(1.24,.34,.2,m); hd.position.set(0,2.2,0); g.add(hd);   // covers the leaf-top gap
  const sill=box(1.14,.035,.26,m); sill.position.set(0,.018,0); g.add(sill);
  g.position.set(cx,cy,cz); g.rotation.y=ry; scene.add(g); return g; }
function mkFrame(txr,w=.3,h=.38){ const g=group(); const f=box(w,h,.025,M.woodDark); g.add(f);
  const p=new THREE.Mesh(new THREE.PlaneGeometry(w-.05,h-.05),new THREE.MeshLambertMaterial({map:txr})); p.position.z=.014; g.add(p); return dressProp(g,"frame"); }
function mkNote(){ const n=new THREE.Mesh(new THREE.PlaneGeometry(.2,.28),M.paper); n.rotation.x=-Math.PI/2; return n; }
function mkBoxPile(n){ const g=group(); for(let i=0;i<n;i++){ const w=.4+Math.random()*.3;
  const b=box(w,.34,.42,M.cardboard); b.position.set((Math.random()-.5)*.7,.17+(i>2?.35:0),(Math.random()-.5)*.5); b.rotation.y=Math.random()*.6; g.add(b);
  const flap=box(w*.9,.02,.2,new THREE.MeshLambertMaterial({color:0x5c4a30})); flap.position.copy(b.position); flap.position.y+=.18; flap.rotation.y=b.rotation.y; flap.rotation.x=.5; g.add(flap);} return g; }
function mkCeilingLamp(color=0xc8a070,on=true,intensity=.85,dist=6){ const g=group();
  const cord=box(.02,.3,.02,M.metalDark); cord.position.y=-.15; g.add(cord);
  const shade=new THREE.Mesh(new THREE.ConeGeometry(.2,.16,10,1,true),new THREE.MeshLambertMaterial({color:0x4a4438,side:THREE.DoubleSide})); shade.position.y=-.34; g.add(shade);
  const bulb=new THREE.Mesh(new THREE.SphereGeometry(.05,8,8),new THREE.MeshBasicMaterial({color:on?color:0x222220})); bulb.position.y=-.4; g.add(bulb);
  if(on){ const L=new THREE.PointLight(color,intensity,dist,2); L.position.y=-.5; g.add(L); g.userData.light=L; g.userData.bulb=bulb; }
  return g; }
function mkFluorescent(){ const g=group(); const tube=box(1.2,.06,.14,new THREE.MeshBasicMaterial({color:0xb8c8b0})); g.add(tube);
  const housing=box(1.26,.05,.2,M.metalDark); housing.position.y=.05; g.add(housing);
  const L=new THREE.PointLight(0xaec0b0,.75,5.5,2); L.position.y=-.2; g.add(L); g.userData.light=L; g.userData.tube=tube; return g; }
function mkSconce(on){ const g=group(); const b=box(.1,.22,.08,M.metalDark); g.add(b);
  const sh=new THREE.Mesh(new THREE.CylinderGeometry(.06,.09,.12,8,1,true),new THREE.MeshLambertMaterial({color:0x8a7a5a,side:THREE.DoubleSide})); sh.position.set(0,.08,.06); g.add(sh);
  if(on){ const L=new THREE.PointLight(0xc8a070,.6,4.2,2); L.position.set(0,.1,.15); g.add(L);
    const bulb=new THREE.Mesh(new THREE.SphereGeometry(.03,6,6),new THREE.MeshBasicMaterial({color:0xd8b080})); bulb.position.set(0,.08,.06); g.add(bulb);} return g; }
function mkMailboxes(){ const g=group(); const body=box(1.4,.7,.16,M.metal); body.position.y=1.2; g.add(body);
  for(let r=0;r<3;r++)for(let c=0;c<6;c++){ const d=box(.18,.18,.02,M.metalDark); d.position.set(-.58+c*.232,.96+r*.23,.085); g.add(d);}
  // overflowing 8001 box
  const p1=box(.16,.02,.1,M.paper); p1.position.set(-.58,1.02,.13); p1.rotation.z=.3; g.add(p1);
  const p2=p1.clone(); p2.position.set(-.55,.98,.15); p2.rotation.z=-.4; g.add(p2); return g; }
function mkElevator(){ const g=group(); const frame=box(1.6,2.3,.14,M.metalDark); frame.position.y=1.15; g.add(frame);
  const doorTex=tex((g2,s)=>{ g2.fillStyle="#7d8288"; g2.fillRect(0,0,s,s);
    for(let i=0;i<s;i+=3){ g2.fillStyle=i%9?"#767b81":"#868b91"; g2.fillRect(i,0,1,s); }
    g2.fillStyle="rgba(30,32,36,.25)"; g2.fillRect(0,0,s,10); g2.fillRect(0,s-14,s,14);
    for(let i=0;i<26;i++){ g2.fillStyle="rgba(40,42,46,.18)"; g2.fillRect(Math.random()*s,Math.random()*s,2,5+Math.random()*10); } },128);
  const dm=new THREE.MeshLambertMaterial({map:doorTex});
  const dl=box(.7,2.08,.06,dm); dl.position.set(-.37,1.05,.06); g.add(dl);
  const dr=box(.7,2.08,.06,dm); dr.position.set(.37,1.05,.06); g.add(dr);
  const seam=box(.035,2.08,.07,M.black); seam.position.set(0,1.05,.065); g.add(seam);
  const sill2=box(1.5,.05,.22,M.metal); sill2.position.set(0,.025,.08); g.add(sill2);
  const dial=new THREE.Mesh(new THREE.CircleGeometry(.14,16,Math.PI*.15,Math.PI*.7),new THREE.MeshLambertMaterial({color:0x8a8064})); dial.position.set(0,2.42,.08); g.add(dial);
  const needle=box(.015,.12,.01,M.black); needle.position.set(-.04,2.44,.09); needle.rotation.z=.5; g.add(needle);
  const fplate=box(.34,.14,.03,M.metalDark); fplate.position.set(0,2.22,.085); g.add(fplate);
  const fnum=new THREE.Mesh(new THREE.PlaneGeometry(.26,.1),new THREE.MeshBasicMaterial({transparent:true,
    map:tex((g2,s)=>{ g2.clearRect(0,0,s,s); g2.fillStyle="#c89a4a"; g2.font="bold 64px Courier New"; g2.textAlign="center"; g2.fillText("▾",s/2,s/2+22); },128)}));
  fnum.position.set(0,2.22,.102); g.add(fnum);
  const panel=box(.13,.24,.045,M.metal); panel.position.set(.95,1.1,.05); g.add(panel);
  const btn=new THREE.Mesh(new THREE.CylinderGeometry(.024,.024,.02,10),new THREE.MeshBasicMaterial({color:0xc89a4a})); btn.rotation.x=Math.PI/2; btn.position.set(.95,1.12,.078); g.add(btn);
  const btn2=new THREE.Mesh(new THREE.CylinderGeometry(.024,.024,.02,10),new THREE.MeshLambertMaterial({color:0x3c4046})); btn2.rotation.x=Math.PI/2; btn2.position.set(.95,1.05,.078); g.add(btn2);
  return dressProp(g,"elevator"); }
function mkPillBottle(){ const g=group(); const b=new THREE.Mesh(new THREE.CylinderGeometry(.03,.03,.09,8),new THREE.MeshLambertMaterial({color:0x9a6a34})); b.position.y=.045; g.add(b);
  const cap=new THREE.Mesh(new THREE.CylinderGeometry(.032,.032,.02,8),M.white); cap.position.y=.1; g.add(cap); return dressProp(g,"pill"); }
/* invisible box so a small prop is easy to put the reticle on */
function pickTarget(w,h,d,x=0,y=0,z=0){ const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false})); m.position.set(x,y,z); return m; }
function mkKey(){ const g=group(); const head=new THREE.Mesh(new THREE.TorusGeometry(.03,.01,6,10),new THREE.MeshLambertMaterial({color:0x8a7a4a})); head.rotation.x=Math.PI/2; g.add(head);
  const shaft=box(.008,.008,.07,new THREE.MeshLambertMaterial({color:0x8a7a4a})); shaft.position.z=.05; g.add(shaft);
  const t1=box(.008,.02,.01,new THREE.MeshLambertMaterial({color:0x8a7a4a})); t1.position.set(0,-.012,.075); g.add(t1);
  g.add(pickTarget(.2,.08,.26,0,.02,.03)); return g; }
function mkPiece(){ const g=group(); const m=new THREE.MeshPhongMaterial({color:0xa38a54,shininess:28});
  const a=box(.08,.02,.08,m); g.add(a); const nub=box(.03,.02,.03,m); nub.position.set(.05,0,0); g.add(nub);
  const hole=box(.03,.022,.03,M.black); hole.position.set(0,-.001,.05); g.add(hole);
  g.add(pickTarget(.22,.08,.22,.01,.02,.01)); return g; }
function mkFigure(){const g=group();
  const cloth=new THREE.MeshLambertMaterial({color:0x151b20}),hair=new THREE.MeshLambertMaterial({color:0x0c1116});
  const body=new THREE.Mesh(new THREE.CylinderGeometry(.145,.2,.66,12),cloth);body.position.y=1.1;g.add(body);
  const skirt=new THREE.Mesh(new THREE.CylinderGeometry(.19,.28,.77,14,3),cloth);skirt.position.y=.49;g.add(skirt);
  const head=new THREE.Mesh(new THREE.SphereGeometry(.135,12,10),hair);head.scale.set(.9,1.15,.9);head.position.y=1.61;g.add(head);
  g.userData.arms=[];
  for(const x of[-.21,.21]){const arm=new THREE.Group();arm.position.set(x,1.32,0);g.add(arm);rod(arm,[0,0,0],[x*.2,-.48,.02],.047,cloth);const hand=new THREE.Mesh(new THREE.SphereGeometry(.043,8,6),hair);hand.scale.y=1.5;hand.position.set(x*.2,-.52,.02);arm.add(hand);g.userData.arms.push(arm);}
  for(let i=0;i<11;i++){const a=i/10*Math.PI;const strand=new THREE.Mesh(new THREE.CylinderGeometry(.032,.011,.53+i%3*.05,5),hair);strand.position.set(Math.cos(a)*.12,1.39,-.065-Math.sin(a)*.075);strand.rotation.x=.1;g.add(strand);}
  for(let i=0;i<10;i++){const a=i/10*Math.PI*2;rod(g,[Math.cos(a)*.185,.85,Math.sin(a)*.185],[Math.cos(a)*.277,.11,Math.sin(a)*.277],.009,hair,5);}
  return g; }


/* ============================================================
   WORLD BUILD
   Corridor: x 0..18, z 0..2.2. Flats north (z 2.2..9.2).
   8001: x 0..9 (door x1.05..1.95) · 8007: x 9..18 (door x16.05..16.95)
   ============================================================ */
const H=CFG.ceilFlat, HH=CFG.ceilHall;
const doorGap8001=[1.05,1.95], doorGap8007=[16.05,16.95];

/* --- corridor shell --- */
floorPlane(9,1.1,18.4,2.2,TEX.hallFloor,1.2);
{ const r=new THREE.Mesh(new THREE.PlaneGeometry(16.5,.9),surf(TEX.runner,16.5,.9,1.6)); r.rotation.x=-Math.PI/2; r.position.set(9,.005,1.1); scene.add(r); }
ceilPlane(9,1.1,18.4,2.2,HH);
wall("x",0,18,2.2,HH,0,TEX.concrete,1.6,.16,[doorGap8001,doorGap8007]);     // north corridor wall
wall("x",0,18,0,HH,0,TEX.concrete,1.6,.16,[]);                              // south corridor wall (flat doors are dressing)
wall("z",0,2.2,0,HH,0,TEX.concrete,1.6,.16,[[0.6,1.6]]);                    // west end: elevator alcove opening — actually put elevator ON the wall; close it
wall("z",0,2.2,18,HH,0,TEX.concrete,1.6,.16,[[.65,1.55]]);                  // east end: stairwell door gap
// (removed floating wainscot band that read as a panel across the doors)
baseboard("x",0,18,2.2,-1); baseboard("x",0,18,0,1);

/* corridor lights: 3 fluorescents, one near 8007 flickering */
const flickers=[];
for(const [x,fl] of [[3.2,false],[9,false],[14.8,true]]){ const f=mkFluorescent(); f.position.set(x,HH-.12,1.1); scene.add(f); if(fl)flickers.push(f); }

/* elevator (focal, west end) + mailboxes */
const elev=mkElevator(); elev.position.set(.09,0,1.1); elev.rotation.y=Math.PI/2; scene.add(elev);
addCollider(.12,1.1,.3,1.8);
interact(elev,"Call the elevator",()=>{
  if(GS.elevG||GS.elev21){ AU.ding(); openElev("floor8"); }
  else { AU.rattle(); say(null,"The button stays dark. The car brought him up tonight; it isn't coming back for him."); }
});
const mail=mkMailboxes(); mail.position.set(1.2,0,.1); scene.add(mail);
addCollider(1.2,.12,1.45,.25);
interact(mail,"Mailboxes",()=>say(null,"8001 is overflowing. He stopped collecting it months ago."));
/* radiator mid-corridor + garbage bags by 8004 (rule of lived-in) */
const rad=mkRadiator(); rad.position.set(13.4,0,.15); scene.add(rad);
{ const gb=group(); for(let i=0;i<3;i++){ const b=new THREE.Mesh(new THREE.SphereGeometry(.24,7,6),new THREE.MeshLambertMaterial({color:0x22261f}));
  b.scale.y=.7; b.position.set(i*.3-.3,.17,Math.random()*.1); gb.add(b);} gb.position.set(12.4,0,.3); scene.add(gb);
  addCollider(12.4,.3,.9,.5); interact(gb,"Garbage bags",()=>say(null,"Someone's week, left in the hall.")); }
/* EXIT sign over east door */
{ const s=tex((g,sz)=>{g.fillStyle="#1a0d0a";g.fillRect(0,0,sz,sz);g.fillStyle="#a83828";g.font="bold 70px Courier New";g.textAlign="center";g.fillText("EXIT",sz/2,sz/2+22);},128);
  const p=new THREE.Mesh(new THREE.PlaneGeometry(.55,.22),new THREE.MeshBasicMaterial({map:s})); p.position.set(17.9,2.35,1.1); p.rotation.y=-Math.PI/2; scene.add(p); }

/* corridor fake doors 8002–8006 on the south wall */
const doorKnocks={};
const knocked=num=>(doorKnocks[num]=(doorKnocks[num]||0)+1);
let tvSlit=null;
const doorBehav={
  "8002":()=>{ AU.rattle(); const n=knocked("8002"); AU.tvMurmur&&AU.tvMurmur();
    if(n===1)say(null,"Locked. A television murmurs behind it — a laugh track for no one.");
    else if(n===2)say(null,"The laugh track stops. Someone in there has turned it down to listen.");
    else say(null,"Locked. The television comes back, a little louder than before."); },
  /* corridor dressing is added right after the door table via dressFloor8() below */
  "8003":()=>{ AU.rattle(); const n=knocked("8003");
    if(n===1)say(null,"Locked. Silence. The kind that's listening.");
    else if(n===2){ AU.creak(); say(null,"A floorboard gives, just behind the door. Then it thinks better of it."); }
    else say(null,"Nothing. Whoever stood there is still standing there."); },
  "8005":()=>{ AU.rattle(); const n=knocked("8005");
    if(n===1)say(null,"Locked. The knob is cold.");
    else say(null,"Post for three different names is jammed under the door. None of them his. None of them hers."); },
  "8006":()=>{ AU.rattle(); const n=knocked("8006");
    if(n===1)say(null,"Locked. Dust on the threshold. Nobody's crossed it in years.");
    else say(null,"Through the keyhole: a hallway laid out exactly like his own, with every piece of furniture under a sheet."); }
};
{ // signs of life at the doors: television light under 8002, post under 8005
  tvSlit=new THREE.Mesh(new THREE.PlaneGeometry(.74,.07),new THREE.MeshBasicMaterial({color:0x7a9ab8,transparent:true,opacity:.4}));
  tvSlit.rotation.x=-Math.PI/2; tvSlit.position.set(3.4,.016,.2); scene.add(tvSlit);
  for(let i=0;i<3;i++){ const env=new THREE.Mesh(new THREE.PlaneGeometry(.22,.11),M.paper); env.rotation.x=-Math.PI/2; env.rotation.z=.4*i-.3; env.position.set(9.45+i*.13,.016+i*.002,.24+i*.03); scene.add(env); } }
const doorXs={"8002":3.4,"8003":5.4,"8004":7.4,"8005":9.6,"8006":11.6};
let note8004Given=false, note8004Mesh=null;
for(const num of["8002","8003","8004","8005","8006"]){
  const d=mkDoor(plateTex(num)); d.position.set(doorXs[num]-.45,0,.1); scene.add(d);
  doorTrim(doorXs[num],0,.12);
  const fr=box(1.06,.08,.1,M.woodDark); fr.position.set(doorXs[num],2.09,.1); scene.add(fr);
  if(num==="8004"){
    note8004Mesh=new THREE.Mesh(new THREE.PlaneGeometry(.32,.42),new THREE.MeshLambertMaterial({map:TEX.noteSmall,side:THREE.DoubleSide}));
    note8004Mesh.position.set(7.4,1.35,.2); note8004Mesh.visible=false; scene.add(note8004Mesh);
    const ni=interact(note8004Mesh,"Read the page on 8004",()=>{
      collectNote("n_8004"); AU.paper(); openNote("n_8004"); checkObjective();
    });
    d.userData.homeX=d.position.x; d.userData.noteDoor=true;
    interact(d,"Knock on 8004",()=>{
      if(note8004Given){ openNote("n_8004"); collectNote("n_8004"); return; }
      AU.knock(); note8004Given=true; note8004Mesh.visible=true;
      d.position.x=d.userData.homeX-.35; note8004Mesh.position.x=7.05;
      say(null,"8004 slides open a few inches. A page in his own handwriting is pinned to the door.");
    });
  } else interact(d,`Knock on ${num}`,doorBehav[num]);
}
/* doormats at two doors */
for(const x of[doorXs["8003"],doorXs["8006"]]){ const m=box(.7,.02,.4,new THREE.MeshLambertMaterial({color:0x3a3226})); m.position.set(x,.011,.5); scene.add(m); }

/* stairwell door, east end (slice exit) */
const stairDoor=mkDoor(); stairDoor.position.set(17.92,0,.65); stairDoor.rotation.y=-Math.PI/2; scene.add(stairDoor);
doorTrim(17.92,0,1.1,Math.PI/2);
/* ── corridor dressing: a runner going threadbare, sconces mostly dead, the drip that owns the 8th floor ── */
{ const runner=new THREE.Mesh(new THREE.PlaneGeometry(16,1.1),new THREE.MeshLambertMaterial({color:0x3a2226}));
  runner.rotation.x=-Math.PI/2; runner.position.set(9,.013,1.1); scene.add(runner);
  const trim1=new THREE.Mesh(new THREE.PlaneGeometry(16,.08),new THREE.MeshLambertMaterial({color:0x574038}));
  trim1.rotation.x=-Math.PI/2; trim1.position.set(9,.014,.52); scene.add(trim1);
  const trim2=trim1.clone(); trim2.position.z=1.68; scene.add(trim2);
  for(const [sx,lit] of[[4.3,false],[9.5,true],[14.5,false]]){
    const sc=mkSconce(); sc.position.set(sx,2.05,.1); scene.add(sc);
    if(lit){ const sl=new THREE.PointLight(0xc89858,.5,4.5,1.8); sl.position.set(sx,2.15,.4); scene.add(sl); } }
  const hc=mkHoseCab(); hc.position.set(15.2,1.5,2.14); hc.rotation.y=Math.PI; scene.add(hc);
  interact(hc,"FIRE HOSE — break glass",()=>say(null,"The glass is already cracked. The hose inside has perished into one solid coil. Some emergencies outlast their equipment."));
  // the drip: ceiling stain, bucket, ring of water — the floor8 drip sound made flesh
  const stainTex=tex((g,s)=>{ g.clearRect(0,0,s,s);
    for(let i=0;i<7;i++){ const r=18+Math.random()*26, x=s/2+(Math.random()-.5)*44, y=s/2+(Math.random()-.5)*44;
      const gr=g.createRadialGradient(x,y,r*.2,x,y,r);
      gr.addColorStop(0,"rgba(58,50,40,.55)"); gr.addColorStop(.7,"rgba(48,42,34,.3)"); gr.addColorStop(1,"rgba(48,42,34,0)");
      g.fillStyle=gr; g.beginPath(); g.arc(x,y,r,0,7); g.fill(); }
    g.strokeStyle="rgba(70,60,46,.5)"; g.lineWidth=2; g.beginPath(); g.arc(s/2,s/2,52,0,7); g.stroke(); },128);
  const stain=new THREE.Mesh(new THREE.PlaneGeometry(1.4,1.4),new THREE.MeshLambertMaterial({map:stainTex,transparent:true,depthWrite:false}));
  stain.rotation.x=Math.PI/2; stain.position.set(11.2,2.685,1.6); scene.add(stain);
  const bucket=new THREE.Mesh(new THREE.CylinderGeometry(.17,.13,.3,10,1,true),new THREE.MeshLambertMaterial({map:TEX.metal,side:THREE.DoubleSide}));
  bucket.position.set(11.2,.15,1.6); scene.add(bucket); addCollider(11.2,1.6,.4,.4);
  { const hp=new THREE.Mesh(new THREE.BoxGeometry(.4,.34,.4),new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));
    hp.position.y=.02; bucket.add(hp); }
  const bw=new THREE.Mesh(new THREE.CircleGeometry(.13,10),new THREE.MeshLambertMaterial({color:0x18242a}));
  bw.rotation.x=-Math.PI/2; bw.position.set(11.2,.26,1.6); scene.add(bw);
  interact(bucket,"A bucket, half full",()=>say(null,"Someone put it here months ago and the ceiling has been keeping time into it ever since."));
}
addCollider(17.9,1.1,.2,1.0,"stair");
interact(stairDoor,"Stairwell",()=>{
  AU.rattle();
  if(inv.has("key_restock")) say(null,"Bolted since the eighties. But listen — the elevator shaft is humming. The car woke up when the key dropped.");
  else say(null,"Bolted from this side. Twenty floors of dark he has no business with tonight.");
});

/* ============ FLAT SHELLS ============ */
function flatShell(ox,mirror,skipWest){
  const X=x=>ox+(mirror?9-x:x); const S=2.2,N=9.2;
  const wallT=mirror?TEX.wallpaperOld:TEX.wallpaper;
  const floorT=mirror?TEX.planksOld:TEX.woodFloor;
  const tint=mirror?0xb9c2c8:null;
  floorPlane(ox+4.5,(S+N)/2,9,7,floorT,1.0);
  ceilPlane(ox+4.5,(S+N)/2,9,7,H);
  // outer walls (west & east & north)
  if(skipWest){
    // shared party wall already built by neighbour flat — add an interior wallpaper skin so no z-fight
    const p=new THREE.Mesh(new THREE.PlaneGeometry(N-S,H),surf(wallT,N-S,H,.6,tint));
    p.rotation.y=Math.PI/2; p.position.set(ox+.09,H/2,(S+N)/2); scene.add(p);
  } else {
    wall("z",S,N,ox,H,0,wallT,.6,.16);
  }
  wall("z",S,N,ox+9,H,0,wallT,.6,.16);
  wall("x",ox,ox+9,N,H,0,wallT,.6,.16);
  // interior south skin (over corridor wall) for wallpaper — thin panels either side of the door gap
  const dg=mirror?doorGap8007:doorGap8001;
  for(const seg of [[ox,dg[0]],[dg[1],ox+9]]){ const len=seg[1]-seg[0]; if(len<.05)continue;
    const p=new THREE.Mesh(new THREE.PlaneGeometry(len,H),surf(wallT,len,H,.6,tint)); p.position.set((seg[0]+seg[1])/2,H/2,S+.085); scene.add(p); }
  // entry divider z=3.8 with doorway
  const doorAt=mirror?[X(2.9),X(2.0)].sort((a,b)=>a-b):[2.0+ox,2.9+ox];
  wall("x",ox,ox+9,3.8,H,0,wallT,.6,.14,[doorAt]);
  // bedroom/kitchen divider z=7.0: bedroom door + kitchen opening
  const bd=mirror?[X(2.9),X(2.0)].sort((a,b)=>a-b):[ox+2.0,ox+2.9];
  const ko=mirror?[X(7.6),X(5.8)].sort((a,b)=>a-b):[ox+5.8,ox+7.6];
  wall("x",ox,ox+9,7.0,H,0,wallT,.6,.14,[bd,ko]);
  // bedroom/kitchen divider x
  wall("z",7.0,9.2,ox+4.5,H,0,wallT,.6,.14);
  baseboard("x",ox,ox+9,N,-1); baseboard("z",S,N,ox,1); baseboard("z",S,N,ox+9,-1); baseboard("x",ox,ox+9,S,1);
  return {X};
}
const F1=flatShell(0,false);
const F7=flatShell(9,true,true);

/* --- 8001 front door (hinged, functional) --- */
let phoneAnswered=false, door8001Open=false;
const d8001=mkDoor(plateTex("8001")); d8001.position.set(doorGap8001[0],0,2.2); scene.add(d8001);
doorTrim(doorGap8001[0]+.45,0,2.2);
const c8001=addCollider(1.5,2.2,1.0,.14,"door8001");
const ix8001=interact(d8001,"Front door",()=>{
  if(!phoneAnswered){ AU.rattle(); say("THOMAS","Locked. I locked it. The phone is still ringing."); return; }
  if(!door8001Open){ AU.creak(); door8001Open=true; c8001.on=false; ix8001.prompt="Front door";
    say(null,"The corridor. Seven doors. Six lives he never knew — and one that knows him."); setObjective("Find flat <b>8007</b> — the far end of the corridor. Knock as you go."); }
});

/* --- 8007 front door (opens on knock) --- */
let door8007Open=false;
const d8007=mkDoor(plateTex("8007")); d8007.position.set(doorGap8007[0],0,2.2); scene.add(d8007);
doorTrim(doorGap8007[0]+.45,0,2.2);
const c8007=addCollider(16.5,2.2,1.0,.14,"door8007");
const ix8007=interact(d8007,"Knock on 8007",()=>{
  if(door8007Open)return;
  AU.knock();
  later(()=>{ AU.creak(); door8007Open=true; c8007.on=false; ix8007.enabled=false; dread=Math.min(1,dread+.3);
    say(null,"No hand touches it. The door of 8007 swings open on its own.");
    setObjective("Search <b>8007</b> — Eileen's old flat. She said: <b>find the note.</b> No lamp works in there — torch <b>[F]</b>.");
  },900);
});
/* animate doors opening (rotation) in tick */

/* ============ 8001 DRESSING ============ */
/* living: chair(wake) + side table + phone + pills, shelf half-empty W wall, radiator, photos */
const wakeChair=mkChair(); at(wakeChair,2.3,0,5.4,Math.PI+.26); addCollider(2.3,5.4,.5,.5);
const sideT=mkTable(.6,.5,.6); at(sideT,3.15,0,5.35,0); addCollider(3.15,5.35,.6,.5);
const phone1=mkPhone(); at(phone1,3.15,.65,5.3,-.4);
const pb1=mkPillBottle(); at(pb1,2.92,.65,5.56); const pb2=mkPillBottle(); at(pb2,2.98,.65,5.44,.6);
interact(pb1,"His medication",()=>say("THOMAS","One for the sleep. One for the things I see when I don't."));
const shelf1=mkShelf(false); at(shelf1,0.28,0,5.2,Math.PI/2); addCollider(.28,5.2,.36,.95);
interact(shelf1,"Bookshelf",()=>say("THOMAS","Half empty. Her half. I keep meaning to spread mine out. I don't."));
const rad1=mkRadiator(); at(rad1,4.6,0,3.96,Math.PI); // against entry divider, living side
/* where the photograph used to hang: a paler patch and a bare nail. hangFrame(true) puts the restored frame back here. */
const PHOTO_SPOT={x:5.5,y:1.55,z:3.9};
const photoWall=group();
{ const patch=new THREE.Mesh(new THREE.PlaneGeometry(.34,.42),new THREE.MeshBasicMaterial({color:0xd8cfb4,transparent:true,opacity:.16,depthWrite:false})); photoWall.add(patch);
  const nail=box(.012,.012,.03,M.metalDark); nail.position.set(0,.17,.012); photoWall.add(nail); }
photoWall.position.set(PHOTO_SPOT.x,PHOTO_SPOT.y,3.875); photoWall.rotation.z=.06; scene.add(photoWall);
const ixPhotoWall=interact(photoWall,"A paler patch on the wallpaper",()=>{ say("THOMAS","Us. On the ledge. The roof. It hung here — before the phone calls, the police visits. Before I had to search for her."); dread=Math.min(1,dread+.1); });
/* (face-down frame is built in the Ending-B props block below) */
/* living lamp — warm, ON (he fell asleep with it on) */
const lamp1=mkCeilingLamp(0xc8a070,true,.95,6.5); lamp1.position.set(2.8,H,5.2); scene.add(lamp1);
/* entry sconce OFF */
const sc1=mkSconce(false); sc1.position.set(3.4,1.7,2.31); scene.add(sc1);

/* bedroom (x 0..4.5, z 7..9.2) */
const bed1=mkBed(false); at(bed1,1.1,0,8.1,Math.PI/2); addCollider(1.1,8.1,2.0,1.1);
const ns1=mkNightstand(); at(ns1,2.35,0,8.85,Math.PI); addCollider(2.35,8.85,.5,.5);
interact(ns1,"Her nightstand is gone",()=>say("THOMAS","One nightstand. There used to be two. I gave hers away in month three. I regret it every night."));
const ward1=mkWardrobe(true); at(ward1,3.75,0,8.78,Math.PI); addCollider(3.75,8.78,1.4,.7);
/* kitchenette (x 4.5..9, z 7..9.2): run along north wall */
const cs=mkCounterSink(1.5); at(cs,5.6,0,8.85,Math.PI); addCollider(5.6,8.85,1.5,.65);
const stove1=mkStove(); at(stove1,6.9,0,8.85,Math.PI); addCollider(6.9,8.85,.65,.65);
const fridge1=mkFridge(); at(fridge1,8.4,0,8.8,Math.PI); addCollider(8.4,8.8,.75,.62);
interact(fridge1,"Refrigerator",()=>say("THOMAS","One plate. One cup. You can count a year in dishes."));
const kt=mkTable(.8,.8,.72); at(kt,5.6,0,7.6); addCollider(5.6,7.6,.8,.8);
const kc=mkChair(); at(kc,6.2,0,7.6,-Math.PI/2); addCollider(6.2,7.6,.45,.45);
/* cold under-cabinet glow */
{ const L=new THREE.PointLight(0x9ab0c0,.35,2.5,2); L.position.set(5.6,1.0,8.7); scene.add(L); }

/* ============ 8007 DRESSING (mirrored, one decade staler) ============ */
/* entry: telephone table + landline (dial) + weak sconce */
const telT=mkTable(.55,.4,.75,M.woodDark); at(telT,15.4,0,2.75,0); addCollider(15.4,2.75,.6,.45);
const phone7=mkPhone(); at(phone7,15.4,.78,2.75,.3);
interact(phone7,"Eileen's landline",()=>{ openDial(); });
// (removed lit sconce lamp beside the 8007 door)
/* living: two FULL bookshelves against interior wall (x=13.5 divider region → use west living wall x=9 side? mirrored: use wall x=18? Doc: interior wall). Place against north living divider z=7 facing south */
const shelf7a=mkShelf(true); at(shelf7a,12.75,0,6.7,Math.PI); addCollider(12.75,6.7,.95,.36);
const shelf7b=mkShelf(true); at(shelf7b,13.75,0,6.7,Math.PI); addCollider(13.75,6.7,.95,.36);
const pageCheck=()=>{ if(collected.has("p10")&&collected.has("p34")&&collected.has("p56"))
  setObjective("All three pages. <b>Dial the number</b> — Eileen's landline."); };
interact(shelf7b,"Her books — one is bookmarked",()=>{ collectNote("p10"); AU.paper(); openNote("p10"); pageCheck(); });
{ const tab=new THREE.Mesh(new THREE.PlaneGeometry(.05,.12),M.paper); tab.position.set(13.6,1.32,6.575); tab.rotation.y=Math.PI; scene.add(tab); }
interact(shelf7a,"Full bookshelf",()=>say("THOMAS","Every spine is hers. This is what she looked like before me."));
/* dining table + 2 chairs, one pulled out */
const dtable=mkTable(1.1,.8,.74); at(dtable,13.2,0,5.2); addCollider(13.2,5.2,1.1,.8);
const dc1=mkChair(); at(dc1,13.2,0,4.6,0); addCollider(13.2,4.6,.45,.45);
const dc2=mkChair(); at(dc2,13.5,0,5.95,Math.PI-.5); addCollider(13.5,5.95,.45,.45); // pulled out, askew — as if someone just left
const grief=mkNote(); grief.position.set(13.2,.78,5.2); grief.rotation.z=.2; scene.add(grief);
interact(grief,"A long note in his handwriting",()=>{ collectNote("n_grief"); AU.paper(); openNote("n_grief"); });
/* boxes: wall row + one mid-floor cluster (page 34 in pile) */
const pile1=mkBoxPile(4); at(pile1,17.1,0,5.6,.3); addCollider(17.1,5.6,1.1,.9);
const pile2=mkBoxPile(5); at(pile2,14.3,0,4.45,-.4); addCollider(14.3,4.45,1.1,.9); // clear of the entry divider (z 3.8) and the doorway
{ // labels in her hand, and the one box he keeps opening
  const lbl=(t)=>decal(tex((g,s)=>{ g.clearRect(0,0,s,s); g.fillStyle="#3a3226"; g.font="bold 34px Courier New";
    g.textAlign="center"; g.fillText(t,s/2,s/2+12); },256),.34,.11);
  const l1=lbl("BOOKS"); l1.position.set(16.9,.5,5.05); l1.rotation.y=Math.PI+.3; scene.add(l1);
  const l2=lbl("WINTER"); l2.position.set(17.35,.85,5.5); l2.rotation.y=Math.PI+.3; scene.add(l2);
  const l3=lbl("KITCHEN"); l3.position.set(14.05,.5,3.97); l3.rotation.y=Math.PI-.4; scene.add(l3);
  const ob=group(); const obm=box(.5,.34,.44,M.cardboard); obm.position.y=.17; ob.add(obm);
  for(const [fx,fr] of[[-.24,-1.9],[.24,1.9]]){ const flap=box(.22,.02,.44,new THREE.MeshLambertMaterial({color:0x5c4a30}));
    flap.position.set(fx,.36,0); flap.rotation.z=fr; ob.add(flap); }
  const cloth=box(.34,.06,.3,new THREE.MeshLambertMaterial({color:0x5a4a52})); cloth.position.set(-.04,.36,.02); cloth.rotation.y=.4; ob.add(cloth);
  const bk=box(.2,.05,.14,new THREE.MeshLambertMaterial({color:0x4a3428})); bk.position.set(.1,.39,-.06); bk.rotation.y=-.3; ob.add(bk);
  at(ob,16.9,0,4.5,.9); addCollider(16.9,4.5,.6,.55); // beside the wall pile, clear of the entry doorway (x 15.1–16.0)
  interact(ob,"An opened box",()=>say("THOMAS","Her scarf. A paperback with her place still kept. I open a box, any box, and I look for her in it."));}
interact(pile2,"Half-packed boxes",()=>{ collectNote("p34"); AU.paper(); openNote("p34"); pageCheck(); });
{ const tab=new THREE.Mesh(new THREE.PlaneGeometry(.14,.1),M.paper); tab.rotation.x=-Math.PI/2.3; tab.rotation.z=.4; tab.position.set(14.2,1.08,4.35); scene.add(tab); }
interact(pile1,"Boxes against the wall",()=>say(null,"Taped, labeled in her hand: KITCHEN — BOOKS — WINTER. The move into 8001, after they married. She never unpacked the last of these."));
/* bedroom mirrored (x 13.5..18... actually mirrored bedroom sits x 13.5..18): stripped bed, open wardrobe, TWO nightstands, page 56 in one */
const bed7=mkBed(true); at(bed7,16.88,0,8.1,-Math.PI/2); addCollider(16.88,8.1,2.0,1.1);
const ns7a=mkNightstand(); at(ns7a,17.4,0,8.95,Math.PI); addCollider(17.4,8.95,.5,.5);
const ns7b=mkNightstand(); at(ns7b,17.4,0,7.25,0); addCollider(17.4,7.25,.5,.5);
interact(ns7a,"Nightstand — the drawer is stuck",()=>{ AU.burst(.2,400,.3,1); collectNote("p56"); openNote("p56"); pageCheck(); });
{ const tab=new THREE.Mesh(new THREE.PlaneGeometry(.1,.05),M.paper); tab.position.set(17.4,.42,8.69); tab.rotation.y=Math.PI; scene.add(tab); } // caught in the jammed drawer's front (was hanging in mid-air at the foot of the bed)
interact(ns7b,"Nightstand",()=>say(null,"Both of them, here. Nobody took one away in this flat."));
const ward7=mkWardrobe(true); at(ward7,13.98,0,8.2,Math.PI/2); addCollider(13.98,8.2,.85,1.4);
interact(ward7,"Wardrobe, open and empty",()=>say(null,"Hangers. Dust. The shape of clothes that left."));
/* kitchenette mirrored (x 9..13.5): fridge carries THE note */
const fridge7=mkFridge(); at(fridge7,9.7,0,8.8,Math.PI); addCollider(9.7,8.8,.75,.62);
const fnote=new THREE.Mesh(new THREE.PlaneGeometry(.16,.2),M.paper); fnote.position.set(9.7,1.35,8.47); fnote.rotation.y=Math.PI; scene.add(fnote);
{ const mag=new THREE.Mesh(new THREE.CylinderGeometry(.015,.015,.01,8),new THREE.MeshLambertMaterial({color:0x7a2a22})); mag.rotation.x=Math.PI/2; mag.position.set(9.7,1.43,8.46); scene.add(mag); }
interact(fnote,"A note on the fridge",()=>{ collectNote("n_fridge"); AU.paper(); openNote("n_fridge");
  if(!(collected.has("p10")&&collected.has("p34")&&collected.has("p56")))
    setObjective("Her numbered pages: <b>the bookshelf · the half-packed boxes · the jammed drawer.</b> All in this flat."); });
interact(fridge7,"Her refrigerator",()=>say(null,"Unplugged. Propped open with a spoon so it wouldn't grow anything. She thought of things like that."));
const cs7=mkCounterSink(1.5); at(cs7,12.4,0,8.85,Math.PI); addCollider(12.4,8.85,1.5,.65);
const stove7=mkStove(); at(stove7,11.1,0,8.85,Math.PI); addCollider(11.1,8.85,.65,.65);
/* living room proper (ref SH2 flat 205: covered furniture, one chair alone in the middle of the room) */
{ const sofa=group(); const sheet=new THREE.MeshLambertMaterial({color:0x8f8878});
  const body=box(1.9,.62,.85,sheet); body.position.y=.34; sofa.add(body);
  const back=box(1.86,.48,.22,sheet); back.position.set(0,.7,-.32); back.rotation.x=-.12; sofa.add(back);
  for(const ax of[-.83,.83]){ const arm=box(.24,.28,.8,sheet); arm.position.set(ax,.66,0); sofa.add(arm); }
  const hem=box(1.98,.44,.88,new THREE.MeshLambertMaterial({color:0x746d5d})); hem.position.y=.2; sofa.add(hem);
  for(const fx of[-.5,.25,.7]){ const fold=box(.045,.52,.87,new THREE.MeshLambertMaterial({color:0x7d7666}));
    fold.position.set(fx,.32,0); sofa.add(fold); }
  at(sofa,10.6,0,5.9,Math.PI-.06); addCollider(10.6,5.9,2.1,1.0);
  interact(sofa,"A sofa under a dust sheet",()=>say(null,"The sheet has settled into the shape beneath it. Nobody has sat here in a year, and the sheet remembers that too."));
  const lc=mkChair(); at(lc,12.6,0,5.0,2.4); addCollider(12.6,5.0,.5,.5);
  interact(lc,"A chair, alone in the room",()=>say("THOMAS","Facing the boxes. Someone sat here deciding what was worth keeping. Then stopped deciding."));
  const fl7=group(); { const pole=box(.04,1.5,.04,M.metalDark); pole.position.y=.75; fl7.add(pole);
    const base7=new THREE.Mesh(new THREE.CylinderGeometry(.16,.18,.04,10),M.metalDark); base7.position.y=.02; fl7.add(base7);
    const shade7=new THREE.Mesh(new THREE.CylinderGeometry(.14,.2,.24,10,1,true),new THREE.MeshLambertMaterial({color:0x6a5c42,side:THREE.DoubleSide})); shade7.position.y=1.56; fl7.add(shade7); }
  at(fl7,9.55,0,6.55,0); addCollider(9.55,6.55,.4,.4);
  const kt7=mkTable(.8,.8,.72); at(kt7,12.4,0,7.62); addCollider(12.4,7.62,.8,.8);
  { const cup=new THREE.Mesh(new THREE.CylinderGeometry(.045,.04,.09,8),new THREE.MeshLambertMaterial({color:0xc8c0b0})); cup.position.set(12.25,.77,7.6); scene.add(cup); } }
/* old papers */
const op=mkNote(); op.position.set(12.4,.005,4.3); op.rotation.z=1.2; scene.add(op);
interact(op,"Loose papers",()=>say(null,"Grocery lists. A dentist's number. The archaeology of an ordinary life."));
/* NO ceiling light in 8007 — flashlight territory. Sconce only. */

/* reward drop items (hidden until dialed) */
const piece1=mkPiece(); piece1.position.set(15.0,.03,3.1); piece1.visible=false; scene.add(piece1);
const keyR=mkKey(); keyR.position.set(15.7,.03,3.2); keyR.rotation.y=1; keyR.visible=false; scene.add(keyR);
const ixPiece=interact(piece1,"Take Puzzle Piece #1",()=>{ piece1.visible=false; ixPiece.enabled=false; give("piece1","🧩","PIECE #1"); checkObjective(); }); ixPiece.enabled=false;
const ixKey=interact(keyR,"Take the Old Restock key",()=>{ keyR.visible=false; ixKey.enabled=false; give("key_restock","🗝","RESTOCK"); checkObjective(); }); ixKey.enabled=false;

/* The Figure (glimpse after puzzle solved, corridor west end) */
const figure=mkFigure(); figure.position.set(1.2,0,1.1); figure.visible=false; _sceneAdd(figure);
let figureShown=false, figureT=0;

/* ---------------- Notes & journal (hand-authored, per docs) ---------------- */
const NOTES={
  n_8004:{title:"JOURNAL · THE DOOR OF 8004",body:
`They keep asking me how I'm <em>holding up</em>. As if grief were a weight you carry in your arms, and not the floor going out from under every room you enter.

The first month I called the precinct every morning. The desk sergeant learned my voice. <em>"No news, Mr. Reed."</em> By the third month he stopped saying my name.

I printed four hundred flyers. Her face looks wrong on them. Photocopies eat the eyes first.

If you are reading this: I did look for her. Whatever else is true — I looked.

— T.R.`},
  n_grief:{title:"A LONG NOTE, ON EILEEN'S TABLE",body:
`The detective cost me two months' pay and gave me a folder. Inside the folder: places she wasn't.

I stood in the station where they said a woman like her bought a ticket. I asked strangers. You learn the exact face people make when they decide you're broken — the kindness with a lock on it.

The doctor adjusted the dosage again. He says the phone isn't ringing. He says nobody rings that line.

It rang this morning. It was her voice. She said <em>find the note</em>.

So I'm in her old flat, going through her pages like a thief, because giving up feels like a second funeral and I have not survived the first one yet.

— T.R.`},
  n_fridge:{title:"ON THE REFRIGERATOR · HER HANDWRITING",body:
`<div class="digits">10 — 34 — 56 w</div>
Three page numbers and a small “w” — her mark for the writing notebook. Read them in this order.

<em>Pages,</em> Thomas thinks. <em>She always talked in pages.</em>

She never carried the writing notebook up the corridor to 8001. She kept coming back here to write in it — before the move, and long after. Its pages are still here: in the books, in the boxes, in the drawer she always jammed.`},
  p10:{title:"HER NOTES · PAGE 10",body:
`<em>"…the super swears the wiring is fine but the lamp still hums like a wasp. T. says he'll fix it. T. says a lot of things at</em> nine seven six <em>o'clock and forgets them by morning, which is one of the reasons I</em> — "

<div class="digits">9 7 6</div>
The rest of the page is water-blurred. The number is circled. Twice.`},
  p34:{title:"HER NOTES · PAGE 34",body:
`<em>"…moving down the corridor and it may as well be three countries. Boxes: kitchen, books, winter. Things I am not taking:</em> three four five <em>reasons to stay alone."</em>

<div class="digits">3 4 5</div>
Underlined so hard the pen tore the paper.`},
  p56:{title:"HER NOTES · PAGE 56",body:
`<em>"…if I ever go quiet, it will not be because I stopped. Some things end at</em> six one five <em>and it isn't anybody's fault. Remember the ledge. Remember I chose every minute."</em>

<div class="digits">6 1 5</div>
The drawer she always jammed. She knew he'd be the one to open it.`},
};
const JOURNAL_ORDER=["n_8004","n_grief","n_fridge","p10","p34","p56"];
const collected=new Set();
const TONIGHT_PAGES=["n_grief","n_threshold","n_roof","n_terrace"];
function collectNote(id){ if(collected.has(id))return;
  if(TONIGHT_PAGES.includes(id)&&!TONIGHT_PAGES.some(n=>collected.has(n)))later(()=>say("THOMAS","My handwriting. Tonight, written down already. I don't remember writing it.",5200),500); collected.add(id); toast("Journal updated — TAB"); renderJournal(); }

/* ---------------- Inventory ---------------- */
const inv=new Set(); const invMeta={};
function give(id,ic,lbl){ inv.add(id); invMeta[id]={ic,lbl}; AU.key(); toast(lbl+" acquired"); renderInv(); }
function itemIcon(id){
  const paths=id.startsWith("piece")?'<path d="M6 4h5v4a3 3 0 1 1 0 6v6H4v-6h4a3 3 0 1 0 0-6H6z"/>':id==="photo"?'<rect x="3" y="3" width="18" height="18"/><circle cx="9" cy="9" r="2"/><path d="m5 19 5-6 4 4 3-4 3 6"/>':'<circle cx="8" cy="8" r="5"/><path d="m12 12 9 9m-3-3 3-3m-6 0 3-3"/>';
  return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5">${paths}</svg>`;
}
function renderInv(){ const el=$("inv"); el.innerHTML="";
  const ids=[...inv]; for(let i=0;i<Math.max(6,ids.length);i++){ const s=document.createElement("div"); s.className="slot"+(ids[i]?" full":"");
    if(ids[i]){ s.innerHTML=`<div class="ic">${itemIcon(ids[i])}</div>${invMeta[ids[i]].lbl}`; } el.appendChild(s);} }
renderInv();

/* ---------------- UI: subtitles / objective / toast / overlays ---------------- */
let subTimer=null, speech=null, subSeq=0, pageTimer=null;
/* Long lines are shown a sentence or two at a time so a subtitle never runs past two lines. */
function subChunks(text){ if(text.includes("<")||text.length<=110)return [text];
  const parts=text.match(/[^.!?…]+[.!?…]+["”’']?\s*|[^.!?…]+$/g)||[text]; const out=[]; let cur="";
  for(const p of parts){ if(cur&&(cur+p).length>110){ out.push(cur.trim()); cur=p; } else cur+=p; }
  if(cur.trim())out.push(cur.trim()); return out; }
function say(who,text,dur,after){
  if(phoneTalking&&!after)return;
  const el=$("subtitle"); const seq=++subSeq;
  const readingTime=dur||Math.max(2600,text.length*55);
  const shownAt=performance.now();
  const head=who?`<span class="who">${who}</span>`:"", chunks=subChunks(text), len=chunks.reduce((a,c)=>a+c.length,0)||1;
  function hideAfter(ms){
    clearTimeout(subTimer);
    subTimer=later(()=>{ if(seq===subSeq)el.innerHTML=""; },ms);
  }
  // pages the line across `span` ms, each page for its share of the time; the last page stays until hideAfter clears it
  function page(span){ clearTimeout(pageTimer); let i=0;
    const step=()=>{ if(seq!==subSeq)return; el.innerHTML=head+chunks[i]; const d=span*chunks[i].length/len; i++; if(i<chunks.length)pageTimer=later(step,d); };
    step(); }
  function fallback(){
    AU.burst(.05,who?900:520,.035,1.5);
    if(after)later(after,readingTime);
  }
  speech?.stop(.025);
  page(readingTime);
  hideAfter(readingTime);
  speech=recordings.play("/audio/voice/"+lineId(who,text)+".mp3",{
    volume:.8,phone:speakerKey(who)==="EILEEN",
    onStart:secs=>{ clearTimeout(subTimer); if(chunks.length>1&&secs>0)page(secs*1000); },   // the clip sets the pace of the pages
    onEnd:()=>{
      hideAfter(Math.max(350,readingTime-(performance.now()-shownAt)));
      if(after)later(after,250);
    },
    onError:fallback,
  });
  if(!speech)fallback();
}
function afterSpeech(fn,ms){
  const line=speech, timeline=timelineVersion;
  later(()=>{
    if(!line){fn();return;}
    line.finished.then(()=>{if(!disposed&&timeline===timelineVersion)fn();});
  },ms);
}
let curObjective="";
function setObjective(html){ curObjective=String(html).replace(/<[^>]*>/g,""); $("objText").innerHTML=html; $("objective").classList.remove("fadein"); void $("objective").offsetWidth; $("objective").classList.add("fadein"); }
function toast(t){ const el=$("toast"); const d=document.createElement("div"); d.textContent=t; d.className="fadein"; el.appendChild(d); later(()=>d.remove(),3800); }

let uiOpen=null;
function openNote(id){ uiOpen="note"; document.exitPointerLock?.();
  $("noteTitle").textContent=NOTES[id].title; $("noteBody").innerHTML=NOTES[id].body; $("noteOverlay").classList.add("show"); }
function closeNote(){ $("noteOverlay").classList.remove("show"); uiOpen=null; relock(); }
function openJournal(){ uiOpen="journal"; document.exitPointerLock?.(); renderJournal(); $("journalOverlay").classList.add("show"); }
function closeJournal(){ $("journalOverlay").classList.remove("show"); uiOpen=null; relock(); }
function renderJournal(){ const L=$("jList"); L.innerHTML="";
  $("jHead").textContent=`THOMAS — JOURNAL ${STORY_PAGES.filter(id=>collected.has(id)).length}/8`;
  [...STORY_PAGES,...JOURNAL_ORDER.filter(id=>!STORY_PAGES.includes(id))].forEach((id,index)=>{
    if(index===0||index===8){const h=document.createElement("h4"); h.textContent=index===0?"JOURNAL · 5 PAGES + 3 HIDDEN":"EVIDENCE & CORRESPONDENCE"; L.appendChild(h);} const d=document.createElement("div"); const got=collected.has(id);
    d.className="jt"+(got?" got":""); d.textContent=got?NOTES[id].title:"— unread —";
    if(got)d.onclick=()=>{ [...L.children].forEach(c=>c.classList.remove("sel")); d.classList.add("sel");
      $("jRead").innerHTML=NOTES[id].body.replaceAll('<div class="digits">','<div style="font-size:26px;letter-spacing:8px;text-align:center;margin:14px 0;color:#c8a070">'); };
    L.appendChild(d); });
  if(!collected.size)$("jRead").textContent="No entries yet. Thomas hasn't found the words — or the notes."; }

/* dial UI */
let dialed="";
function openDial(){ uiOpen="dial"; document.exitPointerLock?.(); dialed=""; updDial(); $("dialOverlay").classList.add("show");
  if(!collected.has("n_fridge")) say("THOMAS","A dial tone. Waiting. For what number?",3000); }
function closeDial(){ $("dialOverlay").classList.remove("show"); uiOpen=null; relock(); }
function updDial(){ $("dialDisp").textContent=dialed.replace(/(\d{3})(?=\d)/g,"$1-")||"\u00a0"; }
{ const pad=$("dialPad"); "123456789*0#".split("").forEach(k=>{ const b=document.createElement("button"); b.textContent=k;
    b.onclick=()=>{ if(/\d/.test(k)&&dialed.length<9){ dialed+=k; AU.dial(); updDial(); } }; pad.appendChild(b); });
  $("dialClear").onclick=()=>{dialed="";updDial();};
  $("dialHang").onclick=closeDial;
  $("dialCall").onclick=()=>{
    if(dialed===CFG.code){ closeDial(); solvePuzzle(); }
    else { AU.dead(); say(null,"A flat, dead tone. The line doesn't want that number."); dialed=""; updDial(); } }; }
let puzzleSolved=false;
function solvePuzzle(){ if(puzzleSolved)return; puzzleSolved=true;
  AU.blip(920,.4,"sine",.12); 
  later(()=>{ AU.thud(); piece1.visible=true; keyR.visible=true; ixPiece.enabled=true; ixKey.enabled=true;
    dread=Math.min(1,dread+.4);
    say(null,"The line clicks — and something drops behind you. Two somethings, onto her floor.");
    setObjective("Take what fell: <b>Puzzle Piece #1</b> and the <b>Old Restock key</b>.");
  },1400); }
function checkObjective(){
  if(inv.has("piece1")&&inv.has("key_restock")&&!figureShown){
    GS.elevG=true;
    setObjective("Down to the alley. The <b>elevator</b> is running now — ground floor, then the back door.");
    figureShown=true;
    afterSpeech(()=>{
      if(curZone!=="floor8")return;
      figure.visible=true; figure.position.set(1.2,0,1.1); figureT=0; AU.drone(); dread=Math.min(1,dread+.5);
      say(null,"At the far end of the corridor: a shape. Long hair drifting, as if underwater. It does not have a face. It is already leaving.");
    },1200);
  } else if(collected.has("n_8004")&&!door8007Open){
    setObjective("<b>8007</b> is the last door. The far end of the corridor.");
  }
}

/* slice complete */
let startTime=0;
function finishSlice(){ finishGame("TRANSIT — DEBUG END",
  `<em style="color:#a89a7c">Run ended from the debug menu.</em>`); }

/* ---------------- Player, input, collision ---------------- */
const player={x:2.35,z:5.55,yaw:-1.34,pitch:0,vy:0,seated:true,floorY:0};
camera.rotation.order="YXZ";
const keys={};
let rebinding=null;
function escapeAction(mayPause){ if(uiOpen==="note")closeNote(); else if(uiOpen==="dial")closeDial(); else if(uiOpen==="journal")closeJournal(); else if(uiOpen==="elev")closeElev(); else if(uiOpen==="pause")closePause(); else if(mayPause&&!uiOpen&&running)openPause(false); }
addEventListener("keydown",ev=>{
  if(rebinding){ ev.preventDefault();
    if(ev.code!=="Escape"){ for(const a in SET.binds)if(SET.binds[a]===ev.code&&a!==rebinding)SET.binds[a]=SET.binds[rebinding]; SET.binds[rebinding]=ev.code; saveSettings(); }
    rebinding=null; renderBinds(); return; }
  const code=canonKey(ev.code); if(!code)return;
  const e={code,key:ev.key,preventDefault:()=>ev.preventDefault()};
  keys[e.code]=true;
  if(e.code==="Tab"){ e.preventDefault(); if(uiOpen==="journal")closeJournal(); else if(!uiOpen)openJournal(); }
  if(e.code==="KeyE"&&uiOpen==="note"){ keys.KeyE=false; closeNote(); return; }
  if(e.code==="Escape")escapeAction(true);
  if(e.code==="Backquote"||e.code==="F1"||e.code==="F2"||e.key==="`"||e.key==="~"||e.key==="§"){ e.preventDefault(); if(!uiOpen||uiOpen==="debug")toggleDebug(); }
  if(e.code==="Escape"&&uiOpen==="debug")toggleDebug();
  if(e.code==="KeyF"&&!uiOpen&&!player.seated)toggleTorch();
  if(e.code==="KeyH"&&!uiOpen&&running)showHint();
  if(uiOpen==="dial"){ const m=e.code.match(/^(?:Digit|Numpad)(\d)$/); if(m&&dialed.length<9){ dialed+=m[1]; AU.dial(); updDial(); } }
});
addEventListener("keyup",e=>{ const c=canonKey(e.code); if(c)keys[c]=false; });
addEventListener("blur",()=>{ for(const k in keys)keys[k]=false; });
let locked=false, lookReadyAt=0;
listen(document,"pointerlockchange",()=>{ locked=document.pointerLockElement===$("c"); lookReadyAt=performance.now()+180; });
function relock(){ if(running&&!uiOpen)requestLock(); }
listen($("c"),"click",()=>{ if(running&&!uiOpen&&!locked)requestLock(); });
addEventListener("mousemove",e=>{ if(!locked||uiOpen||performance.now()<lookReadyAt)return;
  player.yaw-=e.movementX*.0022; player.pitch-=e.movementY*.0022;
  player.pitch=Math.max(-1.45,Math.min(1.45,player.pitch)); });


/* ════════ Hints, gamepad, touch ════════ */
/* [H] gives a nudge for the current objective; pressing again gives a plainer one. The last level is the answer. */
const HINTS=[
  [/Wake up/,["Press the interact key to stand up."]],
  [/telephone is ringing/,["The phone is on the side table beside the chair.","Face it and press interact."]],
  [/Leave flat 8001/,["The flat's door is in the entry hall, on the far side of the dividing wall.","In the corridor, 8007 is the last door at the far end."]],
  [/Find flat 8007|is the last door/,["Knock on the doors as you pass. One of them answers.","8004 slides open and shows a page. Read it.","Then knock on 8007, at the far end of the corridor."]],
  [/Search 8007/,["Turn the torch on and look in the kitchen.","There is a note under a magnet on her refrigerator."]],
  [/numbered pages/,["Three pages: one in a bookshelf, one in a pile of boxes, one in a bedroom nightstand.","A paper tab sticks out of each hiding place.","Each page hides three digits. The fridge note gives the order to read them in."]],
  [/Dial the number/,["Her landline is on the small table just inside 8007's front door.","The fridge note gives the order: page 10, then 34, then 56.","Each page spells its digits out in the sentence: nine seven six, three four five, six one five."]],
  [/Take what fell/,["Two things dropped onto the floor behind you."]],
  [/Down to the alley|Ground floor|back door/,["The elevator is at the end of the corridor. Take it to G.","In the lobby, the back door is under the REAR ACCESS sign."]],
  [/Restock Door/,["It is the lit door under the gooseneck lamp, at the far end of the alley."]],
  [/Find the generator/,["It stands against the wall under the POWER sign."]],
  [/Follow her/,["Keep moving forward. Standing still lets the dark catch up."]],
  [/Search the boxes|wall symbols/,["Three marks are scratched into the walls. They only show with the torch pointed at them.","Each mark matches a symbol on one box lid. Open only those three.","The marks are a crescent, a triangle and a spiral."]],
  [/21st floor|elevator to 21/,["Go back through the lobby and take the elevator to 21."]],
  [/terrace door/,["The stairs are at the end of the 21st-floor corridor. The roof door is at the top."]],
  [/music box|chime is afloat/,["Four chimes are scattered across the roof. Two notes, one in the restock room and one beside the roof door, give their order.","One chime lies in the dry water tank. The three valves fill it if they are turned in the order the roof-door note gives.","Valves: second, first, third. Chimes: the meter, the wall, the tank, the parapet."]],
  [/dropped from the music box/,["Look at the foot of the music box."]],
  [/ledge/,["It is where the parapet turns, at the far corner of the roof."]],
  [/face-down frame/,["In 8001's living room, by the bookshelf.","The photograph from the ledge goes back into it."]],
  [/safe/,["In 8001's bedroom, inside the wardrobe."]],
  [/Board the train|Go to her\./,["Walk along the platform to her, then to the open train doors."]],
  [/metro|subway|front doors/,["Elevator to G, out through the front doors, then to the far end of the street under the green SUBWAY sign."]],
  [/Step off the train/,["Follow the WAY OUT sign along the platform to the stairs."]],
  [/front steps/,["Haldane Court is the lit doorway at the far end of the street."]],
];
let hintKey="", hintLevel=0;
function showHint(){
  const h=HINTS.find(([re])=>re.test(curObjective));
  const list=h?h[1]:["Read the objective at the top of the screen, and open the journal for what Thomas has found so far."];
  if(hintKey!==curObjective){ hintKey=curObjective; hintLevel=0; }
  const txt=list[Math.min(hintLevel,list.length-1)]; hintLevel++;
  const el=$("subtitle"); subSeq++; clearTimeout(subTimer); clearTimeout(pageTimer); speech?.stop(.025);
  el.innerHTML='<span class="who">HINT</span>'+txt; subTimer=later(()=>el.innerHTML="",Math.max(4000,txt.length*60));
  return txt;
}
const padPrev={}, padMove=[0,0], touchMove=[0,0]; let padRun=false;
function padAct(a){
  if(a==="use"){ if(uiOpen==="note")closeNote(); else { keys.KeyE=true; later(()=>keys.KeyE=false,140); } }
  else if(a==="torch"){ if(!uiOpen&&!player.seated)toggleTorch(); }
  else if(a==="journal"){ if(uiOpen==="journal")closeJournal(); else if(!uiOpen)openJournal(); }
  else if(a==="hint"){ if(!uiOpen&&running)showHint(); }
  else if(a==="back")escapeAction(false);
  else if(a==="pause")escapeAction(true);
}
/* Standard-mapping gamepad: left stick moves, right stick looks, A interact, X torch, Y journal, B back, Start pause, Select hint, trigger or stick-click runs. */
function pollPad(dt){
  padMove[0]=touchMove[0]; padMove[1]=touchMove[1]; padRun=false;
  const nav=win.navigator; if(!nav||!nav.getGamepads)return;
  let p=null; try{ for(const g of nav.getGamepads())if(g&&g.connected){ p=g; break; } }catch{ return; }
  if(!p)return;
  const dz=v=>Math.abs(v||0)<.18?0:v;
  padMove[0]+=dz(p.axes[0]); padMove[1]+=dz(p.axes[1]);
  if(running&&!uiOpen){ player.yaw-=dz(p.axes[2])*dt*2.6; player.pitch=Math.max(-1.45,Math.min(1.45,player.pitch-dz(p.axes[3])*dt*1.9)); }
  const btn=(i,a)=>{ const d=!!(p.buttons[i]&&p.buttons[i].pressed); if(d&&!padPrev[i])padAct(a); padPrev[i]=d; };
  btn(0,"use"); btn(1,"back"); btn(2,"torch"); btn(3,"journal"); btn(8,"hint"); btn(9,"pause");
  padRun=!!((p.buttons[10]&&p.buttons[10].pressed)||(p.buttons[7]&&p.buttons[7].value>.4));
}
/* Touch: drag on the left half to walk, on the right half to look; the buttons do the rest. */
{ let tMove=null, tLook=null; const cv=$("c");
  const each=(e,fn)=>{ for(let i=0;i<e.changedTouches.length;i++)fn(e.changedTouches[i]); };
  listen(cv,"touchstart",e=>{ if(!running)return; e.preventDefault(); const ui=$("touchUI"); if(ui)ui.style.display="flex";
    each(e,t=>{ if(t.clientX<win.innerWidth/2&&!tMove)tMove={id:t.identifier,x:t.clientX,y:t.clientY}; else if(!tLook)tLook={id:t.identifier,x:t.clientX,y:t.clientY}; }); },{passive:false});
  listen(cv,"touchmove",e=>{ e.preventDefault(); each(e,t=>{
    if(tMove&&t.identifier===tMove.id){ const c=v=>Math.max(-1,Math.min(1,v/55)); touchMove[0]=c(t.clientX-tMove.x); touchMove[1]=c(t.clientY-tMove.y); }
    else if(tLook&&t.identifier===tLook.id){ if(!uiOpen){ player.yaw-=(t.clientX-tLook.x)*.005; player.pitch=Math.max(-1.45,Math.min(1.45,player.pitch-(t.clientY-tLook.y)*.005)); } tLook.x=t.clientX; tLook.y=t.clientY; } }); },{passive:false});
  const end=e=>each(e,t=>{ if(tMove&&t.identifier===tMove.id){ tMove=null; touchMove[0]=touchMove[1]=0; } if(tLook&&t.identifier===tLook.id)tLook=null; });
  listen(cv,"touchend",end); listen(cv,"touchcancel",end);
  root.querySelectorAll("#touchUI [data-touch]").forEach(b=>listen(b,"click",()=>padAct(b.dataset.touch)));
}
function collide(nx,nz){ const r=CFG.radius;
  for(const c of colliders){ if(!c.on||c.zone!==curZone)continue;
    const cx=Math.max(c.minX,Math.min(nx,c.maxX)), cz=Math.max(c.minZ,Math.min(nz,c.maxZ));
    let dx=nx-cx,dz=nz-cz; let d2=dx*dx+dz*dz;
    if(d2===0){
      const exits=[[Math.abs(nx-c.minX),c.minX-r,nz],[Math.abs(nx-c.maxX),c.maxX+r,nz],
        [Math.abs(nz-c.minZ),nx,c.minZ-r],[Math.abs(nz-c.maxZ),nx,c.maxZ+r]];
      exits.sort((a,b)=>a[0]-b[0]); nx=exits[0][1]; nz=exits[0][2]; continue;
    }
    if(d2<r*r){ const d=Math.sqrt(d2); const push=(r-d)/d; nx+=dx*push; nz+=dz*push; } }
  return [nx,nz]; }

/* flashlight */
const torch=new THREE.SpotLight(CFG.torch.color,0,CFG.torch.dist,CFG.torch.angle,.45,CFG.torch.decay);
const torchTarget=new THREE.Object3D(); _sceneAdd(torch); _sceneAdd(torchTarget); torch.target=torchTarget;
let torchOn=false, battery=100;
function toggleTorch(){ if(battery<=0&&!torchOn){AU.rattle();say("THOMAS","Dead. Of course.");return;}
  torchOn=!torchOn; AU.burst(.03,2000,.15,4); }

/* ---------------- Game flow ---------------- */
let running=false, dread=0, standT=0;
let phase="wake"; // wake → ringing → answered → play
const ixStand={enabled:false};
setObjective("…");
function beginGame(){
  if(storageOK&&!SET.calibrated&&$("calibOverlay")){ openCalib(()=>{ enterPlayMode(); startArrival(); }); return; }
  enterPlayMode();
  startArrival();
}
/* beat 1 — arrival: the last train pulls in, doors open, step onto the platform */
function startArrival(){
  setZone("arrival"); player.seated=false; canStand=true; player.floorY=0;
  player.x=911; player.z=4.4; player.yaw=Math.PI/2; player.pitch=0;   // facing the open train doors
  AU.doorHiss();
  say(null,"The last train. It lets him out into a station the colour of an old bruise. Nobody else gets off.",6200);
  setObjective("Step off the train. <b>Find the way up to the street.</b>");
  // doors are already open on arrival; close them a beat after the player would step off
  later(()=>{ if(curZone==="arrival")AU.doorChime(); },3600);
}
$("startBtn").onclick=beginGame;

let ringing=false, phoneTalking=false;
function standUp(){ player.seated=false; setObjective("The telephone is ringing. <b>Answer it.</b>");
  later(()=>{ ringing=true; AU.ringStart();
    say(null,"The landline. Nobody rings that line. The doctor says nobody rings that line."); },900); }

/* answer phone (8001) */
interact(phone1,"Answer the telephone",()=>{
  if(!ringing){ say("THOMAS","Silent now. It said what it came to say."); return; }
  ringing=false; AU.ringStop(); phoneTalking=true;
  const lines=[["EILEEN — ON THE LINE","Thomas."],["EILEEN","Don't ask where I am. You always ask, and it always hurts you."],
    ["EILEEN","Find the note. My old flat. Eight-oh-seven. You remember the number."],[null,"A click. A dial tone. A year of silence, resumed."]];
  function next(i){
    if(!phoneTalking)return;
    const l=lines[i];
    if(l){ say(l[0],l[1],i===3?4200:3400,()=>next(i+1)); return; }
    phoneTalking=false; phoneAnswered=true;
    setObjective("Leave <b>flat 8001</b>. Her old flat is <b>8007</b>.");
  }
  next(0);
});

/* ════════════════════════════════════════════════════════════════
   FULL GAME — beats 4→18, both endings (per NOIR-SCENE-FLOW v2)
   ════════════════════════════════════════════════════════════════ */

/* ---------- new audio ---------- */
AU.ding=function(){ this.blip(1180,.35,"sine",.15); this.blip(880,.5,"sine",.1); };
AU.sting=function(){ this.burst(.5,2400,.4,8); this.blip(66,1.6,"sawtooth",.3,-30); };
AU.mnote=function(f){ if(!this.ctx)return; const t=this.ctx.currentTime;
  const o=this.ctx.createOscillator(),o2=this.ctx.createOscillator(),g=this.ctx.createGain();
  o.type="sine"; o.frequency.value=f; o2.type="sine"; o2.frequency.value=f*2.01;
  g.gain.setValueAtTime(.22,t); g.gain.exponentialRampToValueAtTime(.0001,t+1.6);
  o.connect(g);o2.connect(g);g.connect(this.master); o.start(t);o2.start(t);o.stop(t+1.7);o2.stop(t+1.7); };
AU.melody=function(){ const N=[659,523,587,392,523,659,784,659]; N.forEach((f,i)=>later(()=>this.mnote(f),i*520)); };
AU.discord=function(){ this.mnote(233); later(()=>this.mnote(247),60); };
AU.valve=function(){ this.burst(.2,500,.25,2); this.blip(140,.5,"sawtooth",.08,-40); };
AU.splash=function(){ this.burst(.6,700,.2,1); later(()=>this.burst(.5,500,.15,1),300); };
/* ---------- opening / environment audio ---------- */
AU.trainArrive=function(){ if(!this.ctx)return;   // approaching train: rising rumble + brake squeal, then hiss of doors
  const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(4);
  const lp=this.ctx.createBiquadFilter(); lp.type="lowpass"; lp.frequency.setValueAtTime(60,this.ctx.currentTime); lp.frequency.linearRampToValueAtTime(260,this.ctx.currentTime+2.4);
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,this.ctx.currentTime); g.gain.linearRampToValueAtTime(.2,this.ctx.currentTime+2.2); g.gain.setTargetAtTime(.0001,this.ctx.currentTime+3.4,.7);
  s.connect(lp);lp.connect(g);g.connect(this.master); s.start(); s.stop(this.ctx.currentTime+5);
  // brake squeal
  const sq=this.ctx.createOscillator(); sq.type="sawtooth"; sq.frequency.setValueAtTime(1400,this.ctx.currentTime+2.0); sq.frequency.linearRampToValueAtTime(600,this.ctx.currentTime+3.4);
  const sqg=this.ctx.createGain(); sqg.gain.setValueAtTime(.0001,this.ctx.currentTime+2.0); sqg.gain.linearRampToValueAtTime(.03,this.ctx.currentTime+2.4); sqg.gain.setTargetAtTime(.0001,this.ctx.currentTime+3.3,.3);
  const sqf=this.ctx.createBiquadFilter(); sqf.type="bandpass"; sqf.frequency.value=1200; sqf.Q.value=6;
  sq.connect(sqf);sqf.connect(sqg);sqg.connect(this.master); sq.start(); sq.stop(this.ctx.currentTime+4);
  later(()=>this.doorChime&&this.doorChime(),3400); };
AU.doorChime=function(){ if(!this.ctx)return; [880,1174].forEach((f,i)=>{ const o=this.ctx.createOscillator(); o.type="sine"; o.frequency.value=f;
  const g=this.ctx.createGain(); g.gain.value=.0001; const t=this.ctx.currentTime+i*.18; g.gain.setTargetAtTime(.08,t,.02); g.gain.setTargetAtTime(.0001,t+.16,.12);
  o.connect(g);g.connect(this.master); o.start(t); o.stop(t+.7); }); };
AU.doorHiss=function(){ if(!this.ctx)return; const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(1);
  const bp=this.ctx.createBiquadFilter(); bp.type="bandpass"; bp.frequency.value=2200; bp.Q.value=.7;
  const g=this.ctx.createGain(); g.gain.value=.0001; g.gain.setTargetAtTime(.05,this.ctx.currentTime,.03); g.gain.setTargetAtTime(.0001,this.ctx.currentTime+.4,.2);
  s.connect(bp);bp.connect(g);g.connect(this.master); s.start(); s.stop(this.ctx.currentTime+1); };
AU.trainDepart=function(){ if(!this.ctx)return;   // doors hiss shut, motor whine climbs, rumble recedes
  this.doorHiss();
  const o=this.ctx.createOscillator(); o.type="triangle"; o.frequency.setValueAtTime(70,this.ctx.currentTime+.4); o.frequency.linearRampToValueAtTime(240,this.ctx.currentTime+3.2);
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,this.ctx.currentTime+.4); g.gain.linearRampToValueAtTime(.05,this.ctx.currentTime+1.0); g.gain.setTargetAtTime(.0001,this.ctx.currentTime+3.0,.6);
  o.connect(g);g.connect(this.master); o.start(this.ctx.currentTime+.4); o.stop(this.ctx.currentTime+5);
  const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(4); const lp=this.ctx.createBiquadFilter(); lp.type="lowpass"; lp.frequency.value=200;
  const sg=this.ctx.createGain(); sg.gain.setValueAtTime(.16,this.ctx.currentTime+.5); sg.gain.setTargetAtTime(.0001,this.ctx.currentTime+2.2,.9);
  s.connect(lp);lp.connect(sg);sg.connect(this.master); s.start(this.ctx.currentTime+.5); s.stop(this.ctx.currentTime+6); };
AU.stepStair=function(){ this.burst(.06,180,.12,1.4); later(()=>this.burst(.03,120,.08,1.2),40); };  // heavier footfall on concrete steps
/* ── ambient one-shots (ref: SH2 — distant metal, unseen drips, wind gusts, low thunder) ── */
AU.thunder=function(){ if(!this.ctx)return; const t=this.ctx.currentTime;
  const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(3.4);
  const lp=this.ctx.createBiquadFilter(); lp.type="lowpass"; lp.frequency.setValueAtTime(300,t); lp.frequency.exponentialRampToValueAtTime(55,t+3.0);
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t); g.gain.exponentialRampToValueAtTime(.15,t+.3); g.gain.exponentialRampToValueAtTime(.0001,t+3.2);
  s.connect(lp);lp.connect(g);g.connect(this.master); s.start(t); s.stop(t+3.4); };
AU.clank=function(){ const f=480+Math.random()*320; this.burst(.09,f,.045,7); later(()=>this.burst(.14,f*.72,.028,6),130+Math.random()*90); };
AU.drip=function(){ const f=1800+Math.random()*1000; this.blip(f,.09,"sine",.05,-600); };
AU.pipeKnock=function(){ this.burst(.05,240,.09,2.5); later(()=>this.burst(.05,225,.06,2.5),110); later(()=>this.burst(.04,255,.045,2.5),265); };
AU.gust=function(){ if(!this.ctx)return; const t=this.ctx.currentTime; const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(2.6);
  const bp=this.ctx.createBiquadFilter(); bp.type="bandpass"; bp.Q.value=.8;
  bp.frequency.setValueAtTime(380,t); bp.frequency.exponentialRampToValueAtTime(880,t+1.1); bp.frequency.exponentialRampToValueAtTime(300,t+2.4);
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t); g.gain.exponentialRampToValueAtTime(.09,t+.9); g.gain.exponentialRampToValueAtTime(.0001,t+2.5);
  s.connect(bp);bp.connect(g);g.connect(this.master); s.start(t); s.stop(t+2.6); };
AU.flies=function(){ if(!this.ctx)return; const t=this.ctx.currentTime; const o=this.ctx.createOscillator(); o.type="sawtooth"; o.frequency.setValueAtTime(185,t);
  const lfo=this.ctx.createOscillator(); lfo.frequency.value=11; const lg=this.ctx.createGain(); lg.gain.value=42; lfo.connect(lg); lg.connect(o.frequency);
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t); g.gain.linearRampToValueAtTime(.011,t+.3); g.gain.linearRampToValueAtTime(.0001,t+1.6);
  o.connect(g);g.connect(this.master); o.start(t); lfo.start(t); o.stop(t+1.7); lfo.stop(t+1.7); };
AU.citySiren=function(){ if(!this.ctx)return; const t=this.ctx.currentTime; const o=this.ctx.createOscillator(); o.type="triangle";
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t); g.gain.linearRampToValueAtTime(.016,t+.8); g.gain.linearRampToValueAtTime(.0001,t+4.2);
  o.frequency.setValueAtTime(620,t); for(let i=0;i<4;i++){ o.frequency.linearRampToValueAtTime(870,t+.6+i); o.frequency.linearRampToValueAtTime(620,t+1.1+i); }
  o.connect(g);g.connect(this.master); o.start(t); o.stop(t+4.4); };
AU.elevRide=function(){ if(!this.ctx)return; const t=this.ctx.currentTime;
  const o=this.ctx.createOscillator(); o.type="sawtooth"; o.frequency.setValueAtTime(58,t);
  o.frequency.linearRampToValueAtTime(76,t+.5); o.frequency.linearRampToValueAtTime(52,t+1.3);
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t); g.gain.linearRampToValueAtTime(.055,t+.2); g.gain.linearRampToValueAtTime(.0001,t+1.4);
  const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(1.5);
  const lp2=this.ctx.createBiquadFilter(); lp2.type="lowpass"; lp2.frequency.value=190;
  const g2=this.ctx.createGain(); g2.gain.setValueAtTime(.045,t); g2.gain.linearRampToValueAtTime(.0001,t+1.4);
  o.connect(g);g.connect(this.master); s.connect(lp2);lp2.connect(g2);g2.connect(this.master);
  o.start(t); s.start(t); o.stop(t+1.5); s.stop(t+1.5); };
AU.tick=function(){ this.burst(.015,2100,.035,9); };
/* ── story-level one-shots: sounds that belong to someone ── */
AU.tvMurmur=function(){ if(!this.ctx)return; const t=this.ctx.currentTime;      // behind 8002's door
  const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(2.2);
  const bp=this.ctx.createBiquadFilter(); bp.type="bandpass"; bp.Q.value=2.2;
  bp.frequency.setValueAtTime(340,t); bp.frequency.linearRampToValueAtTime(520,t+.7);
  bp.frequency.linearRampToValueAtTime(280,t+1.4); bp.frequency.linearRampToValueAtTime(430,t+2.0);
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t); g.gain.linearRampToValueAtTime(.014,t+.4);
  g.gain.linearRampToValueAtTime(.0001,t+2.1);
  s.connect(bp);bp.connect(g);g.connect(this.master); s.start(t); s.stop(t+2.2);
  later(()=>this.blip(900+Math.random()*300,.3,"sine",.006,-200),600+Math.random()*600); };
AU.pianoFar=function(){ if(!this.ctx)return; const t0=this.ctx.currentTime;      // flat 2104 practising at midnight
  const scale=[523,587,659,698,784], run=2+Math.floor(Math.random()*3);
  for(let i=0;i<=run;i++){ const wrong=(i===run&&Math.random()<.5);
    const f=wrong?scale[Math.min(4,i)]*1.06:scale[Math.min(4,i)];
    const t=t0+i*.42+Math.random()*.05;
    const o=this.ctx.createOscillator(); o.type="triangle"; o.frequency.value=f/2;
    const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t); g.gain.exponentialRampToValueAtTime(.02,t+.02);
    g.gain.exponentialRampToValueAtTime(.0001,t+1.1);
    o.connect(g);g.connect(this.master); o.start(t); o.stop(t+1.2);
    if(wrong)break; } };
AU.heartbeat=function(){ this.burst(.09,52,.16,1.1); later(()=>this.burst(.07,48,.12,1.1),320); };
AU.paGarble=function(){ if(!this.ctx)return; const t=this.ctx.currentTime;       // an announcement in no language
  const o=this.ctx.createOscillator(); o.type="square";
  const bp=this.ctx.createBiquadFilter(); bp.type="bandpass"; bp.frequency.value=820; bp.Q.value=5;
  const g=this.ctx.createGain(); g.gain.setValueAtTime(.0001,t);
  for(let i=0;i<5;i++){ g.gain.linearRampToValueAtTime(.009,t+.15+i*.32); g.gain.linearRampToValueAtTime(.002,t+.3+i*.32); }
  g.gain.linearRampToValueAtTime(.0001,t+1.9);
  o.frequency.setValueAtTime(160,t);
  for(let i=0;i<5;i++)o.frequency.linearRampToValueAtTime(120+Math.random()*120,t+.2+i*.32);
  o.connect(bp);bp.connect(g);g.connect(this.master); o.start(t); o.stop(t+2.0); };
AU.doorHeavy=function(){ if(!this.ctx)return; this.burst(.12,90,.2,2); const o=this.ctx.createOscillator(); o.type="sine"; o.frequency.value=70;
  const g=this.ctx.createGain(); g.gain.value=.0001; g.gain.setTargetAtTime(.09,this.ctx.currentTime,.01); g.gain.setTargetAtTime(.0001,this.ctx.currentTime+.2,.15);
  o.connect(g);g.connect(this.master); o.start(); o.stop(this.ctx.currentTime+.6); };

const effectVolumes={
  rattle:.75,knock:.85,creak:.9,doorHeavy:.65,key:.65,paper:1.25,thud:1,
  clank:.45,pipeKnock:.24,valve:.55,splash:.35,drip:1,thunder:.85,gust:.45,
  ding:1.6,doorChime:.6,doorHiss:.3,trainArrive:.44,trainDepart:.3,elevRide:.55,
  paGarble:.26,citySiren:.55,dead:.12,sting:.19,drone:.24,heartbeat:.37,
  discord:.5,tvMurmur:.35,pianoFar:5,flies:.35,
};
for(const [name,volume] of Object.entries(effectVolumes)){
  const fallback=AU[name];
  AU[name]=()=>recordings.play("/audio/sfx/"+name+".mp3",{volume,onError:()=>fallback.call(AU)});
}

/* ---------- new notes (journal grows to 11) ---------- */
Object.assign(NOTES,{
  n_order1:{title:"PINNED BY THE GENERATOR · HER HAND",body:
`A page torn from her notebook, pinned where only a caretaker would look. Years of damp; her writing survives it.

<em>"The music box on the roof still works. You have to play it the way I showed you:</em> the meter first, then the wall. <em>The rest of the song is up there with the rain."</em>

Thomas reads it twice. She left instructions in places he was never meant to go — or exactly the places she knew he would end up.`},
  n_boxes:{title:"HIDDEN IN A BOX · GIVING UP",body:
`Month eleven. I stopped printing flyers.

Not because I stopped believing. Because the print shop man had started giving them to me for free, and his pity weighed more than the paper.

I know what everyone thinks. I know what the doctor thinks. Some nights I catch myself thinking it too, and then I open a box, any box, and I look for her in it — because the alternative is closing all the boxes forever.

Eleven months of opening boxes.

— T.R.`},
  n_order2:{title:"TAPED BESIDE THE TERRACE DOOR",body:
`Her hand again — older ink, from when this roof was theirs:

<em>"If the tank is empty the third chime sinks. Turn the pipes the way the rain would:</em> two drops, then one, then three. <em>Fill it and the chime floats up to you.

After the wall — the water. And the last note is where the song always ended: where we sat."</em>

The first three bring the melody back. Finish it with the highest voice — the place we used to sit.`},
  n_terrace:{title:"HIDDEN UNDER THE MUSIC BOX",body:
`Month twelve. Tonight I followed a voice up twenty-one floors because it sounded like her, and I am not sure anymore which side of my medication the voice lives on.

This is the last place we were happy. If I have been searching for anything this year, it was not an address. It was a night on this roof, counting strange cars, her shoulder against mine, the rain holding off just long enough.

I give up the search. I do not give up her.

— T.R.`},
  n_letter:{title:"IN THE SAFE · EILEEN'S LETTER",body:
`Thomas.

If you are reading this, you finally opened the safe, which means you finally stopped looking outward and looked in the one place I asked you not to. I knew you would. It's why I loved you.

I am not missing. I am ill — the quiet kind, the certain kind, the kind with a calendar. The doctors gave me a year, and I could not spend that year watching you watch me disappear. You have lost enough people in rooms. I would not become another room.

I went home. You know the town; you know the porch; you used to say the trains there sounded like the ones here if you closed your eyes.

You looked for me. I know you did. You were never going to find me, and you were never going to stop, and both of those things are you, and I love both of them.

If there is time left when you read this — come. Not to save me. Just to sit. Like the roof.

Every minute was chosen.

— E.`},
});
JOURNAL_ORDER.push("n_order1","n_boxes","n_order2","n_terrace","n_letter");
const STORY_PAGES=["n_8004","n_grief","n_medication","n_threshold","n_roof","n_boxes","n_terrace","n_ticket"];
Object.assign(NOTES,{
 n_medication:{title:"JOURNAL · THE HOURS BEFORE DAWN",body:"Month eight. The tablets help me sleep. They cannot change the empty half of the bed. I still set two cups out some mornings. I am frightened of another morning alone. — T.R."},
 n_threshold:{title:"JOURNAL · THE LAST SEARCH",body:"Month twelve. A year since Eileen disappeared. Police stations, the detective, hundreds of doors. Tonight I have followed her voice to a locked storeroom. I am exhausted. I cannot tell whether this is hope or another way of refusing to stop. — T.R."},
 n_roof:{title:"JOURNAL · OTHER PEOPLE'S ROOMS",body:"Month twelve. An argument through a wall. A baby awake. Ordinary lives going on while mine waits in the same room. On this roof we counted strange cars and named the clouds. I came here because I could not think where else to go. — T.R."},
 n_ticket:{title:"HIDDEN JOURNAL · TWO RETURNS",body:"Month one. Found two old return tickets in my coat. Hers creased in the middle; mine almost clean. She always folded things she meant to keep. I put them back. For weeks I could not wash the coat. — T.R."}
});
STORY_PAGES.forEach(id=>{if(!JOURNAL_ORDER.includes(id))JOURNAL_ORDER.push(id);});

/* ---------- new textures ---------- */
TEX.asphalt=tex((g,s)=>{ g.fillStyle="#181a1e"; g.fillRect(0,0,s,s); speck(g,s,300,"rgba(60,64,72,.5)");
  speck(g,s,60,"rgba(110,120,140,.35)"); grime(g,s,14,.3,"10,12,20"); });
TEX.brickExt=tex((g,s)=>{ g.fillStyle="#3a2622"; g.fillRect(0,0,s,s);
  for(let y=0;y<s;y+=22){ for(let x=(y/22%2)*24-24;x<s;x+=48){ g.fillStyle=`rgb(${70+Math.random()*22|0},${42+Math.random()*14|0},${36+Math.random()*10|0})`;
    g.fillRect(x+2,y+2,44,18); } } grime(g,s,26,.4,"12,10,10"); });
TEX.mossBrick=tex((g,s)=>{ g.fillStyle="#2e2020"; g.fillRect(0,0,s,s);
  for(let y=0;y<s;y+=22){ for(let x=(y/22%2)*24-24;x<s;x+=48){ g.fillStyle=`rgb(${88+Math.random()*20|0},${40+Math.random()*12|0},${34+Math.random()*10|0})`;
    g.fillRect(x+2,y+2,44,18); } }
  for(let i=0;i<70;i++){ const x=Math.random()*s,y=Math.random()*s,r=6+Math.random()*22;
    const gr=g.createRadialGradient(x,y,1,x,y,r); gr.addColorStop(0,"rgba(58,86,40,.5)"); gr.addColorStop(1,"rgba(58,86,40,0)");
    g.fillStyle=gr; g.fillRect(x-r,y-r,r*2,r*2); } grime(g,s,20,.35,"8,12,8"); });
TEX.dreamWall=tex((g,s)=>{ g.fillStyle="#8e9092"; g.fillRect(0,0,s,s);
  for(let i=0;i<10;i++){ g.fillStyle=`rgba(255,255,255,${.05+Math.random()*.08})`;
    g.fillRect(Math.random()*s,0,2+Math.random()*3,s); } grime(g,s,10,.12,"60,60,66"); });
TEX.crate=tex((g,s)=>{ g.fillStyle="#6a4e2e"; g.fillRect(0,0,s,s);
  g.strokeStyle="#40301c"; g.lineWidth=8; g.strokeRect(4,4,s-8,s-8); g.beginPath();
  g.moveTo(4,4); g.lineTo(s-4,s-4); g.moveTo(s-4,4); g.lineTo(4,s-4); g.stroke();
  grime(g,s,12,.25,"40,28,14"); });
TEX.skyline=tex((g,s)=>{ g.fillStyle="#05070c"; g.fillRect(0,0,s,s); let x=0;
  while(x<s){ const w=14+Math.random()*26,h=s*(.25+Math.random()*.5);
    g.fillStyle="#0b0e16"; g.fillRect(x,s-h,w-2,h);
    for(let wy=s-h+6;wy<s-8;wy+=10)for(let wx=x+3;wx<x+w-6;wx+=7)
      if(Math.random()<.13){ g.fillStyle=Math.random()<.7?"rgba(210,180,110,.8)":"rgba(140,190,210,.7)"; g.fillRect(wx,wy,3,4);}
    x+=w; } });

/* ---------- rain ---------- */
const rainGeo=new THREE.BufferGeometry();
const rainCount=460, rainDrops=Array.from({length:rainCount},()=>({x:0,y:Math.random()*9,z:0}));
rainGeo.setAttribute("position",new THREE.BufferAttribute(new Float32Array(rainCount*6),3));
const rainPts=new THREE.LineSegments(rainGeo,new THREE.LineBasicMaterial({color:0xa0b1c4,transparent:true,opacity:.24,depthWrite:false}));
rainPts.frustumCulled=false; _sceneAdd(rainPts);
let rainZone=null;
/* ---------- shared full-game state ---------- */
const GS={elevG:false,elev21:false,restockUnlocked:false,generatorOn:false,boxPhase:false,
  boxTries:0,boxFound:{key:false,piece:false,note:false},alley2:false,photoTaken:false,
  terraceUnlocked:false,pipeStep:0,tankFilled:false,nodeStep:0,musicSolved:false,piece3:false,
  ledgeOn:false,piece4:false,safeKey:false,safeOpen:false,metroOpen:false,
  chase:false,dream1Done:false,ending:null};
let seatPos={x:2.35,y:1.05,z:5.55}, canStand=true;
const INITIAL_GS=JSON.parse(JSON.stringify(GS));
const PIPE_ORDER=[2,1,3], NODE_ORDER=[2,1,3,4];

/* ---------- new prop factories ---------- */
function mkStreetLamp(){ const g=group();
  const pole=new THREE.Mesh(new THREE.CylinderGeometry(.05,.07,4.4,6),M.metalDark); pole.position.y=2.2; g.add(pole);
  const arm=box(.7,.06,.06,M.metalDark); arm.position.set(.32,4.3,0); g.add(arm);
  const head=box(.3,.1,.16,M.metalDark); head.position.set(.62,4.24,0); g.add(head);
  const bulb=new THREE.Mesh(new THREE.PlaneGeometry(.24,.1),new THREE.MeshBasicMaterial({color:0xd8a050})); bulb.rotation.x=Math.PI/2; bulb.position.set(.62,4.18,0); g.add(bulb);
  const L=new THREE.PointLight(0xc88840,.9,7,1.6); L.position.set(.62,3.9,0); g.add(L); return g; }
function mkDumpster(){ const g=group(); const b=box(1.6,.9,.8,new THREE.MeshLambertMaterial({color:0x2a4030})); b.position.y=.45; g.add(b);
  const lid=box(1.6,.08,.8,new THREE.MeshLambertMaterial({color:0x223428})); lid.position.set(0,.94,-.06); lid.rotation.x=.12; g.add(lid); return dressProp(g,"dumpster"); }

/* music: a slow four-chord pad, very low, on its own volume slider */
AU.musicStart=function(){ if(this._mus||!this.ctx)return; const prog=[[110,164.8,261.6],[87.3,130.8,220],[73.4,110,174.6],[82.4,123.5,196]]; let i=0;
  const play=()=>{ if(!this.ctx||this.ctx.state!=="running")return; const t=this.ctx.currentTime, ch=prog[i++%prog.length];
    ch.forEach((f,k)=>{ const o=this.ctx.createOscillator(), g=this.ctx.createGain(); o.type=k?"sine":"triangle"; o.frequency.value=f*(1+(Math.random()-.5)*.004);
      g.gain.setValueAtTime(.0001,t); g.gain.exponentialRampToValueAtTime(.05,t+3.5); g.gain.exponentialRampToValueAtTime(.0001,t+11);
      o.connect(g); g.connect(this.music); o.start(t); o.stop(t+11.2); }); };
  play(); this._mus=setInterval(play,9000); };
function mkGenerator(){
 const g=group(),steel=new THREE.MeshPhongMaterial({color:0x56645b,shininess:18}),rust=new THREE.MeshLambertMaterial({color:0x785039});
 for(const z of[-.32,.32])for(const x of[-.61,.61]){rod(g,[x,.08,z],[x,1.02,z],.035,M.metalDark);}
 for(const z of[-.32,.32]){rod(g,[-.61,.1,z],[.61,.1,z],.04,M.metalDark);rod(g,[-.61,1.02,z],[.61,1.02,z],.035,M.metalDark);}
 propPart(g,.92,.56,.49,0,.45,0,steel);propPart(g,.68,.2,.52,0,.84,0,steel);
 const cap=new THREE.Mesh(new THREE.CylinderGeometry(.06,.06,.025,10),M.metal);cap.position.set(.18,.955,0);g.add(cap);
 for(let i=0;i<9;i++)propPart(g,.53,.014,.018,-.13,.31+i*.045,.263,M.metalDark);
 propPart(g,.23,.36,.022,.39,.5,.267,M.metalDark);
 const gauge=new THREE.Mesh(new THREE.CircleGeometry(.065,16),M.white);gauge.position.set(.39,.58,.284);g.add(gauge);rod(g,[.39,.58,.29],[.42,.615,.29],.005,rust);
 const lever=propPart(g,.045,.32,.045,.53,.99,.2,new THREE.MeshLambertMaterial({color:0x9b4031}));lever.rotation.z=.5;g.userData.lever=lever;
 rod(g,[-.4,.65,-.24],[-.4,1.22,-.24],.035,rust);rod(g,[-.4,1.22,-.24],[-.65,1.22,-.24],.035,rust);
 propLabel(g,'POWER / 04',.42,.07,-.14,.79,.267);return g;
}

function mkCrate24(){ const g=group(); const b=new THREE.Mesh(new THREE.BoxGeometry(.62,.55,.62),new THREE.MeshLambertMaterial({map:TEX.crate})); b.position.y=.275; g.add(b);
  const lid=new THREE.Mesh(new THREE.BoxGeometry(.64,.06,.64),new THREE.MeshLambertMaterial({map:TEX.crate})); lid.position.y=.575; g.add(lid); g.userData.lid=lid; return dressProp(g,"crate"); }
function iconTex(kind){ return tex((g,s)=>{ g.clearRect(0,0,s,s); g.strokeStyle="#d8c890"; g.lineWidth=9;
  if(kind==="crescent"){ g.beginPath(); g.arc(s/2,s/2,34,.6,5.7); g.stroke(); g.beginPath(); g.arc(s/2+16,s/2,30,.9,5.4); g.stroke(); }
  if(kind==="cross"){ g.beginPath(); g.moveTo(28,28); g.lineTo(s-28,s-28); g.moveTo(s-28,28); g.lineTo(28,s-28); g.stroke(); }
  if(kind==="square"){ g.strokeRect(30,30,s-60,s-60); }
  if(kind==="bars"){ g.beginPath(); for(const y of[38,64,90]){ g.moveTo(26,y); g.lineTo(s-26,y); } g.stroke(); }
  if(kind==="zigzag"){ g.beginPath(); g.moveTo(22,84); g.lineTo(43,44); g.lineTo(64,84); g.lineTo(85,44); g.lineTo(106,84); g.stroke(); }
  if(kind==="triangle"){ g.beginPath(); g.moveTo(s/2,26); g.lineTo(s-26,s-26); g.lineTo(26,s-26); g.closePath(); g.stroke(); }
  if(kind==="spiral"){ g.beginPath(); for(let a=0;a<14;a+=.2){ const r=3+a*4.4,x=s/2+Math.cos(a)*r,y=s/2+Math.sin(a)*r; a?g.lineTo(x,y):g.moveTo(x,y);} g.stroke(); } },128); }
function decal(txr,w,h){ return new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({map:txr,transparent:true,opacity:.85})); }
function mkMusicBox(){
 const g=group(),wood=new THREE.MeshPhongMaterial({map:TEX.doorWood,color:0x887050,shininess:15}),gold=new THREE.MeshPhongMaterial({color:0xbda56a,shininess:45});
 propPart(g,.48,.04,.34,0,.03,0,wood);propPart(g,.045,.23,.34,-.217,.15,0,wood);propPart(g,.045,.23,.34,.217,.15,0,wood);
 propPart(g,.4,.23,.025,0,.15,-.16,wood);propPart(g,.4,.23,.025,0,.15,.16,wood);
 propPart(g,.39,.018,.27,0,.058,0,new THREE.MeshLambertMaterial({color:0x4d2930}));
 for(const x of[-.2,.2])for(const z of[-.14,.14]){const foot=new THREE.Mesh(new THREE.SphereGeometry(.026,8,6),gold);foot.position.set(x,.023,z);g.add(foot);}
 const pivot=new THREE.Group();pivot.position.set(0,.27,-.17);pivot.rotation.x=-1.02;g.add(pivot);
 propPart(pivot,.49,.03,.34,0,0,.17,wood);propPart(pivot,.42,.009,.28,0,.02,.17,gold);propPart(pivot,.39,.009,.25,0,.027,.17,wood);
 const label=propLabel(pivot,'OUR SONG',.25,.065,0,.034,.17);label.rotation.x=-Math.PI/2;
 const drum=new THREE.Mesh(new THREE.CylinderGeometry(.047,.047,.27,18),gold);drum.rotation.z=Math.PI/2;drum.position.set(0,.14,-.02);g.add(drum);g.userData.drum=drum;
 for(let i=0;i<16;i++){propPart(g,.006,.006,.06,-.13+i*.017,.15,.055,gold);const pin=new THREE.Mesh(new THREE.SphereGeometry(.006,4,4),gold);pin.position.set(-.12+i*.016,.174,-.02+Math.sin(i*2)*.025);g.add(pin);}
 rod(g,[.23,.13,0],[.29,.13,0],.009,gold);rod(g,[.29,.13,0],[.29,.2,0],.009,gold);rod(g,[.29,.2,0],[.34,.2,0],.012,wood);
 propPart(g,.055,.042,.012,0,.2,.18,gold);return g;
}

function mkNode(){const g=group(),gold=new THREE.MeshPhongMaterial({color:0xc9b17a,emissive:0x282216,shininess:48});
 const d=new THREE.Mesh(new THREE.CylinderGeometry(.105,.105,.025,20),gold);d.rotation.x=Math.PI/2;g.add(d);
 const rim=new THREE.Mesh(new THREE.TorusGeometry(.087,.008,6,20),gold);rim.position.z=.02;g.add(rim);
 rod(g,[-.055,-.005,.035],[.055,-.005,.035],.008,gold);return g;}


function mkValve(){const g=group();
 rod(g,[0,0,0],[0,.72,0],.047,M.metal);for(const y of[.12,.58]){const flange=new THREE.Mesh(new THREE.CylinderGeometry(.077,.077,.035,10),M.metalDark);flange.position.y=y;g.add(flange);}
 const wheel=new THREE.Group();wheel.position.y=.76;g.add(wheel);g.userData.wheel=wheel;
 const red=new THREE.MeshPhongMaterial({color:0x944632,shininess:18});const ring=new THREE.Mesh(new THREE.TorusGeometry(.13,.019,7,16),red);ring.rotation.x=Math.PI/2;wheel.add(ring);
 for(let i=0;i<4;i++){const a=i*Math.PI/2;rod(wheel,[0,0,0],[Math.cos(a)*.12,0,Math.sin(a)*.12],.012,red);}
 return g;}


function mkSafe(){const g=group(),steel=new THREE.MeshPhongMaterial({color:0x60665e,shininess:20});
 propPart(g,.6,.04,.55,0,.025,0,steel);propPart(g,.6,.04,.55,0,.575,0,steel);propPart(g,.04,.55,.55,-.28,.3,0,steel);propPart(g,.04,.55,.55,.28,.3,0,steel);propPart(g,.55,.55,.035,0,.3,-.26,steel);
 const door=propPart(g,.51,.51,.055,0,.3,.29,steel);g.userData.door=door;
 const dial=new THREE.Mesh(new THREE.CylinderGeometry(.06,.06,.026,20),M.metalDark);dial.rotation.x=Math.PI/2;dial.position.set(0,0,.045);door.add(dial);
 for(let i=0;i<12;i++){const a=i*Math.PI/6;propPart(door,.004,.012,.005,Math.cos(a)*.045,Math.sin(a)*.045,.061,M.white);}
 rod(door,[.13,-.1,.06],[.13,.07,.06],.014,M.metalDark);
 const letter=propPart(g,.29,.008,.18,0,.065,.08,M.paper);letter.rotation.y=.12;
 const photo=mkFrame(TEX.photo,.17,.21);photo.rotation.x=-Math.PI/2;photo.position.set(-.12,.08,-.07);g.add(photo);
 const ring=new THREE.Mesh(new THREE.TorusGeometry(.025,.005,6,14),new THREE.MeshPhongMaterial({color:0xc7ab70,shininess:60}));ring.rotation.x=Math.PI/2;ring.position.set(.17,.074,.08);g.add(ring);
 return g;}



/* ════════ ZONE: STREET (beat 4 + Ending B exit) ════════ */
/* ════════ ZONE: ARRIVAL — the last train in (opening) ════════ */
let arrTrain=null, arrDoors=[];
inZone("arrival",()=>{
  const ox=900;
  // platform floor (player side) + track pit
  floorPlane(ox+11,4.2,23,6,TEX.hallFloor,1.4);
  { const edge=box(23,.06,.18,new THREE.MeshLambertMaterial({color:0xb8a038})); edge.position.set(ox+11,.03,6.0); scene.add(edge); } // yellow platform edge line
  // ── platform furniture: a bench facing the rails, a vending machine still awake, the clock that stopped tonight ──
  { const bn=mkBench(); at(bn,ox+8,0,2.0,Math.PI); addCollider(ox+8,2.0,1.9,.6);
    interact(bn,"A platform bench",()=>say(null,"He sat here with her once, both of them laughing at nothing, waiting for a train they didn't mind missing."));
    const vm=mkVending(true); at(vm,ox+13.5,0,1.65,0); addCollider(ox+13.5,1.62,1.0,.7);
    interact(vm,"The vending machine",()=>{ AU.rattle(); say(null,"It hums. It glows. It takes exact change only, and he has none of anything exact tonight."); });
    const ck=mkWallClock(11,40,true); ck.position.set(ox+10.5,2.5,1.28); scene.add(ck);
    interact(ck,"The station clock",()=>say(null,"Eleven-forty. It has been eleven-forty since he stepped off the train. Maybe longer."));
    // peeling posters on the south wall
    const posterTex=(t2,c1,c2)=>tex((g,s)=>{ g.fillStyle=c1; g.fillRect(0,0,s,s);
      g.fillStyle=c2; g.font="bold 26px Courier New"; g.textAlign="center";
      t2.split("|").forEach((ln,i)=>g.fillText(ln,s/2,44+i*32)); grime(g,s,12,.45); },128);
    const p1=decal(posterTex("VISIT|THE COAST|—|IT MISSES YOU","#33424a","#c8b890"),1.0,1.3);
    p1.position.set(ox+5.5,1.8,1.28); p1.rotation.z=.02; scene.add(p1);
    const p2=decal(posterTex("HALDANE|WARD|COUNCIL|NOTICES","#4a4034","#d0c8ac"),.9,1.2);
    p2.position.set(ox+16.8,1.85,1.28); p2.rotation.z=-.03; scene.add(p2); }
  { const pit=new THREE.Mesh(new THREE.PlaneGeometry(23,1.6),new THREE.MeshBasicMaterial({color:0x030304})); pit.rotation.x=-Math.PI/2; pit.position.set(ox+11,-.25,6.9); scene.add(pit); }
  // station shell: back (south) wall tiled, ceiling, ends
  ceilPlane(ox+11,4.2,23,6,3.2);
  wall("x",ox-.4,ox+22.4,1.2,3.2,0,TEX.concrete,1.4,.16);      // south wall (behind platform)
  wall("z",1.2,7.2,ox-.4,3.2,0,TEX.concrete,1.0,.16);           // west end
  wall("z",1.2,7.2,ox+22.4,3.2,0,TEX.concrete,1.0,.16,[[2.3,4.5]]); // east end: WAY OUT opening
  // tiled dado on the back wall
  { const dado=box(23,1.0,.03,surf(TEX.wallpaper,23,1.0,2.0,0x35506a)); dado.position.set(ox+11,.5,1.28); scene.add(dado); }
  // ceiling fluorescents
  for(const x of[ox+3,ox+8,ox+13,ox+18]){ const f=mkFluorescent(); f.position.set(x,3.06,3.4); scene.add(f); }
  // MERIDIAN LINE platform sign
  { const sg=tex((g,s)=>{ g.fillStyle="#0c1a2c";g.fillRect(0,0,s,s); g.fillStyle="#7fb0e0";g.font="bold 30px Courier New";g.textAlign="center";
      g.fillText("MERIDIAN LINE",s/2,s/2-6); g.font="18px Courier New"; g.fillStyle="#9aa6b0"; g.fillText("HALDANE · WESTBOUND",s/2,s/2+26); },256);
    const sign=new THREE.Mesh(new THREE.PlaneGeometry(2.6,.65),new THREE.MeshBasicMaterial({map:sg})); sign.position.set(ox+8,2.3,1.3); scene.add(sign); }
  // WAY OUT sign over the east exit
  { const wg=tex((g,s)=>{ g.fillStyle="#10140c";g.fillRect(0,0,s,s); g.fillStyle="#d8c060";g.font="bold 40px Courier New";g.textAlign="center";
      g.fillText("WAY OUT",s/2,s/2-2); g.font="30px Courier New"; g.fillText("\u2191",s/2,s/2+40); },256);
    const ws=new THREE.Mesh(new THREE.PlaneGeometry(1.5,.5),new THREE.MeshBasicMaterial({map:wg})); ws.position.set(ox+21.7,2.35,3.4); ws.rotation.y=-Math.PI/2; scene.add(ws);
    const gl=new THREE.PointLight(0xd8c060,.5,5,1.8); gl.position.set(ox+21.4,2.1,3.4); scene.add(gl); }
  // a couple of platform benches + a bin (lived-in)
  for(const bx of[ox+5,ox+15]){ const seat=box(1.4,.05,.4,M.woodDark); seat.position.set(bx,.5,1.7); scene.add(seat);
    for(const lx of[-.6,.6]){ const leg=box(.06,.5,.34,M.metalDark); leg.position.set(bx+lx,.25,1.7); scene.add(leg);} }

  // ── the train: a long car along the track side, with three door bays ──
  arrTrain=group();
  const carM=new THREE.MeshLambertMaterial({color:0x4a4f58});
  const car=box(22,2.5,1.7,carM); car.position.set(0,1.5,0); arrTrain.add(car);
  const skirt=box(22,.5,1.72,M.metalDark); skirt.position.set(0,.35,0); arrTrain.add(skirt);
  const stripe=box(22,.18,1.74,new THREE.MeshLambertMaterial({color:0x7a3a2c})); stripe.position.set(0,1.05,0); arrTrain.add(stripe);
  // lit windows
  const winM=new THREE.MeshBasicMaterial({color:0x8f8460});
  for(let i=-9;i<=9;i++){ const w=box(.7,.6,.02,winM); w.position.set(i*1.05,1.7,-.862); arrTrain.add(w);
    const fr=box(.8,.7,.02,M.metalDark); fr.position.set(i*1.05,1.7,-.855); arrTrain.add(fr); }
  // three door bays (dark gaps that "open")
  arrDoors=[];
  for(const dx of[-7,0,7]){ const dgroup=group();
    const dl=box(.5,1.7,.05,M.metalDark); dl.position.set(-.28,1.15,-.87);
    const dr=box(.5,1.7,.05,M.metalDark); dr.position.set(.28,1.15,-.87);
    const gap=box(1.06,1.7,.02,new THREE.MeshBasicMaterial({color:0x05070a})); gap.position.set(0,1.15,-.9);
    dgroup.add(gap); dgroup.add(dl); dgroup.add(dr); dgroup.position.set(dx,0,0);
    dgroup.userData.dl=dl; dgroup.userData.dr=dr; arrTrain.add(dgroup); arrDoors.push(dgroup); }
  arrTrain.position.set(ox+11,0,7.3); scene.add(arrTrain);

  // exit at the east end — a REAL flight of tiled steps up to the street
  { const conc2=new THREE.MeshLambertMaterial({map:TEX.concrete});
    // six steps rising through the stair channel (z 2.3–4.5)
    for(let i2=0;i2<6;i2++){ const top=.183*(i2+1);
      const st=box(3.2/6,top,2.24,conc2); st.position.set(ox+18+(i2+.5)*3.2/6,top/2,3.4); scene.add(st); }
    // cheek walls flanking the flight (also stop side entry onto the raised steps)
    for(const czz of[2.18,4.62]){ const cheek=box(3.5,1.5,.18,surf(TEX.concrete,3.5,1.5,1.2,0x8a8f96));
      cheek.position.set(ox+19.75,.75,czz); scene.add(cheek); addCollider(ox+19.75,czz,3.5,.25); }
    // sloped handrails atop the cheeks
    for(const czz of[2.18,4.62]){ const hr=box(3.4,.06,.06,M.metalDark);
      hr.position.set(ox+19.7,1.62,czz); hr.rotation.z=.33; scene.add(hr);
      for(const hx of[-1.3,0,1.3]){ const hp=box(.05,.5,.05,M.metalDark);
        hp.position.set(ox+19.7+hx,1.15+hx*.34+.25,czz); scene.add(hp); } }
    const post=box(.1,1.1,.1,M.metalDark); post.position.set(ox+21.4,1.55,4.3); scene.add(post);
    // light over the flight so it reads from the platform
    { const bfix=box(.16,.12,.16,M.metalDark); bfix.position.set(ox+19.6,3.05,3.4); scene.add(bfix);
      const bl=new THREE.PointLight(0xc8b070,.85,7,1.6); bl.position.set(ox+19.6,2.9,3.4); scene.add(bl); }
    // painted nosings on each step
    for(let i2=0;i2<6;i2++){ const nose=box(.06,.015,2.2,new THREE.MeshLambertMaterial({color:0x9a9f8a}));
      nose.position.set(ox+18.02+i2*3.2/6,.183*(i2+1)+.01,3.4); scene.add(nose); }
    const exitTrigger=box(2.0,3.6,2.0,new THREE.MeshBasicMaterial({visible:false,side:THREE.DoubleSide})); exitTrigger.position.set(ox+21.5,1.8,3.4); scene.add(exitTrigger);
    const exit=interact(exitTrigger,"Up to the street",()=>{
      if(travelLock)return;
      exit.enabled=false;
      say(null,"Up the tiled stairs, past the dead ticket window, into the rain.",4200);
      AU.trainDepart();
      afterSpeech(()=>{
        travel("street",-96,26.5,0,()=>{
          say(null,"Eleven-forty. The last block home. Rain the exact temperature of being alone. The prescription bag has gone soft in his pocket.",6500);
          setObjective("Home. <b>Up the front steps of Haldane Court.</b>"); }); },1600);
    },{range:3.0}); }

  // ground rise only inside the stair channel, matching the visible steps
  ZONES.arrival.ground=(x,z)=>{ if(z<2.25||z>4.55)return 0;
    const t=x-(ox+18); return t<0?0:Math.min(6,Math.floor(t/(3.2/6))+1)*.183; };
});

/* ════════ ZONE: STREET (beat 4) ════════ */
inZone("street",()=>{
  const ox=-100;
  floorPlane(ox+4,14,10.4,32,TEX.asphalt,1.6);
  { const sw=new THREE.Mesh(new THREE.PlaneGeometry(2.2,32),surf(TEX.concrete,2.2,32,1)); sw.rotation.x=-Math.PI/2; sw.position.set(ox+.9,.02,14); scene.add(sw);
    const sw2=sw.clone(); sw2.position.x=ox+7.1; scene.add(sw2); }
  wall("z",-1.6,29.6,ox-1.6,9,0,TEX.brickExt,.5,.2); wall("z",-1.6,29.6,ox+9.6,9,0,TEX.brickExt,.5,.2);
  wall("x",ox-1.6,ox+9.6,-1.6,9,0,TEX.brickExt,.5,.2);
  // ── street furniture: a car nobody moved, a phone box, a hydrant, the litter of a wet year ──
  { const car=mkSedan(); at(car,ox+4.8,0,12,Math.PI/2+.06); addCollider(ox+4.8,12,2.0,4.4);
    interact(car,"A parked sedan",()=>say(null,"Rain has been washing this car for a long time. The tax disc expired in a different life."));
    const booth=mkPhoneBooth(); at(booth,ox+7.1,0,8.5,-Math.PI/2); addCollider(ox+7.1,8.5,1.1,1.1);
    interact(booth,"A public telephone",()=>{ AU.rattle();
      say("THOMAS","Dead line. Of course. The only phone that rings tonight is hers."); });
    const hyd=mkHydrant(); at(hyd,ox+.9,0,10,0); addCollider(ox+.9,10,.45,.45);
    // bus stop that no bus honours
    const bsp=box(.07,2.5,.07,M.metalDark); bsp.position.set(ox+7.6,1.25,17); scene.add(bsp);
    const bsn=decal(tex((g,s)=>{ g.fillStyle="#1c2430"; g.fillRect(0,0,s,s); g.fillStyle="#c8c4b0";
      g.font="bold 34px Courier New"; g.textAlign="center"; g.fillText("BUS 41",s/2,s/2-8);
      g.font="20px Courier New"; g.fillText("NIGHT SERVICE",s/2,s/2+22); g.fillText("SUSPENDED",s/2,s/2+44); grime(g,s,8,.3); },256),.55,.55);
    bsn.position.set(ox+7.6,2.2,17.04); scene.add(bsn); addCollider(ox+7.6,17,.3,.3);
    // wet newspaper + bags along the gutters
    for(const [nx,nz,nr] of[[ox+2.4,7.2,.4],[ox+6.1,15.6,2.2],[ox+3.1,20.5,1.1]]){
      const np=new THREE.Mesh(new THREE.PlaneGeometry(.4,.3),M.paper); np.rotation.x=-Math.PI/2; np.rotation.z=nr;
      np.position.set(nx,.018,nz); scene.add(np); }
    for(const [bx,bz] of[[ox+1.2,13.5],[ox+6.9,21.5]]){
      const bag=new THREE.Mesh(new THREE.SphereGeometry(.28,7,5),new THREE.MeshLambertMaterial({color:0x14161a}));
      bag.scale.y=.7; bag.position.set(bx,.19,bz); scene.add(bag); addCollider(bx,bz,.5,.5); } }
  // ── HALDANE COURT: full facade, raised porch, climbable front steps ──
  { const conc=new THREE.MeshLambertMaterial({map:TEX.concrete});
    // window grid on the building face (lit and dark flats)
    const litW=new THREE.MeshBasicMaterial({color:0x4a4230}), drkW=new THREE.MeshBasicMaterial({color:0x0c0e12});
    for(let r=0;r<5;r++)for(let c=0;c<5;c++){ const lit=(r*5+c)%7===3||(r===2&&c===4);
      const w=new THREE.Mesh(new THREE.PlaneGeometry(.8,1.1),lit?litW:drkW);
      w.position.set(ox+.8+c*1.6,3.4+r*1.15,-1.47); scene.add(w);
      const sill=box(.9,.06,.1,conc); sill.position.set(ox+.8+c*1.6,2.8+r*1.15,-1.5); scene.add(sill); }
    // entrance bay: brick piers + canopy
    for(const px of[ox+2.55,ox+5.45]){ const pier=box(.5,3.4,2.1,surf(TEX.brickExt,.5,3.4,.5,0xffffff)); pier.position.set(px,1.7,-.55); scene.add(pier);
      addCollider(px,-.55,.5,2.1); }
    { const canopy=box(3.4,.22,2.3,M.woodDark); canopy.position.set(ox+4,3.45,-.5); scene.add(canopy); }
    // raised porch (top at y=1.0)
    const porch=box(3.2,1.0,1.7,conc); porch.position.set(ox+4,.5,.35); scene.add(porch);
    // five concrete steps down to the pavement (z 1.2 → 3.0)
    for(let i=0;i<5;i++){ const top=1.0-.2*i; const st=box(2.4,top,.36,conc); st.position.set(ox+4,top/2,1.38+i*.36); scene.add(st); }
    // stepped balustrade cheeks flanking the steps, slim rail on top
    for(const sx of[ox+2.72,ox+5.28]){
      const c1=box(.18,1.25,.95,conc); c1.position.set(sx,.62,1.62); scene.add(c1);
      const c2=box(.18,.85,.85,conc); c2.position.set(sx,.42,2.5); scene.add(c2);
      const newel=box(.26,1.05,.26,conc); newel.position.set(sx,.52,3.1); scene.add(newel);
      const rail=box(.07,.07,2.0,M.metalDark); rail.position.set(sx,1.32,2.1); rail.rotation.x=-.44; scene.add(rail);
      for(const [bz,bt,bb] of[[1.35,1.67,1.245],[1.95,1.39,1.245],[2.5,1.13,.845],[2.85,.97,.845]]){
        const bal=box(.055,bt-bb,.055,M.metalDark); bal.position.set(sx,(bt+bb)/2,bz); scene.add(bal); }
      addCollider(sx,2.1,.24,2.2); }
    // low light over the steps so the flight reads from the pavement
    { const pl2=new THREE.PointLight(0xc8a870,.5,6,1.7); pl2.position.set(ox+4,2.2,2.2); scene.add(pl2); }
    // door on the porch (raised to porch height)
    const frame=box(1.3,2.3,.16,M.woodDark); frame.position.set(ox+4,1.0+1.15,-.28); scene.add(frame);
    const bd=mkDoor(plateTex("——")); bd.position.set(ox+3.55,1.0,-.21); scene.add(bd);
    doorTrim(ox+4,1.0,-.19);
    addCollider(ox+4,-.28,2.6,.5,"bldgDoor");
    // sign + entry lamp over the door
    const sign=new THREE.Mesh(new THREE.PlaneGeometry(1.7,.34),new THREE.MeshBasicMaterial({map:tex((g,s)=>{ g.fillStyle="#14100c";g.fillRect(0,0,s,s);
      g.fillStyle="#b89a5a"; g.font="bold 44px Courier New"; g.textAlign="center"; g.fillText("HALDANE COURT",s/2,s/2+14); },256)})); sign.position.set(ox+4,3.45,.62); scene.add(sign);
    { const lampG=new THREE.Mesh(new THREE.SphereGeometry(.09,8,8),new THREE.MeshBasicMaterial({color:0xd8b070})); lampG.position.set(ox+4,2.75,-.3); scene.add(lampG);
      const pl=new THREE.PointLight(0xd8a860,.9,7,1.7); pl.position.set(ox+4,2.7,0); scene.add(pl); }
    interact(bd,"Home",()=>{
      if(GS.metroOpen){ say("THOMAS","No. Not back inside. The station."); return; }
      if(travelLock)return; enterBuilding(); },{range:3.0});
    // stair/porch ground profile: front steps rise z 3.0→1.2 to the porch (1.0); subway landing steps to .4
    ZONES.street.ground=(x,z)=>{
      if(Math.abs(x-(ox+4))<1.2){ if(z<=1.25)return 1.0; if(z<3.0)return Math.min(5,Math.floor((3.0-z)/.36)+1)*.2; }
      if(Math.abs(x-(ox+4))<.85){ if(z>=27.6&&z<=28.6)return .4; if(z>=26.96&&z<27.6)return z<27.28?.2:.4; }
      return 0; };
  }
  // metro entrance (south end) — Ending B: a proper raised entrance, steps up, then a dark flight going down
  { const conc2=new THREE.MeshLambertMaterial({map:TEX.concrete});
    // two entry steps up to the landing (climbable — ground fn), then the landing slab
    for(let i2=0;i2<2;i2++){ const top=.2*(i2+1);
      const st=box(1.7,top,.34,conc2); st.position.set(ox+4,top/2,27.13+i2*.32); scene.add(st); }
    const land=box(1.7,.4,1.1,conc2); land.position.set(ox+4,.2,28.16); scene.add(land);
    // tiled side walls covering the descent
    for(const wx of[ox+3.1,ox+4.9]){ const sw2=box(.18,1.9,2.6,surf(TEX.concrete,2.6,1.9,1.1,0x7f858c));
      sw2.position.set(wx,.95,28.5); scene.add(sw2); addCollider(wx,28.5,.25,2.6); }
    // header over the mouth, carrying the SUBWAY sign
    const hdr=box(1.98,.5,.24,M.metalDark); hdr.position.set(ox+4,1.85,28.72); scene.add(hdr);
    const ms=new THREE.Mesh(new THREE.PlaneGeometry(1.8,.42),new THREE.MeshBasicMaterial({map:tex((g,s)=>{ g.fillStyle="#0a2416";g.fillRect(0,0,s,s);
      // drawn tall and pre-squeezed: the square texture is stretched over a wide board, so the letters land large and undistorted
      g.fillStyle="#8af0a8"; g.textAlign="center"; g.textBaseline="middle"; g.translate(s/2,s/2); g.scale(.28,1); g.font="bold "+Math.round(s*.62)+"px Courier New"; g.fillText("SUBWAY",0,s*.04); },256)})); ms.position.set(ox+4,1.85,28.59); ms.rotation.y=Math.PI; scene.add(ms);
    // the descending flight, visible past the chain, swallowed by the dark
    for(let i2=0;i2<5;i2++){ const dst=box(1.6,.16,.34,conc2);
      dst.position.set(ox+4,.32-.28*i2,28.85+i2*.3); scene.add(dst); }
    { const pit=new THREE.Mesh(new THREE.PlaneGeometry(1.6,1.4),new THREE.MeshBasicMaterial({color:0x020303}));
      pit.position.set(ox+4,-.3,29.62); pit.rotation.x=-.5; scene.add(pit); }
    const gl=new THREE.PointLight(0x3aa860,.7,5,1.7); gl.position.set(ox+4,.5,29.1); scene.add(gl);
    // chain across the mouth
    for(const sx2 of[ox+3.25,ox+4.75]){ const stub=box(.07,.75,.07,M.metalDark); stub.position.set(sx2,.78,28.62); scene.add(stub); }
    for(let c2=0;c2<5;c2++){ const t2=c2/4; const link=box(.3,.035,.035,M.metal);
      link.position.set(ox+3.35+t2*1.3,1.05-Math.sin(t2*Math.PI)*.16,28.62); link.rotation.z=Math.cos(t2*Math.PI)*.25; scene.add(link); }
    addCollider(ox+4,28.68,1.7,.3,"metroRail");
    interact(ms,"The subway",()=>{
      if(!GS.metroOpen){ say("THOMAS","Not tonight. Tonight ends at home."); return; }
      travel("metro",801.8,4.9,-Math.PI/2,()=>{
        say(null,"The platform is empty except for the rain that followed him down — and the shape at the far end of it.",5200);
        setObjective("She is waiting on the platform. <b>Go to her.</b>"); }); });
  }
  for(const z of[5,13,21])for(const x of[ox+1.4,ox+6.6]){ const L=mkStreetLamp(); at(L,x,0,z,x<ox+4?0:Math.PI); addCollider(x,z,.3,.3); }
});
function enterBuilding(){
  travelLock=true;
  autosaveCheckpoint();
  setObjective("…"); AU.doorHeavy();
  say(null,"The key. The lift. The door. He gets exactly as far as the hallway light switch — and the floor comes up to meet him.",5200);
  afterSpeech(()=>{ AU.thud(); fadeTo(()=>{ travelLock=false; setZone("dream1"); player.seated=true; canStand=false;
    seatPos={x:100,y:1.05,z:20}; player.x=100; player.z=20; player.yaw=0; player.pitch=0;
    dream1Sequence(); },1400); },2400);
}

/* ════════ ZONE: DREAM 1 — "Transit" (beat 5) ════════ */
let archGlass=[], gleams=[], dreamBeing=null;
let tarTunnel=null;
inZone("dream1",()=>{
  const ox=100;
  floorPlane(ox,12,3.2,24,TEX.dreamWall,1.2,0x9a9c9e);
  ceilPlane(ox,12,3.2,24,3.4);
  wall("z",0,24,ox-1.6,3.4,0,TEX.dreamWall,.9,.14); wall("z",0,24,ox+1.6,3.4,0,TEX.dreamWall,.9,.14);
  wall("x",ox-1.6,ox+1.6,24,3.4,0,TEX.dreamWall,.9,.14);
  for(const x of[ox-1.52,ox+1.52])for(let z=1;z<24;z+=2.4){
    const g=new THREE.Mesh(new THREE.PlaneGeometry(.09,2.9),new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:.5}));
    g.rotation.y=x<ox?Math.PI/2:-Math.PI/2; g.position.set(x,1.6,z); scene.add(g); gleams.push(g); }
  wall("x",ox-1.6,ox+1.6,.4,3.4,0,TEX.dreamWall,.9,.14);
  for(let i=-1;i<=1;i++){
    const ax=ox+i*1.02;
    const fr=box(.86,2.5,.1,new THREE.MeshLambertMaterial({color:0x6a6c70})); fr.position.set(ax,1.25,.52); scene.add(fr);
    const gm=new THREE.MeshLambertMaterial({color:0x2a5a58,transparent:true,opacity:.75,emissive:0x0a2422});
    const glass=new THREE.Mesh(new THREE.PlaneGeometry(.7,2.3),gm); glass.position.set(ax,1.25,.59); scene.add(glass);
    archGlass.push(gm);
  }
  addCollider(ox,.5,3.4,.3,"archwall");
  const ch=mkChair(); at(ch,ox,0,20.2,Math.PI); addCollider(ox,20.4,.5,.4);
  const dl=new THREE.PointLight(0xf0f0f4,.5,14,1.4); dl.position.set(ox,3,12); scene.add(dl);
  dreamBeing=group();
  { // a body laid flat under a sheet, on a thin board: head, chest, hips, legs, feet
    const sheetM=new THREE.MeshLambertMaterial({color:0xb8b0a0}), boardM=new THREE.MeshLambertMaterial({color:0x8a8478});
    const board=box(.56,.04,1.86,boardM); board.position.y=.02; dreamBeing.add(board);
    const part=(r,sx,sy,sz,x,y,z)=>{ const m=new THREE.Mesh(new THREE.SphereGeometry(r,10,8),sheetM); m.scale.set(sx,sy,sz); m.position.set(x,y,z); dreamBeing.add(m); return m; };
    part(.11,1,1,1.1,0,.15,-.74); part(.2,1.15,.6,1.5,0,.14,-.38); part(.19,1.05,.55,1.2,0,.13,.02);
    for(const lx of[-.09,.09]){ const leg=new THREE.Mesh(new THREE.CylinderGeometry(.065,.05,.72,8),sheetM); leg.rotation.x=Math.PI/2; leg.position.set(lx,.11,.48); dreamBeing.add(leg);
      part(.06,1,1.5,.8,lx,.15,.84); }
    const drape=box(.6,.012,1.9,sheetM); drape.position.y=.045; dreamBeing.add(drape); }
  dreamBeing.position.set(ox,1.0,4); dreamBeing.visible=false; scene.add(dreamBeing);
  // the tunnel of tar and brick the narration describes: brick ribs closing in toward the far end, tar hanging from every one
  tarTunnel=group();
  { const brickM=new THREE.MeshLambertMaterial({map:TEX.brickExt,color:0x7a4430}), tarM=new THREE.MeshBasicMaterial({color:0x050302});
    for(let z=1.2;z<19;z+=1.3){ const f=z/19, hw=.5+1.0*f, top=1.7+1.5*f;
      for(const s of[-1,1]){ const p=box(.34,3.4,.55,brickM); p.position.set(ox+s*(hw+.17),1.7,z); tarTunnel.add(p); }
      const lin=box(3.2,.34,.55,brickM); lin.position.set(ox,top+.17,z); tarTunnel.add(lin);
      for(let k=0;k<3;k++){ const len=.25+Math.random()*1.0; const d=box(.07,len,.07,tarM); d.position.set(ox+(Math.random()*2-1)*hw*.85,top-len/2,z+Math.random()*.5-.25); tarTunnel.add(d); } }
    const pool=new THREE.Mesh(new THREE.PlaneGeometry(1.5,18),tarM); pool.rotation.x=-Math.PI/2; pool.position.set(ox,.03,10); tarTunnel.add(pool); }
  tarTunnel.visible=false; scene.add(tarTunnel);
});
/* The dream plays itself, but [E] moves it on to the next image, so nobody sits through 55 seconds with no input. */
let dreamSteps=null, dreamIdx=0, dreamTimer=null, dreamSkipAt=0;
function dreamNext(){
  if(!dreamSteps)return;
  if(dreamTimer!=null){ clearTimeout(dreamTimer); pendingTimers.delete(dreamTimer); dreamTimer=null; }
  const step=dreamSteps[dreamIdx++]; if(!step){ dreamSteps=null; return; }
  speech?.stop(.025);
  step[1](); dreamSkipAt=performance.now()+700;
  const nxt=dreamSteps[dreamIdx];
  if(nxt){
    const steps=dreamSteps, index=dreamIdx;
    dreamTimer=later(()=>{
      dreamTimer=null;
      const advance=()=>{ if(dreamSteps===steps&&dreamIdx===index)dreamNext(); };
      if(speech)speech.finished.then(advance);
      else advance();
    },nxt[0]);
  } else dreamSteps=null;
}
function dreamCanSkip(){ return !!dreamSteps&&curZone==="dream1"&&player.seated&&!canStand&&performance.now()>dreamSkipAt; }
function dream1Sequence(){
  dread=0;
  dreamRun([
    [800,()=>say(null,"Two gray walls, facing each other. White light lives in their seams like something breathing.",5200)],
    [5400,()=>say(null,"Arches. Behind each pane of tinted glass: something kept. Something like a dream, pinned.",5200)],
    [5400,()=>{ figure.visible=true; figure.position.set(100,0,9); AU.drone();
      say(null,"A shape drifts down the corridor — long hair moving as if underwater. It stops at an arch. It looks in.",5600); }],
    [6000,()=>{ figure.visible=false; archGlass[1].opacity=.15; AU.creak(); say(null,"The arch opens.",2400); }],
    [2600,()=>{ dreamBeing.visible=true; AU.burst(.5,200,.2,1); dreamBeing.position.z=6;
      say(null,"A being floats out on thin matter, laid flat, as if on a stretcher. Then — it sits up.",5200); }],
    [5400,()=>{ dread=1; scene.fog.color.setHex(0x140c08); scene.background.setHex(0x140c08);
      for(const g of gleams){ g.material.color.setHex(0x2a1408); g.material.opacity=.8; } AU.sting(); tarTunnel.visible=true;
      say(null,"Space folds. A tunnel of tar and brick — a throat that yells for escape — the tar reaching, reaching, for a figure on the far side.",6200); }],
    [6600,()=>{ tarTunnel.visible=false; scene.fog.color.setHex(0x54565a); scene.background.setHex(0x54565a);
      for(const m of archGlass){ m.color.setHex(0x030304); m.opacity=1; m.emissive.setHex(0x000000); }
      say(null,"Back in the gray room. The arches stand open now — empty. Black voids where the dreams were kept.",5400); }],
    [5800,()=>{ figure.visible=true; figure.position.set(100,0,5.2); AU.drone();
      say(null,"The shadow bends over the being. In its hand: a needle.",4200); }],
    [4600,()=>{ dread=1; AU.sting(); AU.thud();
      say(null,"Top. Bottom. Under. Between the marrow. The floor learns a new color.",4600); }],
    [5000,()=>{ figure.visible=false; fadeTo(()=>wakeIn8001(),1600); }],
  ]);
}
function dreamRun(steps){ dreamSteps=steps; dreamIdx=0; dreamSkipAt=0; dreamTimer=later(()=>{ dreamTimer=null; dreamNext(); },steps[0][0]); }
function wakeIn8001(){
  GS.dream1Done=true; dread=.3;
  setZone("floor8"); seatPos={x:2.35,y:1.05,z:5.55}; player.x=2.35; player.z=5.55; player.yaw=-1.34; player.pitch=0;
  player.seated=true; canStand=true;
  say(null,"A year since Eileen. He wakes where he fell asleep: in the chair, in his coat, with the lamp still on.",6500);
  setObjective("Wake up. <b>[E] Stand.</b>");
}

/* Haldane's worn 1930s lobby materials: timber below stained plaster, inset stone floor. */
TEX.lobbyPanel=tex((g,S)=>{g.fillStyle='#777361';g.fillRect(0,0,S,S);grime(g,S,35,.24);speck(g,S,150,'rgba(0,0,0,.2)');});
TEX.lobbyStone=tex((g,S)=>{g.fillStyle='#5a5b52';g.fillRect(0,0,S,S);for(let y=0;y<S;y+=64)for(let x=0;x<S;x+=64){g.fillStyle=((x+y)/64)%2?'#3a413c':'#817e6b';g.fillRect(x+2,y+2,60,60);}grime(g,S,24,.22);});
TEX.stationTile=tex((g,S)=>{g.fillStyle='#8c9287';g.fillRect(0,0,S,S);for(let y=0;y<S;y+=32)for(let x=-32;x<S;x+=64){g.fillStyle=y===160?'#28443e':'#757f74';g.fillRect(x+(y/32%2)*32+1,y+1,62,30);}grime(g,S,26,.27);});
/* ════════ ZONE: GROUND LOBBY (beat 9) ════════ */
let frontDoorIx=null;
inZone("lobbyG",()=>{
  const ox=200;
  floorPlane(ox+5,3,10,6,TEX.lobbyStone,.65);
  ceilPlane(ox+5,3,10,6,3.0);
  wall("z",0,6,ox,3,0,TEX.lobbyPanel,3,.16); wall("z",0,6,ox+10,3,0,TEX.lobbyPanel,3,.16);
  wall("x",ox,ox+10,0,3,0,TEX.lobbyPanel,3,.16,[[ox+4.4,ox+5.6]]);   // south wall w/ front door gap
  wall("x",ox,ox+10,6,3,0,TEX.lobbyPanel,3,.16,[[ox+4.4,ox+5.6]]);   // north wall w/ back door gap
  // elevator (west)
  const ev=mkElevator(); at(ev,ox+.1,0,3,Math.PI/2); addCollider(ox+.2,3,.3,1.8,"elevG");
  interact(ev,"Elevator",()=>openElev("lobbyG"));
  // front door (south) — locked until Ending B metro phase
  const fd=mkDoor(plateTex("EXIT")); fd.position.set(ox+4.55,0,.08); scene.add(fd);
  doorTrim(ox+5,0,.1);
  const fdCol=addCollider(ox+5,.1,1.4,.35,"frontDoor");
  frontDoorIx=interact(fd,"Front doors — to the street",()=>{
    if(!GS.metroOpen){ AU.rattle(); say(null,"Chained for the night. The night porter quit in March; the chain didn't."); return; }
    travel("street",-96,3,Math.PI,()=>{ setObjective("The <b>subway</b>, at the end of the street. Go to her."); });
  });
  // back door (north) → alley
  const bd=mkDoor(plateTex("ALLEY")); bd.position.set(ox+4.55,0,5.92); scene.add(bd);
  doorTrim(ox+5,0,5.9);
  addCollider(ox+5,5.9,1.4,.35,"backDoor");
  interact(bd,"Back door — the alley",()=>{
    travel("alley",301.4,3,-Math.PI/2,()=>{
      if(GS.alley2){ say(null,"The rain has thinned. A crescent moon between the fire escapes. Sirens somewhere on the main road, going the other way.",5600); }
      else say(null,"The alley. Rain doing what rain does to garbage. The Old Restock Door waits at the far end.",4800);
      if(!GS.alley2)setObjective("Cross the alley. <b>Unlock the Old Restock Door.</b>"); });
  });
  // ══ dressing (ref: SH2 Wood Side lobby — reception window, notice board with the building map,
  //    a main staircase long since closed, small pools of warm light) ══
  const mb=mkMailboxes(); mb.position.set(ox+8,0,.12); scene.add(mb); addCollider(ox+8,.15,1.45,.25);
  { const ck=mkWallClock(11,40,true); ck.position.set(ox+8,2.45,.14); scene.add(ck);
    interact(ck,"The lobby clock",()=>say(null,"Eleven-forty here too. The whole building has agreed on the time and stopped there.")); }
  const plant=group(); { const pot=new THREE.Mesh(new THREE.CylinderGeometry(.16,.12,.26,8),M.woodDark); pot.position.y=.13; plant.add(pot);
    const stem=box(.03,.7,.03,new THREE.MeshLambertMaterial({color:0x3a3626})); stem.position.y=.6; stem.rotation.z=.3; plant.add(stem); }
  at(plant,ox+1.3,0,5.5); addCollider(ox+1.3,5.5,.4,.4);
  // reception window on the east wall — counter, dark glass, a bell nobody answers
  { const cnt=box(.55,.95,1.9,M.woodDark); cnt.position.set(ox+9.66,.475,3); scene.add(cnt); addCollider(ox+9.66,3,.6,2.0);
    const top=box(.62,.05,2.0,new THREE.MeshLambertMaterial({color:0x4a3a28})); top.position.set(ox+9.64,.97,3); scene.add(top);
    const glass=new THREE.Mesh(new THREE.PlaneGeometry(1.7,1.15),new THREE.MeshLambertMaterial({color:0x0c1210})); glass.position.set(ox+9.905,1.72,3); glass.rotation.y=-Math.PI/2; scene.add(glass);
    for(const gz of[2.1,3.9]){ const jf=box(.08,1.35,.1,M.woodDark); jf.position.set(ox+9.93,1.72,gz); scene.add(jf); }
    const hdw=box(.08,.12,1.9,M.woodDark); hdw.position.set(ox+9.93,2.36,3); scene.add(hdw);
    const rs=decal(tex((g,s)=>{ g.fillStyle="#2a241c"; g.fillRect(0,0,s,s); g.fillStyle="#b8a878"; g.font="bold 26px Courier New";
      g.textAlign="center"; g.fillText("RECEPTION",s/2,s/2+8); grime(g,s,6,.25); },256),1.3,.3);
    rs.position.set(ox+9.9,2.62,3); rs.rotation.y=-Math.PI/2; scene.add(rs);
    const bell=group(); { const dome=new THREE.Mesh(new THREE.SphereGeometry(.055,10,8,0,7,0,1.6),new THREE.MeshLambertMaterial({color:0x9a8148})); dome.position.y=.03; bell.add(dome);
      const base2=new THREE.Mesh(new THREE.CylinderGeometry(.07,.08,.02,10),M.metalDark); base2.position.y=.01; bell.add(base2); }
    bell.position.set(ox+9.6,1.0,2.5); scene.add(bell);
    interact(bell,"A brass service bell",()=>{ AU.key(); say("THOMAS","He doesn't ring it. A year ago there would have been someone to answer."); });
    const ledger=box(.34,.03,.26,M.paper); ledger.position.set(ox+9.62,1.0,3.5); ledger.rotation.y=.2; scene.add(ledger);
    interact(ledger,"The visitors' ledger",()=>say(null,"Open to last October. The pen has rolled into the gutter of the page and stayed there."));
    const gl=new THREE.PointLight(0xc8a060,.4,4.2,1.8); gl.position.set(ox+9.3,1.5,3); scene.add(gl); }
  // the main staircase — closed since long before tonight (elevator is the only way up)
  { const conc=new THREE.MeshLambertMaterial({map:TEX.concrete});
    for(let i=0;i<5;i++){ const top=.18*(i+1);
      const st=box(.56,top,1.0,conc); st.position.set(ox+6.9+i*.56,top/2,5.48); scene.add(st); }
    const cheek=box(2.9,1.05,.12,conc); cheek.position.set(ox+8.02,.52,4.95); scene.add(cheek);
    const dark=new THREE.Mesh(new THREE.PlaneGeometry(1.1,2.0),new THREE.MeshBasicMaterial({color:0x030405})); dark.position.set(ox+9.62,1.95,5.92); scene.add(dark);
    const ply=box(1.7,1.15,.05,new THREE.MeshLambertMaterial({color:0x5e4e3c})); ply.position.set(ox+7.5,.95,5.15); ply.rotation.z=.12; ply.rotation.y=-.08; scene.add(ply);
    { const grain=box(1.7,.03,.055,new THREE.MeshLambertMaterial({color:0x4c3e2f}));
      for(const gy of[-.32,.02,.36]){ const g2=grain.clone(); g2.position.y=gy; ply.add(g2); } }
    const cs=new THREE.Mesh(new THREE.PlaneGeometry(.9,.42),new THREE.MeshLambertMaterial({transparent:true,
      map:tex((g,s)=>{ g.fillStyle="#9a8f74"; g.fillRect(0,0,s,s); g.strokeStyle="#4a4234"; g.lineWidth=6; g.strokeRect(6,6,s-12,s-12);
        g.fillStyle="#6e241e"; g.font="bold 30px Courier New"; g.textAlign="center"; g.fillText("STAIRS CLOSED",s/2,s/2-8);
        g.fillStyle="#2e2a22"; g.font="bold 22px Courier New"; g.fillText("— USE LIFT —",s/2,s/2+26); grime(g,s,10,.4); },256)}));
    cs.position.set(0,.06,-.032); cs.rotation.y=Math.PI; ply.add(cs);   // mounted flat on the sheet
    addCollider(ox+8.1,5.4,3.4,1.3);
    interact(ply,"The stairwell, boarded over",()=>say(null,"Closed for repairs in a year that never came. The lift is the only way this building goes up."));}
  // bulletin board with the building map, by the front doors
  { const bb=box(1.35,.95,.05,M.woodDark); bb.position.set(ox+2.2,1.55,.14); scene.add(bb);
    const cork=decal(tex((g,s)=>{ g.fillStyle="#7a6844"; g.fillRect(0,0,s,s);
      for(let i=0;i<340;i++){ g.fillStyle=Math.random()>.5?"#6d5c3a":"#84714c"; g.fillRect(Math.random()*s,Math.random()*s,2,2); }
      g.fillStyle="#d8d0b8"; g.fillRect(22,26,88,110); g.strokeStyle="#3a362c"; g.lineWidth=2;
      for(const [rx,ry2,rw,rh] of[[30,36,30,20],[66,36,36,20],[30,64,72,14],[30,86,20,40],[58,86,44,18],[58,112,44,14]])g.strokeRect(rx,ry2,rw,rh);
      g.fillStyle="#22201a"; g.font="bold 11px Courier New"; g.fillText("HALDANE COURT",26,22); g.font="9px Courier New"; g.fillText("FLOOR PLAN",34,132);
      g.fillStyle="#c8c0a0"; g.fillRect(128,30,80,52); g.fillStyle="#4a4436"; g.font="8px Courier New";
      g.fillText("BIN DAY IS",136,46); g.fillText("TUESDAY.",136,58); g.fillText("IT HAS BEEN",136,70); g.fillText("TUESDAY.",136,80);
      g.fillStyle="#b8ae90"; g.fillRect(128,94,80,44); g.fillStyle="#4a4436"; g.fillText("PIANO LESSONS",132,110); g.fillText("FLAT 2104",132,122);
      grime(g,s,6,.2); },256),1.22,.82);
    cork.position.set(ox+2.2,1.55,.175); scene.add(cork);
    interact(bb,"The notice board",()=>say(null,"A floor plan gone yellow. Twenty-one floors of other people's lives, and two flats that matter: 8001, and the roof."));}
  // building name over the doors, mat below them, radiator by the lift
  { const hs=decal(tex((g,s)=>{ g.fillStyle="#241f18"; g.fillRect(0,0,s,s); g.fillStyle="#a89468"; g.font="bold 30px Courier New";
      g.textAlign="center"; g.fillText("HALDANE COURT",s/2,s/2+10); grime(g,s,8,.3); },256),1.7,.32);
    hs.position.set(ox+5,2.62,.13); scene.add(hs);
    const mat=new THREE.Mesh(new THREE.PlaneGeometry(1.5,.8),new THREE.MeshLambertMaterial({color:0x181a16}));
    mat.rotation.x=-Math.PI/2; mat.position.set(ox+5,.012,.9); scene.add(mat);
    const rad=mkRadiator(); at(rad,ox+.4,0,1.2,Math.PI/2); addCollider(ox+.4,1.2,.3,.95); }
  const fl=mkFluorescent(); fl.position.set(ox+5,2.94,3); scene.add(fl);
  const fl2=mkFluorescent(); fl2.position.set(ox+2,2.94,3); scene.add(fl2); flickers.push(fl2);
});

/* ════════ ZONE: ALLEY (beats 10 & 14) ════════ */
let restockDoor=null, moonSpr=null;
/* shared ambient-FX state (steam pulse, neon flicker, beacon blink, fairy bulb) */
let fxSteams=[], neonSignMesh=null, neonLight=null, fxBeacons=[], fxFairyBulb=null;
inZone("alley",()=>{
  const ox=300;
  floorPlane(ox+11,3,22,6,TEX.asphalt,1.4);
  wall("x",ox,ox+22,0,8,0,TEX.brickExt,.45,.2);
  wall("x",ox,ox+22,6,8,0,TEX.brickExt,.45,.2,[[ox+17.3,ox+18.5]]); // restock door gap
  wall("z",0,6,ox+22,8,0,TEX.brickExt,.45,.2);
  wall("z",0,6,ox,8,0,TEX.brickExt,.45,.2,[[2.3,3.7]]); // back-door gap
  // back door (west) → lobbyG — a steel service door under a caged lamp
  const steelTex=tex((g,s)=>{ g.fillStyle="#3d4348"; g.fillRect(0,0,s,s);
    g.fillStyle="#333940"; for(let i=0;i<5;i++)g.fillRect(0,10+i*24,s,3);
    g.fillStyle="#565e66"; g.fillRect(8,s-34,s-16,26); // kickplate
    g.fillStyle="#6a7078"; g.fillRect(s-30,58,14,4);   // handle
    grime(g,s,12,.35); },128);
  const bd=mkDoor(null); bd.children[0].material=new THREE.MeshLambertMaterial({map:steelTex});
  bd.position.set(ox+.08,0,3.45); bd.rotation.y=Math.PI/2; scene.add(bd);
  doorTrim(ox+.1,0,3.0,Math.PI/2,M.metalDark);
  addCollider(ox+.15,3.0,.35,1.5);
  { const stcl=decal(tex((g,s)=>{ g.clearRect(0,0,s,s); g.fillStyle="#98a0a8"; g.font="bold 21px Courier New"; g.textAlign="center";
      g.fillText("HALDANE COURT",s/2,s/2-8); g.fillText("SERVICE",s/2,s/2+18); },256),.72,.34);
    stcl.position.set(ox+.16,1.78,3.0); stcl.rotation.y=Math.PI/2; scene.add(stcl);
    const cage=box(.2,.14,.2,M.metalDark); cage.position.set(ox+.22,2.62,3.0); scene.add(cage);
    const cl=new THREE.PointLight(0xc8a060,.75,6,1.7); cl.position.set(ox+.5,2.5,3.0); scene.add(cl);
    const buzz=box(.1,.16,.05,M.metalDark); buzz.position.set(ox+.14,1.25,2.28); scene.add(buzz);
    interact(buzz,"The service buzzer",()=>{ AU.rattle(); say(null,"A dry click. Whatever it used to ring is long past ringing."); });
    const vent=box(.05,.32,.55,M.metal); vent.position.set(ox+.14,2.85,3.0); scene.add(vent);
    const sill=box(.06,.1,1.35,new THREE.MeshLambertMaterial({map:TEX.concrete})); sill.position.set(ox+.2,.05,3.0); scene.add(sill); }
  interact(bd,"Back into the building",()=>travel("lobbyG",205,5.2,Math.PI,()=>{}));
  // Old Restock Door (east end, north wall)
  restockDoor=mkDoor(tex((g,s)=>{ g.fillStyle="#4a3020"; g.fillRect(0,0,s,s);
    g.fillStyle="#c8b890"; g.font="bold 30px Courier New"; g.textAlign="center";
    g.fillText("OLD",s/2,s/2-14); g.fillText("RESTOCK",s/2,s/2+22); grime(g,s,10,.3); },128));
  restockDoor.position.set(ox+17.45,0,5.92); scene.add(restockDoor);
  doorTrim(ox+17.9,0,5.9,0,M.metalDark);
  { // gooseneck lamp over the door — the alley's one deliberate pool of light
    const arm=box(.06,.06,.7,M.metalDark); arm.position.set(ox+17.9,2.75,5.55); scene.add(arm);
    const shade=new THREE.Mesh(new THREE.CylinderGeometry(.16,.24,.16,10),M.metalDark); shade.position.set(ox+17.9,2.66,5.22); scene.add(shade);
    const gl=new THREE.PointLight(0xd8b070,.9,6.5,1.6); gl.position.set(ox+17.9,2.45,5.2); scene.add(gl);
    const sg=decal(tex((g,s)=>{ g.fillStyle="#2c2620"; g.fillRect(0,0,s,s); g.fillStyle="#a89468"; g.font="bold 17px Courier New"; g.textAlign="center";
      g.fillText("DELIVERIES:",s/2,s/2-8); g.fillText("RING FRONT DESK",s/2,s/2+14); grime(g,s,8,.35); },256),.66,.3);
    sg.position.set(ox+16.6,1.7,5.88); sg.rotation.y=Math.PI; scene.add(sg);
    for(let i=0;i<3;i++){ const cr=box(.46,.34,.4,new THREE.MeshLambertMaterial({color:i%2?0x4a5238:0x54402c}));
      cr.position.set(ox+19.2,.17+(i>1?.35:0),5.2-(i%2)*.3); cr.rotation.y=.2+i*.5; scene.add(cr); }
    addCollider(ox+19.2,5.1,.9,.9);
    const sill=box(1.3,.1,.08,new THREE.MeshLambertMaterial({map:TEX.concrete})); sill.position.set(ox+17.9,.05,5.85); scene.add(sill); }
  const rdCol=addCollider(ox+17.9,5.9,1.3,.35,"restockDoor");
  interact(restockDoor,"The Old Restock Door",()=>{
    if(GS.restockUnlocked){ AU.doorHeavy(); travel("restock",405,6.6,0); return; }
    if(inv.has("key_restock")){ GS.restockUnlocked=true; AU.key(); AU.doorHeavy();
      say("THOMAS","Her key. His hands remember how a lock gives.");
      setObjective("Inside: the restock room. <b>Find the generator.</b>");
      later(()=>travel("restock",405,6.6,0),1200); }
    else { AU.rattle(); say(null,"Locked. Old brass. The kind of lock a small key with a worn head would fit."); }
  });
  // ══ dressing — damp, lived-in, seedy (ref: SH2 palette = colour from materials, small pools of light) ══
  // wet asphalt: puddles reflecting the sky (radial-gradient planes)
  const puddleTex=tex((g,s)=>{ g.clearRect(0,0,s,s); const r=g.createRadialGradient(s/2,s/2,4,s/2,s/2,s/2);
    r.addColorStop(0,"rgba(38,48,66,.85)"); r.addColorStop(.7,"rgba(24,30,44,.5)"); r.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=r; g.beginPath(); g.ellipse(s/2,s/2,s*.48,s*.3,0,0,7); g.fill(); },128);
  for(const [px,pz,pw,pr] of[[ox+5.5,2.4,1.8,.3],[ox+9.5,4.2,2.4,1.2],[ox+13.6,1.5,1.6,2.2],[ox+18.6,3.4,2.0,.7],[ox+2.6,4.6,1.4,1.9]]){
    const pd=new THREE.Mesh(new THREE.PlaneGeometry(pw,pw*.55),new THREE.MeshBasicMaterial({map:puddleTex,transparent:true,depthWrite:false}));
    pd.rotation.x=-Math.PI/2; pd.rotation.z=pr; pd.position.set(px,.015,pz); scene.add(pd); }
  // dumpster corner: dumpster + pallet + beer crates + cardboard + bags drifted around it
  const dmp=mkDumpster(); at(dmp,ox+7,0,5.2,0); addCollider(ox+7,5.2,1.8,1);
  { const pal=box(1.1,.1,.8,M.woodDark); pal.position.set(ox+8.5,.05,5.3); pal.rotation.y=.3; scene.add(pal);
    for(let i=0;i<2;i++){ const cr=box(.42,.3,.32,new THREE.MeshLambertMaterial({color:0x5a2a20})); cr.position.set(ox+8.4+i*.1,.15+i*.31,5.25); cr.rotation.y=.3+i*.4; scene.add(cr); }
    const cb=box(.5,.42,.45,new THREE.MeshLambertMaterial({color:0x6a5638})); cb.position.set(ox+5.9,.21,5.35); cb.rotation.y=-.4; scene.add(cb);
    const cb2=box(.4,.32,.4,new THREE.MeshLambertMaterial({color:0x75603c})); cb2.position.set(ox+6.0,.55,5.3); cb2.rotation.y=.2; scene.add(cb2); }
  for(const [x,z] of[[ox+4,.7],[ox+11,5.2],[ox+14,.8],[ox+19.5,.9],[ox+7.9,4.7]]){
    const bag=new THREE.Mesh(new THREE.SphereGeometry(.3,7,5),new THREE.MeshLambertMaterial({color:0x14161a}));
    bag.scale.y=.7; bag.position.set(x,.2,z); scene.add(bag); addCollider(x,z,.55,.55); }
  // ══ REAL fire escape (north wall, above the dumpster): platforms + angled stair runs + rails + drop ladder ══
  { const feM=M.metalDark;
    for(let lvl=0;lvl<3;lvl++){ const y=2.6+lvl*1.9;
      const plat=box(3.0,.07,.95,feM); plat.position.set(ox+5,y,5.45); scene.add(plat);
      // grated look: thin slats under platform
      for(let sl=0;sl<5;sl++){ const s2=box(3.0,.02,.05,M.metal); s2.position.set(ox+5,y-.05,5.05+sl*.2); scene.add(s2); }
      const rail=box(3.0,.06,.04,feM); rail.position.set(ox+5,y+.95,5.0); scene.add(rail);
      for(const rx of[-1.4,-.7,0,.7,1.4]){ const p2=box(.04,.95,.04,feM); p2.position.set(ox+5+rx,y+.48,5.0); scene.add(p2); }
      // diagonal stair run to the level above (alternating direction, treads climbing across the platform)
      if(lvl<2){ const dir=lvl%2?-1:1;
        const stringer=box(2.6,.07,.07,feM);
        stringer.position.set(ox+5,y+.95,5.45); stringer.rotation.z=dir*.63; scene.add(stringer);
        for(let st=0;st<6;st++){ const t2=st/5;
          const tread=box(.5,.035,.7,M.metal);
          tread.position.set(ox+5+dir*(t2*2.2-1.1), y+.2+t2*1.5, 5.45); scene.add(tread); } } }
    // counterweight drop ladder, ends out of reach (classic alley beat)
    for(const lz of[5.25,5.65]){ const r2=box(.05,2.0,.05,feM); r2.position.set(ox+3.7,1.7,lz); scene.add(r2); }
    for(let rung=0;rung<6;rung++){ const rg=box(.05,.05,.44,M.metal); rg.position.set(ox+3.7,1.0+rung*.32,5.45); scene.add(rg); } }
  // ══ overhead cables sagging across the alley ══
  for(const [cx,cy,sag] of[[ox+6.5,6.4,.5],[ox+12,5.8,.7],[ox+17,6.6,.4]]){
    for(let seg=0;seg<5;seg++){ const t2=seg/4, z1=t2*6;
      const dip=Math.sin(t2*Math.PI)*sag;
      const c2=box(.03,.03,1.6,new THREE.MeshLambertMaterial({color:0x0c0c0e}));
      c2.position.set(cx,cy-dip,z1*.83+.5); c2.rotation.x=Math.cos(t2*Math.PI)*sag*.5; scene.add(c2); } }
  // ══ wall furniture: downspouts, AC units, barred window with sickly light ══
  for(const [dx,dz] of[[ox+3.2,.35],[ox+15.8,5.56],[ox+20.8,.35]]){
    const ds=new THREE.Mesh(new THREE.CylinderGeometry(.07,.07,7.6,7),M.metalDark); ds.position.set(dx,3.8,dz); scene.add(ds);
    const shoe=new THREE.Mesh(new THREE.CylinderGeometry(.07,.09,.5,7),M.metalDark); shoe.position.set(dx,.25,dz+.12); shoe.rotation.x=.6; scene.add(shoe); }
  for(const [ax,az,ry] of[[ox+9.5,.3,0],[ox+13.5,5.72,Math.PI],[ox+18.5,.3,0]]){
    const ac=box(.8,.55,.42,M.metal); ac.position.set(ax,3.1,az+.2*(ry?-1:1)); scene.add(ac);
    const grill=box(.6,.35,.03,M.metalDark); grill.position.set(ax,3.1,az+(ry?-.42:.42)); scene.add(grill);
    const brk=box(.9,.05,.5,M.metalDark); brk.position.set(ax,2.8,az+.2*(ry?-1:1)); scene.add(brk); }
  { // barred window, south wall — weak sickly green spill (damp SH palette accent)
    const rec=new THREE.Mesh(new THREE.PlaneGeometry(1.1,.9),new THREE.MeshBasicMaterial({color:0x141c12}));
    rec.position.set(ox+10.5,1.9,.22); scene.add(rec);
    for(let b2=0;b2<4;b2++){ const bar=box(.04,.9,.04,M.metalDark); bar.position.set(ox+10.1+b2*.27,1.9,.26); scene.add(bar); }
    const sill=box(1.2,.07,.14,new THREE.MeshLambertMaterial({map:TEX.concrete})); sill.position.set(ox+10.5,1.42,.26); scene.add(sill);
    const wlt=new THREE.PointLight(0x7a9060,.35,4.5,2); wlt.position.set(ox+10.5,1.8,.7); scene.add(wlt); }
  // ══ steam grate mid-alley (pulsing translucent plumes) ══
  { const grate=new THREE.Mesh(new THREE.PlaneGeometry(1.0,.7),new THREE.MeshBasicMaterial({color:0x08090b}));
    grate.rotation.x=-Math.PI/2; grate.position.set(ox+13.5,.02,2.4); scene.add(grate);
    for(let gb=0;gb<5;gb++){ const gbar=box(.06,.012,.7,M.metalDark); gbar.position.set(ox+13.15+gb*.18,.03,2.4); scene.add(gbar); }
    const steamTex=tex((g,s)=>{ g.clearRect(0,0,s,s); const r=g.createRadialGradient(s/2,s*.75,6,s/2,s*.45,s*.55);
      r.addColorStop(0,"rgba(170,180,190,.5)"); r.addColorStop(1,"rgba(170,180,190,0)"); g.fillStyle=r; g.fillRect(0,0,s,s); },128);
    for(let sq=0;sq<3;sq++){ const st=new THREE.Mesh(new THREE.PlaneGeometry(.9,1.5),
        new THREE.MeshBasicMaterial({map:steamTex,transparent:true,depthWrite:false,opacity:.28}));
      st.position.set(ox+13.5,.8+sq*.55,2.4); st.rotation.y=sq*1.1; fxSteams.push(st); scene.add(st); } }
  // ══ graffiti + peeling posters ══
  { const graf=tex((g,s)=>{ g.clearRect(0,0,s,s); g.strokeStyle="rgba(150,60,50,.75)"; g.lineWidth=9; g.lineJoin="round";
      g.beginPath(); g.moveTo(14,86); g.quadraticCurveTo(34,18,58,72); g.quadraticCurveTo(76,110,96,40); g.stroke();
      g.strokeStyle="rgba(90,110,140,.55)"; g.lineWidth=5; g.beginPath(); g.moveTo(20,104); g.lineTo(108,96); g.stroke(); },128);
    const gd=new THREE.Mesh(new THREE.PlaneGeometry(2.4,1.5),new THREE.MeshBasicMaterial({map:graf,transparent:true,depthWrite:false}));
    gd.position.set(ox+9.7,1.5,5.78); gd.rotation.y=Math.PI; scene.add(gd); }
  const posterTex=(lines,bg)=>tex((g,s)=>{ g.fillStyle=bg; g.fillRect(6,4,s-12,s-8); g.fillStyle="rgba(0,0,0,.25)"; g.fillRect(6,s*.62,s-12,s*.3);
    g.fillStyle="#c8beac"; g.font="bold 17px Courier New"; g.textAlign="center"; lines.forEach((l2,i2)=>g.fillText(l2,s/2,26+i2*20)); grime(g,s,8,.35); },128);
  [[ox+6.2,1.7,["ROOM","TO","LET"], "#4a4438",0],[ox+16.4,1.9,["MISSING","HAVE YOU","SEEN"], "#54483a",.08],[ox+16.9,1.6,["",""],"#3a3a40",-.1]].forEach(([px2,py2,ls,bg,rz])=>{
    const po=new THREE.Mesh(new THREE.PlaneGeometry(.62,.82),new THREE.MeshBasicMaterial({map:posterTex(ls,bg),transparent:true}));
    po.position.set(px2,py2,.22); po.rotation.z=rz; scene.add(po); });
  // ══ chain-link fence partition near the dead end — the neon world beyond, out of reach ══
  { const fenceTex=tex((g,s)=>{ g.clearRect(0,0,s,s); g.strokeStyle="rgba(120,126,134,.8)"; g.lineWidth=2;
      for(let i2=-8;i2<16;i2++){ g.beginPath(); g.moveTo(i2*16,0); g.lineTo(i2*16+s,s); g.stroke();
        g.beginPath(); g.moveTo(i2*16+s,0); g.lineTo(i2*16,s); g.stroke(); } },128);
    fenceTex.wrapS=fenceTex.wrapT=THREE.RepeatWrapping; fenceTex.repeat.set(4,2);
    const fence=new THREE.Mesh(new THREE.PlaneGeometry(6,3.2),new THREE.MeshBasicMaterial({map:fenceTex,transparent:true,side:THREE.DoubleSide,depthWrite:false}));
    fence.position.set(ox+20.3,1.6,3); fence.rotation.y=Math.PI/2; scene.add(fence);
    for(const fz of[.4,3,5.6]){ const fp=new THREE.Mesh(new THREE.CylinderGeometry(.05,.05,3.3,7),M.metalDark); fp.position.set(ox+20.3,1.65,fz); scene.add(fp); }
    const topRail=box(.05,.05,5.6,M.metalDark); topRail.position.set(ox+20.3,3.25,3); scene.add(topRail);
    addCollider(ox+20.3,3,.25,5.6);
    interact(fence,"Chain-link — padlocked",()=>say(null,"A padlock gone orange with rust. Whatever is open past the fence, it isn't open to him."));
    // trash drifted against the fence
    for(const [tx2,tz2] of[[ox+20.0,1.4],[ox+20.05,4.3],[ox+19.9,2.5]]){ const tb=new THREE.Mesh(new THREE.SphereGeometry(.22,6,5),new THREE.MeshLambertMaterial({color:0x191b1e}));
      tb.scale.y=.6; tb.position.set(tx2,.14,tz2); scene.add(tb); } }
  // ══ dead neon beyond the fence — "OPEN", only half alive, buzzing red-pink ══
  { neonSignMesh=new THREE.Mesh(new THREE.PlaneGeometry(1.7,.55),new THREE.MeshBasicMaterial({transparent:true,map:tex((g,s)=>{
      g.clearRect(0,0,s,s); g.font="bold 52px Courier New"; g.textAlign="center";
      g.shadowColor="rgba(220,70,90,.9)"; g.shadowBlur=16; g.fillStyle="#e86a80"; g.fillText("OP",s/2-30,s/2+18);
      g.shadowBlur=0; g.fillStyle="rgba(90,40,48,.7)"; g.fillText("EN",s/2+34,s/2+18); },128)}));
    neonSignMesh.scale.set(1.35,1.35,1); neonSignMesh.position.set(ox+21.8,4.35,3); neonSignMesh.rotation.y=-Math.PI/2; scene.add(neonSignMesh);
    neonLight=new THREE.PointLight(0xd85a70,.55,8,1.7); neonLight.position.set(ox+21.3,4.1,3); scene.add(neonLight); }
  // ══ lighting: sodium bracket over the back door + existing caged bulb at restock ══
  { const brk2=box(.14,.1,.5,M.metalDark); brk2.position.set(ox+.28,3.3,3.5); scene.add(brk2);
    const head=box(.3,.14,.3,M.metalDark); head.position.set(ox+.55,3.24,3.5); scene.add(head);
    const sod=new THREE.PointLight(0xc87830,.75,6,1.7); sod.position.set(ox+.6,3.0,3.5); scene.add(sod); }
  // one caged bulb over the restock door
  const cl=new THREE.PointLight(0xc89050,.8,5,1.7); cl.position.set(ox+17.9,2.4,5.5); scene.add(cl);
  const fix=box(.16,.12,.16,M.metalDark); fix.position.set(ox+17.9,2.5,5.7); scene.add(fix);
  // crescent moon (state 2)
  moonSpr=new THREE.Mesh(new THREE.PlaneGeometry(1.6,1.6),new THREE.MeshBasicMaterial({transparent:true,opacity:.9,map:tex((g,s)=>{
    g.clearRect(0,0,s,s); g.fillStyle="#e8e4d0"; g.beginPath(); g.arc(s/2,s/2,58,0,7); g.fill();
    g.globalCompositeOperation="destination-out"; g.beginPath(); g.arc(s/2+30,s/2-10,54,0,7); g.fill(); },128)}));
  moonSpr.position.set(ox+11,7.4,3); moonSpr.visible=false; scene.add(moonSpr);
});

/* ════════ ZONE: RESTOCK ROOM (beats 11 & 13 — generator, then 24 boxes) ════════ */
let genProp=null, mossSet=null, genSet=null, crates=[], genLight=null;
const restockBeforeColliders=[];
const BOX_ICONS=["crescent","triangle","spiral"];
const wallIcons=[]; // the three wall marks; faded up by the torch in fullGameTick
inZone("restock",()=>{
  const ox=400;
  floorPlane(ox+5,4,10,8,TEX.concrete,1.1,0x8a8078);
  ceilPlane(ox+5,4,10,8,2.8);
  wall("x",ox,ox+10,0,2.8,0,TEX.concrete,.8,.16);
  wall("x",ox,ox+10,8,2.8,0,TEX.concrete,.8,.16,[[ox+4.3,ox+5.7]]); // door gap (north, to alley)
  wall("z",0,8,ox,2.8,0,TEX.concrete,.8,.16); wall("z",0,8,ox+10,2.8,0,TEX.concrete,.8,.16);
  const dr=mkDoor(plateTex("EXIT")); dr.position.set(ox+4.45,0,7.9); scene.add(dr);
  doorTrim(ox+4.9,0,7.9);
  addCollider(ox+5,7.9,1.5,.35);
  interact(dr,"Back to the alley",()=>{
    if(GS.boxPhase&&!(GS.boxFound.key&&GS.boxFound.piece)){ say("THOMAS","Not yet. Whatever she left me is in these boxes."); return; }
    AU.doorHeavy();
    travel("alley",317.9,4.9,Math.PI,()=>{ if(GS.alley2){
      say(null,"The rain has thinned to a hiss. A crescent moon. Sirens on the main road, far off, no business of his.",5400);
      setObjective("Back through the lobby. <b>Elevator — the 21st floor.</b>"); } });
  });
  /* ---- state 1: generator dressing ---- */
  genSet=new THREE.Group(); scene.add(genSet);
  genProp=mkGenerator(); genProp.position.set(ox+8.6,0,4); genProp.rotation.y=-Math.PI/2; genSet.add(genProp);
  restockBeforeColliders.push(addCollider(ox+8.6,4,.8,1.4));
  // shelving skeletons
  for(const z of[1.2,6.8]){ for(let i=0;i<3;i++){ const sh=box(2.6,.05,.5,M.woodDark); sh.position.set(ox+2.4,.5+i*.7,z); genSet.add(sh); }
    const p1=box(.06,2,.06,M.metalDark); p1.position.set(ox+1.2,1,z); genSet.add(p1);
    const p2=p1.clone(); p2.position.x=ox+3.6; genSet.add(p2); restockBeforeColliders.push(addCollider(ox+2.4,z,2.8,.6)); }
  // n_order1 note pinned by generator
  const no1=new THREE.Mesh(new THREE.PlaneGeometry(.2,.26),new THREE.MeshLambertMaterial({map:TEX.noteSmall}));
  no1.position.set(ox+9.9,1.5,4); no1.rotation.y=-Math.PI/2; scene.add(no1);
  interact(no1,"A page, pinned by the generator",()=>{ AU.paper(); collectNote("n_order1"); openNote("n_order1"); });
  genLight=new THREE.PointLight(0xc8a070,0,7,1.6); genLight.position.set(ox+5,2.5,4); scene.add(genLight);
  const bulb=box(.1,.14,.1,M.metalDark); bulb.position.set(ox+5,2.7,4); scene.add(bulb);
  interact(genProp,"The generator",()=>{
    if(GS.generatorOn)return;
    GS.generatorOn=true; AU.valve(); setLoop("genHum",true); genProp.userData.lever.rotation.z=-.5;
    genLight.intensity=1.2; say(null,"It catches. It coughs. It runs. The bulb overhead remembers its job—",3400);
    afterSpeech(()=>{ setLoop("genHum",false); AU.sting(); dread=1;
      fadeTo(()=>startChase(),900); },3600);
  });
  /* ---- state 2: mossy brick + 24 boxes (hidden until after chase) ---- */
  mossSet=new THREE.Group(); mossSet.visible=false; scene.add(mossSet);
  const skin=(x1,x2,z,face)=>{ const p=new THREE.Mesh(new THREE.PlaneGeometry(x2-x1,2.8),surf(TEX.mossBrick,x2-x1,2.8,.7));
    p.position.set((x1+x2)/2,1.4,z); p.rotation.y=face; mossSet.add(p); };
  skin(ox,ox+10,.1,0); skin(ox,ox+10,7.9,Math.PI);
  { const p=new THREE.Mesh(new THREE.PlaneGeometry(8,2.8),surf(TEX.mossBrick,8,2.8,.7)); p.rotation.y=Math.PI/2; p.position.set(ox+.1,1.4,4); mossSet.add(p);
    const p2=p.clone(); p2.rotation.y=-Math.PI/2; p2.position.x=ox+9.9; mossSet.add(p2); }
  // wall icons (3 glyphs scratched into the moss)
  const iconAt=[[ox+2.2,1.6,.12,0],[ox+9.88,1.7,2.2,-Math.PI/2],[ox+6.4,1.5,7.88,Math.PI]];
  BOX_ICONS.forEach((k,i)=>{ const d=decal(iconTex(k),.5,.5); d.material.opacity=.06; d.position.set(iconAt[i][0],iconAt[i][1],iconAt[i][2]); d.rotation.y=iconAt[i][3]; mossSet.add(d); wallIcons.push(d); });
  // 24 crates, 3 marked
  const spots=[]; for(let r=0;r<4;r++)for(let c=0;c<6;c++)spots.push([ox+1.4+c*1.45,1.6+r*1.55]);
  const marked=[3,10,20]; // crate indices carrying the three wall icons (fixed per session)
  const rewards={3:"key",10:"piece",20:"note"};
  const decoys={1:"cross",7:"bars",14:"square",17:"zigzag",22:"cross"}; // marked, but with symbols that are on no wall
  spots.forEach(([x,z],i)=>{
    // small jitter and a collider the size of the box keep every aisle walkable (>= .11 m spare beside a .6 m player)
    const cr=mkCrate24(); cr.position.set(x+(Math.random()-.5)*.1,0,z+(Math.random()-.5)*.1); cr.rotation.y=(Math.random()-.5)*.3; mossSet.add(cr);
    cr.userData.collider=addCollider(cr.position.x,cr.position.z,.64,.64); cr.userData.collider.on=false;
    const mi=marked.indexOf(i); const icon=mi>=0?BOX_ICONS[mi]:decoys[i];
    if(mi>=0)cr.userData.reward=rewards[i];
    if(icon){ const d=decal(iconTex(icon),.24,.24); d.position.set(0,.3,.33); cr.add(d);
      const top=decal(iconTex(icon),.36,.36); top.rotation.x=-Math.PI/2; top.position.set(0,.037,0); cr.userData.lid.add(top);
    }
    cr.userData.opened=false; crates.push(cr);
    interact(cr,icon?`Open box — ${icon} mark`:"Open unmarked box",()=>openCrate(cr));
  });
  const ml=new THREE.PointLight(0xa8b090,0,8,1.6); ml.position.set(ox+5,2.5,4); mossSet.add(ml); mossSet.userData.light=ml;
});
function syncRestock(){
  genSet.visible=!GS.boxPhase; mossSet.visible=GS.boxPhase;
  restockBeforeColliders.forEach(c=>c.on=!GS.boxPhase);
  crates.forEach(c=>c.userData.collider.on=GS.boxPhase);
  mossSet.userData.light.intensity=GS.boxPhase?.72:0;
  genLight.intensity=GS.generatorOn&&!GS.boxPhase?1.2:0;
}
function syncCrateIx(){ crates.forEach(c=>{ if(c.userData.ix)c.userData.ix.enabled=!c.userData.opened; }); }
function resetBoxAttempt(){
  GS.boxTries=0;
  crates.forEach(c=>{
    const keep=c.userData.reward&&GS.boxFound[c.userData.reward];
    c.userData.opened=!!keep;
    c.userData.lid.position.set(0,keep?.2:.575,keep?-.5:0);
    c.userData.lid.rotation.x=keep?-1.2:0;
  });
  AU.sting(); dread=.75;
  say(null,"Six boxes. He stops to steady his hands. Match the three wall symbols to the lids. Recovered items are safe; six fresh tries remain.",6500);
}
/* The box room's cost: six lids without both finds and the room goes out. He comes to at the door with a weaker torch,
   and the wall marks have to be found again. What he has already recovered stays recovered. */
function boxBlackout(){
  if(!GS.boxPhase||curZone!=="restock"||(GS.boxFound.key&&GS.boxFound.piece))return;
  AU.sting(); dread=1;
  fadeTo(()=>{ if(GS.boxTries>=6)resetBoxAttempt();
    player.x=405; player.z=7; player.yaw=0; player.pitch=-.1;
    if(torchOn)toggleTorch(); battery=Math.max(0,battery-25);
    for(const d of wallIcons){ d.material.opacity=.06; d.userData.revealed=false; }
    dread=.8; setObjective("Match the <b>wall symbols</b> to the boxes. <b>6/6</b> openings remain.");
    say(null,"Six wrong lids. His hands stop working, and the room goes out like a match. When it comes back he is at the door, the torch is weaker, and the marks have sunk back into the brick.",7600); },900);
}
function openCrate(cr){
  if(!GS.boxPhase||cr.userData.opened)return;
  const fresh=GS.boxTries>=6; if(fresh)resetBoxAttempt();
  // after a fresh attempt, let the reset line be read before the box's own line replaces it
  const tell=(who,text)=>fresh?later(()=>say(who,text),3600):say(who,text);
  GS.boxTries++;
  cr.userData.opened=true; cr.userData.lid.position.set(0,.2,-.5); cr.userData.lid.rotation.x=-1.2; AU.creak();
  const reward=cr.userData.reward;
  if(reward&&!GS.boxFound[reward]){
    GS.boxFound[reward]=true;
    if(reward==="key"){ give("key_terrace","🗝","TERRACE"); tell("THOMAS","TERRACE. Her lettering on the fob."); }
    if(reward==="piece"){ give("piece2","🧩","PIECE #2"); tell(null,"A second fragment. The edge of a key begins to emerge."); }
    if(reward==="note"){ collectNote("n_boxes"); openNote("n_boxes"); }
  } else if(!fresh)say(null,"Dust, old packing paper. No trace of her. The marks on the walls are worth another look, under the torch.");
  syncCrateIx();
  if(GS.boxFound.key&&GS.boxFound.piece){ GS.alley2=true; GS.elev21=true;
    setObjective("Take the elevator to <b>21</b>. The terrace key fits the door above the stairs.");
    if(moonSpr)moonSpr.visible=true;
  } else setObjective(`Match the <b>wall symbols</b> to the boxes. <b>${6-GS.boxTries}/6</b> openings remain.`);
  if(GS.boxTries>=6)later(boxBlackout,2600);
}
/* The chase has a cost: a wall of dark follows him down the corridor a little slower than a walk.
   Keep moving and it never arrives; stand still for about five seconds (long enough to read the opening line) and the corridor starts over. */
const CHASE_DARK_SPEED=2.3, CHASE_DARK_START=56;
let chaseDark=null, chaseDarkZ=CHASE_DARK_START, chaseLost=false;
function resetChase(){
  player.x=502; player.z=44; player.yaw=0; player.pitch=0; player.seated=false;
  figure.visible=true; figure.position.set(502,0,32);
  chaseDarkZ=CHASE_DARK_START; chaseLost=false; if(chaseDark)chaseDark.position.z=chaseDarkZ;
}
function startChase(){
  autosaveCheckpoint(); // dreams cannot be saved in, so the moment before one always is
  setZone("dream2"); GS.chase=true; dread=.7;
  resetChase();
  AU.drone();
  say(null,"A hallway that was never on any floor plan. At the end of it: her shape, already walking away. Behind him, the lights are going out.",5600);
  setObjective("<b>Follow her.</b> Don't let the dark catch up.");
}
function loseChase(){
  if(chaseLost)return; chaseLost=true; AU.sting(); dread=1;
  fadeTo(()=>{ resetChase(); dread=.8;
    say(null,"The dark closes over him — and the corridor begins again. She is exactly as far away as before.",5200); },900);
}
function chaseTick(dt){
  if(chaseLost)return;
  chaseDarkZ-=dt*CHASE_DARK_SPEED; chaseDark.position.z=chaseDarkZ;
  const gap=chaseDarkZ-player.z;
  dread=Math.max(dread,Math.min(1,1-gap/7));
  AU.chaseStart(); AU.chaseSet(Math.max(0,Math.min(1,1-gap/12)));
  if(gap<.5)loseChase();
}

/* ════════ ZONE: DREAM 2 — the chase (beat 12) ════════ */
let voidDoor=null;
inZone("dream2",()=>{
  const ox=502;
  floorPlane(ox,23,3.2,46,TEX.planksOld,1.0,0x6a6058);
  ceilPlane(ox,23,3.2,46,2.6);
  wall("z",0,46,ox-1.6,2.6,0,TEX.wallpaperOld,.75,.14); wall("z",0,46,ox+1.6,2.6,0,TEX.wallpaperOld,.75,.14);
  wall("x",ox-1.6,ox+1.6,46,2.6,0,TEX.wallpaperOld,.75,.14);
  wall("x",ox-1.6,ox+1.6,.4,2.6,0,TEX.wallpaperOld,.75,.14);
  for(let z=4;z<44;z+=6){ const sc=mkSconce(Math.random()<.4); sc.position.set(ox-1.52,1.7,z); scene.add(sc); }
  voidDoor=new THREE.Mesh(new THREE.PlaneGeometry(1.1,2.2),new THREE.MeshBasicMaterial({color:0x000000}));
  voidDoor.position.set(ox,1.1,.62); scene.add(voidDoor);
  const rim=new THREE.Mesh(new THREE.PlaneGeometry(1.2,2.3),new THREE.MeshBasicMaterial({color:0x28303c})); rim.position.set(ox,1.1,.6); scene.add(rim);
  chaseDark=new THREE.Mesh(new THREE.PlaneGeometry(3.2,2.6),new THREE.MeshBasicMaterial({color:0x000000,fog:false,side:THREE.DoubleSide}));
  chaseDark.position.set(ox,1.3,CHASE_DARK_START); scene.add(chaseDark);
});
function endChase(){
  GS.chase=false; figure.visible=false; AU.sting();
  fadeTo(()=>{
    GS.boxPhase=true;
    setZone("restock"); player.x=405; player.z=7; player.yaw=0; player.pitch=-.16;
    genSet.visible=false; mossSet.visible=true; mossSet.userData.light.intensity=.55; genLight.intensity=0;
    syncRestock(); dread=.5;
    say(null,"He wakes on the restock-room floor. The walls have changed their minds: old brick, moss in the mortar, and boxes. Twenty-four boxes that were not here before.",6600);
    setObjective("Search the boxes. The <b>marks scratched on the walls</b> know which ones — they only show under the torch <b>[F]</b>. <em>(He'll only stomach opening 6.)</em>");
  },1200);
}

/* ════════ ZONE: 21st FLOOR (beats 14–15) ════════ */
let terrPhotoMesh=null;
inZone("floor21",()=>{
  const ox=600;
  { const bike=mkBicycle(); at(bike,ox+7.5,0,.55,-.12); bike.rotation.z=.16; bike.position.y=.09; addCollider(ox+7.5,.55,1.4,.6);
    interact(bike,"A bicycle in the corridor",()=>say(null,"Chained to nothing. Wet tyre tracks long dried. Somebody rode home tonight and is already asleep.")); }
  floorPlane(ox+9,1.1,18,2.2,TEX.hallFloor,1.2);
  ceilPlane(ox+9,1.1,18,2.2,3.0);
  { const run=new THREE.Mesh(new THREE.PlaneGeometry(14,1.0),surf(TEX.runner,14,1,1.4)); run.rotation.x=-Math.PI/2; run.position.set(ox+8.6,.02,1.1); scene.add(run); }
  wall("x",ox,ox+18,0,3,0,TEX.concrete,.7,.16);
  wall("x",ox,ox+18,2.2,3,0,TEX.concrete,.7,.16,[[ox+14.9,ox+16.1]]); // stair-landing gap
  wall("z",0,2.2,ox,3,0,TEX.concrete,.7,.16); wall("z",0,2.2,ox+18,3,0,TEX.concrete,.7,.16);
  // doors 2102-2106 (fake) on south wall
  const nums=[2102,2103,2104,2105,2106];
  nums.forEach((n,i)=>{ const d=mkDoor(plateTex(""+n)); d.position.set(ox+3+i*2.6,0,.08); scene.add(d);
    doorTrim(ox+3.45+i*2.6,0,.1);
    if(i===1||i===3){ const dm=new THREE.Mesh(new THREE.PlaneGeometry(.75,.42),new THREE.MeshLambertMaterial({color:i===1?0x2a2620:0x30281e}));
      dm.rotation.x=-Math.PI/2; dm.position.set(ox+3.45+i*2.6,.012,.55); scene.add(dm); }
    if(i===2){ for(let b2=0;b2<2;b2++){ const mb2=new THREE.Mesh(new THREE.CylinderGeometry(.045,.045,.2,8),
      new THREE.MeshLambertMaterial({color:0xc8c4b8})); mb2.position.set(ox+3.75+i*2.6+b2*.12,.1,.42); scene.add(mb2); } }
    addCollider(ox+3.45+i*2.6,.12,1.0,.3);
    interact(d,"Door "+n,()=>{ AU.rattle(); if(n===2104)AU.pianoFar();
      const l=["Behind it: a television arguing with itself.","Behind it: two voices, taking turns being the loud one.","Behind it: a baby, refusing the whole idea of night.","Locked. A chain slides on the other side.","Locked. Someone turns their TV up."];
      say(null,l[i]); }); });
  // elevator west
  const ev=mkElevator(); at(ev,ox+.1,0,1.1,Math.PI/2); addCollider(ox+.2,1.1,.3,1.8);
  interact(ev,"Elevator",()=>openElev("floor21"));
  // fluorescents
  for(const x of[ox+4,ox+9,ox+14]){ const f=mkFluorescent(); f.position.set(x,2.94,1.1); scene.add(f); if(x===ox+14)flickers.push(f); }
  /* stair landing (NE room): a REAL half-flight up to a raised landing with the terrace door */
  floorPlane(ox+16,4.1,4,3.8,TEX.concrete,1.1);
  ceilPlane(ox+16,4.1,4,3.8,3.5);
  wall("z",2.2,6,ox+14,3.5,0,TEX.concrete,.7,.16); wall("z",2.2,6,ox+18,3.5,0,TEX.concrete,.7,.16);
  wall("x",ox+14,ox+18,6,3.5,0,TEX.concrete,.7,.16,[[ox+15.4,ox+16.6]]); // terrace door gap
  { const conc=new THREE.MeshLambertMaterial({map:TEX.concrete});
    // landing slab (top y=.6) carrying the door
    const land=box(3.6,.6,1.5,conc); land.position.set(ox+16,.3,5.25); scene.add(land);
    // four full-width steps rising to it
    for(let i=0;i<4;i++){ const top=.15*(i+1);
      const st=box(3.6,top,.3,conc); st.position.set(ox+16,top/2,3.45+i*.3); scene.add(st); }
    // painted step nosings so each tread reads in the dark
    for(let i=0;i<4;i++){ const nose=box(3.6,.015,.05,new THREE.MeshLambertMaterial({color:0x8a8f7a}));
      nose.position.set(ox+16,.15*(i+1)+.01,3.315+i*.3); scene.add(nose); }
    // handrails on both side walls, sloped with the flight
    for(const rx of[ox+14.12,ox+17.88]){ const hr=box(.05,.05,1.6,M.metalDark);
      hr.position.set(rx,1.25,4.1); hr.rotation.x=-.464; scene.add(hr);
      for(const hz of[3.5,4.7]){ const br=box(.04,.12,.04,M.metalDark); br.position.set(rx,1.05+(hz-3.5)*.42,hz); scene.add(br); } }
    // caged bulb over the landing so the flight and door read
    const bfix=box(.16,.12,.16,M.metalDark); bfix.position.set(ox+16,2.6,5.3); scene.add(bfix);
    const bl=new THREE.PointLight(0xc89050,1.15,7.5,1.5); bl.position.set(ox+16,2.4,4.9); scene.add(bl); }
  // climbable: ground rises through the flight, landing sits at .6
  ZONES.floor21.ground=(x,z)=>{ if(x<ox+14.2||x>ox+17.8||z<2.3)return 0;
    if(z>=4.5)return .6; if(z<3.3)return 0; return Math.min(4,Math.floor((z-3.3)/.3)+1)*.15; };
  // terrace door + the photograph — seated ON the landing
  const td=mkDoor(plateTex("ROOF")); td.position.set(ox+15.55,.6,5.9); scene.add(td);
  { const conc2=new THREE.MeshLambertMaterial({map:TEX.concrete});
    const j1=box(.16,2.4,.22,conc2); j1.position.set(ox+15.48,1.8,5.95); scene.add(j1);
    const j2=box(.16,2.4,.22,conc2); j2.position.set(ox+16.52,1.8,5.95); scene.add(j2);
    const hdr=box(1.2,.36,.22,conc2); hdr.position.set(ox+16,2.83,5.95); scene.add(hdr); }
  const lintel=box(4,.5,.16,new THREE.MeshLambertMaterial({map:TEX.concrete}));lintel.position.set(ox+16,3.25,5.95);scene.add(lintel);
  const tdCol=addCollider(ox+16,5.9,1.4,.4,"terrDoor");
  terrPhotoMesh=mkFrame(TEX.photo,.38,.48); terrPhotoMesh.position.set(ox+16,2.0,5.83); terrPhotoMesh.rotation.y=Math.PI; terrPhotoMesh.rotation.z=-.05; scene.add(terrPhotoMesh);
  const photo=terrPhotoMesh;
  const ixPhoto=interact(photo,"A photograph, fixed to the door",()=>{
    if(GS.photoTaken){ photo.visible=false; ixPhoto.enabled=false; return; }
    GS.photoTaken=true; photo.visible=false; ixPhoto.enabled=false; AU.paper();
    give("photo","🖼","THE PHOTO");
    say(null,"The two of them, on this roof. The two of them laughing. Her cardigan, his old coat. A whole evening he had forgotten how to remember.",6200);
  });
  interact(td,"The terrace door",()=>{
    if(!GS.photoTaken){ say("THOMAS","There's something on the door. Take it first. It's them."); return; }
    if(GS.terraceUnlocked||inv.has("key_terrace")){
      if(!GS.terraceUnlocked){ GS.terraceUnlocked=true; AU.key(); }
      AU.doorHeavy();
      travel("terrace",701.6,7,-Math.PI/2,()=>{
        if(GS.piece3){ setObjective(GS.ending==="B"?"Return to <b>8001</b> and restore the photograph.":"The <b>ledge</b> — their place. Or return to <b>8001</b>."); return; }
        say(null,"The roof. Rain in his collar within three steps. The city below is a rumor of light through cloud.",5400);
        setObjective("The <b>music box</b>. Play her song — four chimes, in her order. <em>(The notes know it.)</em>"); });
    } else { AU.rattle(); say(null,"Locked. TERRACE — the key from the boxes."); }
  });
});
/* ════════ ZONE: TERRACE (beats 16–17) ════════ */
let nodes=[], tankWater=null, valves=[], ledgeSpot=null, piece3Mesh=null, note3Mesh=null, musicBox=null;
inZone("terrace",()=>{
  const ox=700;
  floorPlane(ox+10,7,20,14,TEX.concrete,1.3,0x6a6a70);
  const parMat=(len)=>{ const t2=TEX.brickExt.clone(); t2.needsUpdate=true; t2.wrapS=t2.wrapT=THREE.RepeatWrapping;
    t2.repeat.set(len*.55,.75); return new THREE.MeshLambertMaterial({map:t2}); };
  const par=(x1,x2,z)=>{ const p=box(x2-x1,1.1,.3,parMat(x2-x1)); p.position.set((x1+x2)/2,.55,z); scene.add(p); };
  const parz=(z1,z2,x)=>{ const p=box(.3,1.1,z2-z1,parMat(z2-z1)); p.position.set(x,.55,(z1+z2)/2); scene.add(p); };
  par(ox,ox+20,.15); par(ox,ox+20,13.85); parz(0,14,ox+.15); parz(0,14,ox+19.85);
  addCollider(ox+10,.15,20,.4); addCollider(ox+10,13.85,20,.4); addCollider(ox+.15,7,.4,14); addCollider(ox+19.85,7,.4,14);
  // ══ THE CITY — real 3D skyline past the parapet (window textures ignore fog so the city reads through the rain) ══
  { // three facade textures: dark buildings, ~15% windows lit amber/cool
    const facade=(seed)=>{ const t2=tex((g,s)=>{ g.fillStyle="#07080c"; g.fillRect(0,0,s,s);
        let rnd=seed; const R=()=>{ rnd=(rnd*16807)%2147483647; return rnd/2147483647; };
        for(let r2=0;r2<10;r2++)for(let c2=0;c2<8;c2++){ const v=R();
          if(v<.11){ g.fillStyle=v<.03?"#98a4b4":"#c8a25a"; g.globalAlpha=.55+R()*.45; }
          else { g.fillStyle="#101318"; g.globalAlpha=1; }
          g.fillRect(6+c2*15,6+r2*12,9,7); }
        g.globalAlpha=1; },128);
      t2.wrapS=t2.wrapT=THREE.RepeatWrapping; return t2; };
    const fTex=[facade(12345),facade(67890),facade(24680)];
    const darkTop=new THREE.MeshBasicMaterial({color:0x05060a,fog:false});
    let rnd=13579; const R=()=>{ rnd=(rnd*16807)%2147483647; return rnd/2147483647; };
    const cx=ox+10, cz2=7;
    const rings=[[14,20,.5,3.5,9],[23,33,2,7.5,10],[38,58,5,12,9]];
    rings.forEach(([r1,r2,hMin,hMax,count],ring)=>{
      for(let i2=0;i2<count;i2++){ const a=(i2/count)*Math.PI*2 + R()*.5 + ring*.35;
        const rad=r1+R()*(r2-r1);
        const bw=3.5+R()*5.5, bd=3.5+R()*4.5, top=hMin+R()*(hMax-hMin), bh=top+26;
        const t3=fTex[(R()*3)|0].clone(); t3.needsUpdate=true; t3.repeat.set(Math.max(1,bw/3),Math.max(1,bh/4.5));
        const fm=new THREE.MeshBasicMaterial({map:t3,color: new THREE.Color().setRGB(.65-ring*.13,.7-ring*.12,.77-ring*.1),fog:false});
        const bld=new THREE.Mesh(new THREE.BoxGeometry(bw,bh,bd),[fm,fm,darkTop,darkTop,fm,fm]);
        bld.position.set(cx+Math.cos(a)*rad, top-bh/2, cz2+Math.sin(a)*rad);
        bld.rotation.y=R()*.4-.2; scene.add(bld);
        const crown=box(bw*.76,.4,bd*.8,new THREE.MeshBasicMaterial({color:0x151c24,fog:false}));crown.position.set(0,bh/2+.2,0);bld.add(crown);
        if(i2%3===0){const plant=box(bw*.3,1+ring*.6,bd*.35,new THREE.MeshBasicMaterial({color:0x1a222b,fog:false}));plant.position.set(bw*.1,bh/2+.75,0);bld.add(plant);}
 } });
    // one landmark tower with a blinking red aviation beacon
    { const t3=fTex[0].clone(); t3.needsUpdate=true; t3.repeat.set(2,8);
      const fm=new THREE.MeshBasicMaterial({map:t3,fog:false});
      const tower=new THREE.Mesh(new THREE.BoxGeometry(6,44,6),[fm,fm,darkTop,darkTop,fm,fm]);
      tower.position.set(cx+34,14-22,cz2-30); scene.add(tower);
      const bcn=new THREE.Mesh(new THREE.SphereGeometry(.5,8,8),new THREE.MeshBasicMaterial({color:0xd83030,fog:false}));
      bcn.position.set(cx+34,14.6,cz2-30); fxBeacons.push(bcn); scene.add(bcn); }
    // horizon: the city's glow, an even amber-grey band all around (fog-immune, behind the buildings)
    { const glowTex=tex((g,s)=>{ const grd=g.createLinearGradient(0,s,0,0);
        grd.addColorStop(0,"rgba(56,38,24,.9)"); grd.addColorStop(.45,"rgba(30,24,22,.45)"); grd.addColorStop(1,"rgba(0,0,0,0)");
        g.fillStyle=grd; g.fillRect(0,0,s,s); },128);
      const glow=new THREE.Mesh(new THREE.CylinderGeometry(78,78,16,24,1,true),
        new THREE.MeshBasicMaterial({map:glowTex,transparent:true,side:THREE.BackSide,fog:false,depthWrite:false}));
      glow.position.set(cx,3,cz2); scene.add(glow); } }
  const td=mkDoor(plateTex("ROOF")); td.position.set(ox+.2,0,7.55); td.rotation.y=Math.PI/2; scene.add(td);
  doorTrim(ox+.2,0,7.1,Math.PI/2,new THREE.MeshLambertMaterial({map:TEX.concrete}));
  addCollider(ox+.3,7,.4,1.4);
  interact(td,"Back inside",()=>{ AU.doorHeavy(); travel("floor21",616,4.6,Math.PI); });
  const no2=new THREE.Mesh(new THREE.PlaneGeometry(.2,.26),new THREE.MeshLambertMaterial({map:TEX.noteSmall}));
  no2.position.set(ox+1.185,1.45,7.95); no2.rotation.y=Math.PI/2; scene.add(no2); // on the shed's front face, beside the doorway he walks out of
  interact(no2,"A note, taped beside the roof door",()=>{ AU.paper(); collectNote("n_order2"); openNote("n_order2"); });
  wall("z",6,8.2,ox+1.1,2.4,0,TEX.brickExt,.6,.14,[[6.5,7.7]]); /* doorway: the roof door inside must be visible and reachable */ wall("x",ox+.15,ox+1.1,6,2.4,0,TEX.brickExt,.6,.14); wall("x",ox+.15,ox+1.1,8.2,2.4,0,TEX.brickExt,.6,.14);
  { const roof=box(1.2,.12,2.4,M.metalDark); roof.position.set(ox+.6,2.42,7.1); scene.add(roof); }
  const meter=group(); { const b=box(.4,.5,.16,M.metalDark); b.position.y=1.4; meter.add(b);
    const glass=new THREE.Mesh(new THREE.PlaneGeometry(.2,.2),new THREE.MeshBasicMaterial({color:0x1a2a1a})); glass.position.set(0,1.45,.09); meter.add(glass); }
  at(meter,ox+.7,0,5.6,0); addCollider(ox+.7,5.6,.5,.3);
  { const conduit=box(.06,1.15,.06,M.metalDark); conduit.position.set(ox+.7,.575,5.7); scene.add(conduit);
    const jb=box(.14,.12,.08,M.metalDark); jb.position.set(ox+.7,.35,5.72); scene.add(jb); }
  interact(meter,"The electric meter",()=>say(null,"The dial creeps. Something in this building is still hungry. Below the meter — a glint."));
  const tank=group(); { const body=new THREE.Mesh(new THREE.CylinderGeometry(1.1,1.1,1.8,12,1,true),new THREE.MeshLambertMaterial({map:TEX.metal,side:THREE.DoubleSide})); body.position.y=2.1; tank.add(body);
    for(const [lx,lz] of[[-.8,-.8],[.8,-.8],[-.8,.8],[.8,.8]]){ const leg=box(.1,1.2,.1,M.metalDark); leg.position.set(lx,.6,lz); tank.add(leg);} }
  at(tank,ox+16.5,0,2.5,0); addCollider(ox+16.5,2.5,2.4,2.4);
  { // maintenance steps + platform (west side): climb up to see over the rim
    const galv=new THREE.MeshLambertMaterial({map:TEX.metal});
    const plat=box(1.0,.08,1.2,galv); plat.position.set(ox+14.78,1.5,2.5); scene.add(plat);
    for(const [sx,st] of[[ox+13.52,.5],[ox+13.97,1.0]]){ const s2=box(.45,st,1.2,galv); s2.position.set(sx,st/2,2.5); scene.add(s2); }
    for(const lx of[ox+14.35,ox+15.22])for(const lz of[1.95,3.05]){ const leg=box(.07,1.5,.07,M.metalDark); leg.position.set(lx,.75,lz); scene.add(leg); }
    for(const rz of[1.94,3.06]){ const rail=box(1.05,.05,.05,M.metalDark); rail.position.set(ox+14.78,2.35,rz); scene.add(rail);
      for(const px2 of[ox+14.4,ox+15.18]){ const p2=box(.05,.85,.05,M.metalDark); p2.position.set(px2,1.95,rz); scene.add(p2); } }
    addCollider(ox+14.78,1.32,1.3,.18); addCollider(ox+14.78,3.68,1.3,.18); // keep player on the treads
    ZONES.terrace.ground=(x,z)=>{ if(z<1.95||z>3.05||x<ox+12.9||x>ox+15.3)return 0;
      if(x>=ox+14.2)return 1.5; return Math.max(0,(x-(ox+12.9))/1.3)*1.5; }; }
  tankWater=new THREE.Mesh(new THREE.CylinderGeometry(1.02,1.02,.06,12),new THREE.MeshLambertMaterial({color:0x1a2c34}));
  tankWater.position.set(ox+16.5,1.35,2.5); scene.add(tankWater);
  const dotTex=n=>tex((g,s)=>{ g.clearRect(0,0,s,s); g.fillStyle="#d8c890"; for(let i=0;i<n;i++){ g.beginPath(); g.arc(s/2+(i-(n-1)/2)*34,s/2,13,0,7); g.fill(); } },128);
  [[ox+8,1],[ox+10.5,2],[ox+13,3]].forEach(([x,n])=>{
    const v=mkValve(); at(v,x,0,1.0,0); addCollider(x,1.0,.4,.4);
    const d=decal(dotTex(n),.3,.3); d.position.set(x,1.15,1.15); scene.add(d); // dots face the roof, where the player stands
    v.userData.idx=n; valves.push(v);
    interact(v,`Valve — ${"•".repeat(n)}`,()=>turnValve(v));
    const pipe=box(2.5,.06,.06,M.metal); pipe.position.set(x+1.25,.72,.9); scene.add(pipe);
  });
  /* ── roof plant: the working clutter of a real flat roof ── */
  { const galv2=new THREE.MeshLambertMaterial({map:TEX.metal,color:0x9aa0a4});
    // pipe-run supports so the valve manifold line doesn't hover
    for(const px2 of[ox+9,ox+11,ox+13,ox+14.9]){ const sup=box(.08,.7,.08,M.metalDark); sup.position.set(px2,.35,.9); scene.add(sup); }
    // two AC condensers on a steel frame, SE quarter
    const acFrame=box(2.3,.22,.9,M.metalDark); acFrame.position.set(ox+15.9,.2,10.5); scene.add(acFrame);
    for(const [ax,ph] of[[ox+15.3,0],[ox+16.5,.4]]){
      const unit=box(.95,.72,.72,galv2); unit.position.set(ax,.68,10.5); scene.add(unit);
      const fins=decal(tex((g,s)=>{ g.fillStyle="#3a4044"; g.fillRect(0,0,s,s);
        g.fillStyle="#262c30"; for(let i=0;i<12;i++)g.fillRect(8,8+i*20,s-16,8);
        g.beginPath(); g.arc(s/2,s/2,s*.3,0,7); g.strokeStyle="#565e64"; g.lineWidth=5; g.stroke(); },128),.8,.6);
      fins.position.set(ax,.7,10.13+ph*0); fins.rotation.y=Math.PI; scene.add(fins); }
    addCollider(ox+15.9,10.5,2.5,1.1);
    interact(acFrame,"The condenser units",()=>say(null,"One fan turns, slow as a second hand. Twenty-one floors of other people's warm rooms, exhaled here."));
    // refrigeration line from condensers dropping over the parapet edge, per the drawings
    const rl=box(.05,.05,3.1,M.metalDark); rl.position.set(ox+16.9,.42,12.1); scene.add(rl);
    for(const sz3 of[11.1,12.9]){ const sup2=box(.07,.42,.07,M.metalDark); sup2.position.set(ox+16.9,.21,sz3); scene.add(sup2); }
    const rld=box(.05,1.0,.05,M.metalDark); rld.position.set(ox+16.9,.9,13.62); scene.add(rld);
    // mushroom vents
    for(const [vx,vz] of[[ox+4.5,9.5],[ox+12,11.5],[ox+7,3.8]]){
      const stem=new THREE.Mesh(new THREE.CylinderGeometry(.12,.12,.5,8),galv2); stem.position.set(vx,.25,vz); scene.add(stem);
      const cap=new THREE.Mesh(new THREE.ConeGeometry(.26,.18,8),M.metalDark); cap.position.set(vx,.56,vz); scene.add(cap);
      addCollider(vx,vz,.35,.35); }
    // bent TV aerial on the stair-shed roof
    { const mast=box(.04,1.6,.04,M.metalDark); mast.position.set(ox+.6,3.1,7.1); mast.rotation.z=.06; scene.add(mast);
      interact(mast,"A bent television aerial",()=>say(null,"Every aerial on this roof leans toward a broadcast that ended years ago. Nobody has climbed up to correct them."),{range:4.5});
      for(let i=0;i<3;i++){ const bar=box(.7-i*.18,.03,.03,M.metalDark); bar.position.set(ox+.6+.05*i,3.5+i*.22,7.1); bar.rotation.y=.3; bar.rotation.z=.05*i; scene.add(bar); } }
    // felt seams + standing water + a gravel patch
    for(const sx2 of[ox+3,ox+6,ox+9,ox+12,ox+15]){ const seam=new THREE.Mesh(new THREE.PlaneGeometry(.09,13.4),
      new THREE.MeshLambertMaterial({color:0x191b1d})); seam.rotation.x=-Math.PI/2; seam.position.set(sx2,.012,7); scene.add(seam); }
    for(const [px3,pz3,pr] of[[ox+5,10.8,.8],[ox+13.5,6.2,.55]]){
      const pd=new THREE.Mesh(new THREE.CircleGeometry(pr,12),new THREE.MeshBasicMaterial({color:0x121a20}));
      pd.rotation.x=-Math.PI/2; pd.position.set(px3,.015,pz3); scene.add(pd); }
    { const gravel=new THREE.Mesh(new THREE.PlaneGeometry(2.6,2.0),new THREE.MeshLambertMaterial({map:tex((g,s)=>{
        g.fillStyle="#2e2c28"; g.fillRect(0,0,s,s);
        for(let i=0;i<500;i++){ g.fillStyle=["#3a3832","#26241f","#44423a"][i%3]; g.fillRect(Math.random()*s,Math.random()*s,3,2); } },128)}));
      gravel.rotation.x=-Math.PI/2; gravel.position.set(ox+3.2,.014,11.9); scene.add(gravel); } }
  const crate=mkCrate24(); crate.position.set(ox+10,0,7); crate.userData.lid.visible=false;
  crate.traverse(o=>{ if(o.isMesh)o.material=new THREE.MeshLambertMaterial({map:o.material.map,color:0x9a8d7a}); });
  scene.add(crate); addCollider(ox+10,7,.7,.7);
  musicBox=mkMusicBox(); musicBox.position.set(ox+10,.6,7); scene.add(musicBox);
  interact(musicBox,"The music box",()=>{
    if(GS.piece3){ say(null,"It has played what it kept. The cylinder rests."); return; }
    say(null,"Four brass chimes, scattered over the roof, wired back to this box. It wants them struck in her order.");
  });
  piece3Mesh=mkPiece(); piece3Mesh.position.set(ox+10.35,.66,7); piece3Mesh.visible=false; scene.add(piece3Mesh);
  const ix3=interact(piece3Mesh,"Take Puzzle Piece #3",()=>{ GS.piece3=true; piece3Mesh.visible=false; ix3.enabled=false; give("piece3","🧩","PIECE #3"); afterPiece3(); }); ix3.enabled=false; piece3Mesh.userData.ix3=ix3;
  note3Mesh=new THREE.Mesh(new THREE.PlaneGeometry(.2,.26),new THREE.MeshLambertMaterial({map:TEX.noteSmall}));
  note3Mesh.rotation.x=-Math.PI/2; note3Mesh.rotation.z=.5; note3Mesh.position.set(ox+9.5,.02,7.55); note3Mesh.visible=false; scene.add(note3Mesh);
  const ixn3=interact(note3Mesh,"A note, hidden under the box",()=>{ AU.paper(); collectNote("n_terrace"); openNote("n_terrace"); }); ixn3.enabled=false; note3Mesh.userData.ixn3=ixn3;
  /* four chimes — order: meter(2) → wall(1) → tank(3) → parapet(4) */
  const mkN=(x,y,z,ry,idx,label)=>{ const n=mkNode(); n.position.set(x,y,z); n.rotation.y=ry; scene.add(n);
    n.userData.idx=idx; nodes.push(n); interact(n,label,()=>strikeNode(n)); return n; };
  mkN(ox+6,1.05,.32,0,1,"A brass chime, set into the wall");
  mkN(ox+.7,.35,5.78,0,2,"A brass chime, under the meter");
  const n3=mkN(ox+16.5,1.42,2.5,0,3,"A chime, deep in the tank"); n3.userData.float=true;
  mkN(ox+17.5,1.02,13.62,Math.PI,4,"A chime, where the parapet turns");
  ledgeSpot=group();
  { const cush=box(1.3,.14,.5,new THREE.MeshLambertMaterial({color:0x4a3a30})); cush.position.y=1.27; ledgeSpot.add(cush);
    const glow=new THREE.PointLight(0xc8a070,.6,3,1.8); glow.position.set(0,1.5,0); ledgeSpot.add(glow); }
  ledgeSpot.position.set(ox+16,0,13.7); ledgeSpot.visible=false; scene.add(ledgeSpot);
  const ixL=interact(ledgeSpot,"The ledge — their spot",()=>ledgeChoice()); ixL.enabled=false; ledgeSpot.userData.ix=ixL;
  // ══ roof furniture — a working roof, and their corner of it ══
  // parapet coping stones
  { const copM=new THREE.MeshLambertMaterial({map:TEX.concrete});
    const c1=box(20.1,.09,.4,copM); c1.position.set(ox+10,1.14,.15); scene.add(c1);
    const c2=box(20.1,.09,.4,copM); c2.position.set(ox+10,1.14,13.85); scene.add(c2);
    const c3=box(.4,.09,14.1,copM); c3.position.set(ox+.15,1.14,7); scene.add(c3);
    const c4=box(.4,.09,14.1,copM); c4.position.set(ox+19.85,1.14,7); scene.add(c4); }
  // tar seams across the roof membrane
  for(const [sx2,sz2,sw2,sr2] of[[ox+6,7,13.6,Math.PI/2],[ox+14,7,13.6,Math.PI/2],[ox+10,4.5,19.4,0],[ox+10,10,19.4,0]]){
    const seam=new THREE.Mesh(new THREE.PlaneGeometry(sw2,.16),new THREE.MeshBasicMaterial({color:0x0a0b0d,transparent:true,opacity:.55,depthWrite:false}));
    seam.rotation.x=-Math.PI/2; seam.rotation.z=sr2; seam.position.set(sx2,.018,sz2); scene.add(seam); }
  // rain puddles
  { const pt2=tex((g,s)=>{ g.clearRect(0,0,s,s); const r=g.createRadialGradient(s/2,s/2,4,s/2,s/2,s/2);
      r.addColorStop(0,"rgba(40,50,68,.8)"); r.addColorStop(.7,"rgba(22,28,40,.45)"); r.addColorStop(1,"rgba(0,0,0,0)");
      g.fillStyle=r; g.beginPath(); g.ellipse(s/2,s/2,s*.48,s*.32,0,0,7); g.fill(); },128);
    for(const [px2,pz2,pw2,pr2] of[[ox+7.5,3.5,2.6,.4],[ox+13,9.5,2.0,1.7],[ox+4,8.8,1.7,2.6]]){
      const pd=new THREE.Mesh(new THREE.PlaneGeometry(pw2,pw2*.55),new THREE.MeshBasicMaterial({map:pt2,transparent:true,depthWrite:false}));
      pd.rotation.x=-Math.PI/2; pd.rotation.z=pr2; pd.position.set(px2,.015,pz2); scene.add(pd); } }
  // HVAC unit + ducting toward the bulkhead
  { const hv=box(2.2,1.25,1.5,M.metal); hv.position.set(ox+5,.62,11.2); scene.add(hv); addCollider(ox+5,11.2,2.3,1.6);
    const fanT=tex((g,s)=>{ g.fillStyle="#14161a"; g.fillRect(0,0,s,s); g.strokeStyle="#3a4048"; g.lineWidth=4;
      g.beginPath(); g.arc(s/2,s/2,44,0,7); g.stroke(); for(let i2=0;i2<5;i2++){ g.save(); g.translate(s/2,s/2); g.rotate(i2*1.256);
        g.fillStyle="#22262c"; g.fillRect(-5,-40,10,34); g.restore(); } },128);
    for(const fx2 of[-.55,.55]){ const fan=new THREE.Mesh(new THREE.PlaneGeometry(.85,.85),new THREE.MeshBasicMaterial({map:fanT}));
      fan.rotation.x=-Math.PI/2; fan.position.set(ox+5+fx2,1.26,11.2); scene.add(fan); }
    const duct=box(2.6,.4,.4,M.metalDark); duct.position.set(ox+3.2,1.0,9.8); duct.rotation.y=.7; scene.add(duct); }
  // capped vent pipes
  for(const [vx2,vz2,vh2] of[[ox+8.5,9.8,.9],[ox+13,4.5,.6],[ox+3,3.5,1.2]]){
    const vp=new THREE.Mesh(new THREE.CylinderGeometry(.12,.12,vh2,8),M.metalDark); vp.position.set(vx2,vh2/2,vz2); scene.add(vp);
    const cap=new THREE.Mesh(new THREE.CylinderGeometry(.2,.2,.08,8),M.metal); cap.position.set(vx2,vh2+.05,vz2); scene.add(cap);
    addCollider(vx2,vz2,.35,.35); }
  // antenna mast, guy wires, our own small red bulb
  { const mast=new THREE.Mesh(new THREE.CylinderGeometry(.05,.07,4.2,7),M.metalDark); mast.position.set(ox+2.2,2.1,12.3); scene.add(mast);
    addCollider(ox+2.2,12.3,.3,.3);
    for(const [gx2,gz2] of[[1.2,.7],[-1.0,.9],[.2,-1.3]]){ const wire=box(.015,.015,4.4,new THREE.MeshLambertMaterial({color:0x111114}));
      wire.position.set(ox+2.2+gx2/2,2.0,12.3+gz2/2); wire.lookAt(ox+2.2+gx2,0,12.3+gz2); wire.rotateX(Math.PI/2); scene.add(wire); }
    const cross=box(.7,.03,.03,M.metal); cross.position.set(ox+2.2,3.9,12.3); scene.add(cross);
    const bulb=new THREE.Mesh(new THREE.SphereGeometry(.05,7,7),new THREE.MeshBasicMaterial({color:0xd83030}));
    bulb.position.set(ox+2.2,4.25,12.3); fxBeacons.push(bulb); scene.add(bulb); }
  // clothesline — hers, never taken in
  { for(const px2 of[ox+11.4,ox+14.6]){ const pole=new THREE.Mesh(new THREE.CylinderGeometry(.05,.05,1.9,7),M.metalDark);
      pole.position.set(px2,.95,11.4); scene.add(pole); addCollider(px2,11.4,.25,.25);
      const tbar=box(.7,.04,.04,M.metalDark); tbar.position.set(px2,1.85,11.4); scene.add(tbar); }
    const line=box(3.2,.015,.015,new THREE.MeshLambertMaterial({color:0x2a2a2c})); line.position.set(ox+13,1.83,11.4); scene.add(line);
    const clothM=[0x39404a,0x4a4038,0x333a36];
    [[ox+12.1,.5,.62],[ox+13.2,.42,.5],[ox+14.1,.55,.7]].forEach(([cx2,cw2,ch2],i2)=>{
      const cl2=new THREE.Mesh(new THREE.PlaneGeometry(cw2,ch2),new THREE.MeshLambertMaterial({color:clothM[i2],side:THREE.DoubleSide}));
      cl2.position.set(cx2,1.82-ch2/2,11.4); cl2.rotation.y=.06*(i2-1); scene.add(cl2); }); }
  // a dead string of fairy lights along the south parapet by their spot — one bulb still tries
  { const cord=box(2.4,.02,.02,new THREE.MeshLambertMaterial({color:0x16130f})); cord.position.set(ox+13.9,1.19,13.6); scene.add(cord);
    for(let i2=0;i2<6;i2++){ const dead=new THREE.Mesh(new THREE.SphereGeometry(.035,6,6),
        new THREE.MeshBasicMaterial({color:0x241c14})); dead.position.set(ox+12.9+i2*.44,1.13,13.6); scene.add(dead);
      if(i2===4)fxFairyBulb=dead; } }
  // warm caged bulb over the roof door bulkhead
  { const fix2=box(.16,.12,.16,M.metalDark); fix2.position.set(ox+1.2,2.3,7.1); scene.add(fix2);
    const bl2=new THREE.PointLight(0xc89050,.55,4.5,1.8); bl2.position.set(ox+1.25,2.1,7.1); scene.add(bl2); }
  const wl=new THREE.PointLight(0x6a7488,.45,22,1.2); wl.position.set(ox+10,4,7); scene.add(wl);
});
/* ambient FX ticker: steam drift · neon buzz · beacon blink · fairy flicker (cheap, 9 fps) */
setInterval(()=>{ try{
  const t2=performance.now()/1000;
  if(curZone==="alley"){
    fxSteams.forEach((s,i)=>{ s.material.opacity=.14+.15*Math.abs(Math.sin(t2*.8+i*2.1));
      s.rotation.y+=.012; s.position.y+=.006; if(s.position.y>2.7)s.position.y=.8; });
    if(neonLight){ const on=Math.random()>.13;
      neonLight.intensity=on?.42+Math.random()*.16:.07;
      neonSignMesh.material.opacity=on?1:.4; } }
  else if(curZone==="terrace"){
    const blink=Math.floor(t2/1.1)%2===0;
    fxBeacons.forEach(b=>{ b.visible=blink; });
    if(fxFairyBulb)fxFairyBulb.material.color.setHex(Math.random()>.25?0xd8a05a:0x241c14); }
}catch(e){} },110);

/* ── per-zone ambient scheduler: rare diegetic one-shots so the world keeps breathing ── */
const AMBIENT={
  street:[[()=>AU.thunder(),.045],[()=>AU.clank(),.03],[()=>AU.citySiren(),.012]],
  alley:[[()=>AU.thunder(),.04],[()=>AU.drip(),.16],[()=>AU.clank(),.05],[()=>AU.flies(),.06]],
  terrace:[[()=>AU.thunder(),.05],[()=>AU.gust(),.09],[()=>AU.citySiren(),.014],[()=>AU.clank(),.03]],
  arrival:[[()=>AU.drip(),.10],[()=>AU.clank(),.04],[()=>AU.paGarble(),.02]],
  metro:[[()=>AU.drip(),.12],[()=>AU.clank(),.035],[()=>AU.paGarble(),.025]],
  restock:[[()=>AU.drip(),.14],[()=>AU.pipeKnock(),.05]],
  floor8:[[()=>AU.pipeKnock(),.045],[()=>AU.drip(),.05]],
  floor21:[[()=>AU.pipeKnock(),.05]],
  lobbyG:[[()=>AU.tick(),.9],[()=>AU.pipeKnock(),.03]],
  dream1:[[()=>AU.heartbeat(),.28],[()=>AU.gust(),.05]],
  dream2:[[()=>AU.heartbeat(),.34],[()=>AU.clank(),.03]],
};
setInterval(()=>{ try{ if(!running||!AU.ctx||uiOpen)return;
  const L=AMBIENT[curZone]; if(!L)return;
  for(const [fn,p] of L)if(Math.random()<p)fn(); }catch(e){} },1400);

function turnValve(v){
  if(GS.tankFilled){ say(null,"The tank is full. The pipes have said their piece."); return; }
  AU.valve(); v.userData.wheel.rotation.z+=1.3;
  const want=PIPE_ORDER[GS.pipeStep];
  if(v.userData.idx===want){ GS.pipeStep++; AU.pipeKnock();
    if(GS.pipeStep>=3){ GS.tankFilled=true; AU.splash();
      say(null,"Somewhere under the roof, water changes its mind. The tank drinks. Something small knocks against the inside as it rises.",5600);
      setObjective("The chime is afloat. <b>Climb the tank steps</b> and strike it — in her order. <em>(The notes know it.)</em>"); }
    else say(null,GS.pipeStep===1?"A shudder in the pipe. The right start — two drops.":"Water moves. One after two. One pipe left.");
  } else { GS.pipeStep=0; AU.burst(.3,220,.2,1);
    say(null,"A gurgle, then nothing — it drains back. The rain knows the order. So does the note by the roof door."); }
}
function strikeNode(n){
  if(GS.piece3||GS.nodeStep>=4)return;
  if(n.userData.float&&!GS.tankFilled){ say(null,"It lies at the bottom of the dry tank, out of reach. The pipes. Fill it."); return; }
  const want=NODE_ORDER[GS.nodeStep];
  AU.mnote([523,392,659,784][n.userData.idx-1]);
  if(n.userData.idx===want){ GS.nodeStep++; n.children[0].material.emissive.setHex(0x6a5a20);
    if(GS.nodeStep>=4)solveMusicBox();
    else say(null,["","The chime hangs in the rain. The box's cylinder turns a notch.","Two. The song is finding its feet.","Three. One left — <em>where the song always ended.</em>"][GS.nodeStep]);
  } else { GS.nodeStep=0; AU.discord(); dread=Math.min(1,dread+.15);
    nodes.forEach(m=>m.children[0].material.emissive.setHex(0x2a2210));
    say(null,"A sour note. The cylinder resets. The notes by the generator and roof door describe the order. Listen for the rising final tone.",5600); }
}
function solveMusicBox(){
  GS.musicSolved=true;
  AU.melody(); dread=0;
  say(null,"The box plays. Eight notes, thin and bright, a lullaby pushing back the rain — the song she hummed with her shoulder against his.",6600);
  afterSpeech(()=>{ piece3Mesh.visible=true; piece3Mesh.userData.ix3.enabled=true;
    note3Mesh.visible=true; note3Mesh.userData.ixn3.enabled=true; AU.thud();
    setObjective("Something dropped from the music box. <b>Take it.</b>"); },5200);
}
function afterPiece3(){
  GS.ledgeOn=true; ledgeSpot.visible=true; ledgeSpot.userData.ix.enabled=true;
  AU.drone(); dread=Math.min(1,dread+.3);
  say(null,"And there — where the parapet turns — the ledge. Their ledge. Cleared of rain, as if someone kept it swept. As if it had been waiting all year.",6600);
  setObjective("The <b>ledge</b> — their safe place. Go to it.");
}
/* ════════ THE BRANCH (beat 17) ════════ */
function ledgeChoice(){
  uiOpen="choice"; document.exitPointerLock?.();
  $("choiceText").innerHTML="This is where they sat. Counting strange cars. Naming clouds. Her shoulder against his, the city politely far away.<br><br>The ledge is wet and patient. The phone-voice has gone quiet for the first time all night.";
  $("choiceA").textContent="SIT ON THE LEDGE";
  $("choiceB").textContent="STEP BACK — THERE IS ONE THING LEFT UNDONE";
  $("choiceOverlay").classList.add("show");
  $("choiceA").onclick=()=>{ $("choiceOverlay").classList.remove("show"); ledgeSecond(); };
  $("choiceB").onclick=()=>{ $("choiceOverlay").classList.remove("show"); uiOpen=null; relock(); startEndingB(); };
}
function ledgeSecond(){
  $("choiceText").innerHTML="He sits. The stone is cold through his coat. Below, the street breathes light through the rain.<br><br>The next choice ends his life and this playthrough. He can still step back and return to the apartment.";
  $("choiceA").textContent="END HIS LIFE — ENDING A";
  $("choiceB").textContent="STAND UP · GO BACK DOWN";
  $("choiceOverlay").classList.add("show");
  $("choiceA").onclick=()=>{ $("choiceOverlay").classList.remove("show"); uiOpen=null; endingA(); };
  $("choiceB").onclick=()=>{ $("choiceOverlay").classList.remove("show"); uiOpen=null; relock(); startEndingB(); };
}
function endingA(){
  GS.ending="A"; running=false; document.exitPointerLock?.();
  speech?.stop(.12);
  clearTimeout(subTimer); clearTimeout(pageTimer); subSeq++;
  $("subtitle").innerHTML="";
  setLoop("wind",false);
  const f=$("fader"); f.style.transition="opacity 4000ms"; f.style.opacity=1;
  setLoop("siren",true);
  later(()=>{
    finishGame("THE DROP",
      `Rain on the street. Lights that turn, and turn, and say nothing.<br>
      The ledge is empty now. The search is over because the searcher stopped.<br><br>
      <em style="color:#a89a7c">Somewhere above, a phone rings in an empty flat, and rings, and rings.</em><br><br>
      <span style="color:#54606c">ENDING A of 2 — there was another way down.</span><br><br>
      <span style="color:#8a9098;font-size:.85em">If tonight is heavy for you too: talk to someone you trust, or call a local crisis line. You don't have to carry it alone.</span>`);
  },5200);
}
function startEndingB(){
  GS.ending="B";
  say("THOMAS","Not like this. There's a frame with nothing in it, back on the eighth floor. I know now what goes in it.");
  setObjective("Down to <b>8001</b>. The <b>face-down frame</b> by the bookshelf — and the photograph.");
}
/* ════════ ENDING-B PROPS IN 8001 (frame + safe) ════════ */
let frameDown=null, safeProp=null;
/* The frame lies face-down on the floor until restored, then goes back over the pale patch where it used to hang. */
function hangFrame(up){
  frameDown.rotation.set(up?0:Math.PI/2,0,up?.06:.4);
  frameDown.position.set(up?PHOTO_SPOT.x:4.15,up?PHOTO_SPOT.y:.04,up?PHOTO_SPOT.z:4.6);
  photoWall.visible=!up; ixPhotoWall.enabled=!up;
  frameDown.userData.ix.prompt=up?"The photograph, back on its wall":"A frame, face-down on the floor";
}
inZone("floor8",()=>{
  frameDown=mkFrame(TEX.noteSmall,.3,.38);
  { const backing=box(.31,.39,.006,new THREE.MeshLambertMaterial({color:0x2a2018})); backing.position.z=-.02;
    const brace=box(.06,.34,.008,new THREE.MeshLambertMaterial({color:0x38281a})); brace.position.set(0,0,-.024); brace.rotation.z=.5;
    frameDown.add(backing); frameDown.add(brace); }
  scene.add(frameDown);   // placed by hangFrame(false) below: face DOWN → dark backing shows up
  interact(frameDown,"A frame, face-down on the floor",()=>{
    if(GS.piece4){ say(null,"The two of them, on the roof. Back on its wall."); return; }
    if(GS.piece3&&inv.has("photo")){
      GS.ending="B";
      GS.piece4=true; AU.paper(); AU.thud();
      frameDown.children[1].material.map=TEX.photo; frameDown.children[1].material.needsUpdate=true;
      inv.delete("photo");
      hangFrame(true);
      say(null,"He stands the frame up and gives the photograph back its wall. The two of them, on the roof. Complete — and something falls from behind the backing board.",6600);
      give("piece4","🧩","PIECE #4");
      afterSpeech(()=>{ if(inv.has("piece1")&&inv.has("piece2")&&inv.has("piece3")&&inv.has("piece4"))assembleKey(); },2500);
    } else say(null,"He stopped being able to look at it. Face-down for a year — an empty frame under the dust.");
  });
  hangFrame(false);
  safeProp=mkSafe(); safeProp.position.set(3.75,0,8.62); safeProp.rotation.y=Math.PI; scene.add(safeProp);
  interact(safeProp,"Eileen's safe — inside the wardrobe",()=>{
    if(GS.safeOpen)return;
    if(GS.safeKey&&inv.has("key_safe")){
      GS.safeOpen=true; AU.key(); AU.creak(); safeProp.userData.door.rotation.y=1.6; safeProp.userData.door.position.x=-.28;
      say(null,"The four-part key turns like it was oiled yesterday. Inside: photographs. A dried flower. A ring box. And a letter with his name on it — her exact hand.",6800);
      afterSpeech(()=>{ collectNote("n_letter");
        setObjective("The <b>metro</b>. Down, out the front doors, to the end of the street. <b>Go to her.</b>");
        GS.metroOpen=true;
        if(curZone==="floor8"){
          openNote("n_letter");
          say("THOMAS","If there is time left — come. Then there is no time to lose.",4800);
        }
      },7200);
    } else if(GS.safeKey){ say(null,"The key. It's in his hand. It has been the whole year, in pieces."); }
    else { AU.rattle(); say(null,"Locked. A strange slot — not for one key but for something assembled. <em>A four-part key.</em>"); }
  });
});
function assembleKey(){
  ["piece1","piece2","piece3","piece4"].forEach(p=>inv.delete(p));
  give("key_safe","🗝","SAFE KEY");
  GS.safeKey=true; AU.key();
  say(null,"On the table, his hands do the only certain work they've done all year: four pieces, one shape. A key. HER safe. The wardrobe. The bedroom.",6600);
  setObjective("Open <b>Eileen's safe</b> — in the wardrobe, in the bedroom of 8001.");
}
/* ════════ ZONE: METRO (Ending B finale) ════════ */
let trainGrp=null, figureBoarded=false, boardDoor=null;
inZone("metro",()=>{
  const ox=800;
  floorPlane(ox+14,3,28,6,TEX.tile,.9,0x9a9890);
  ceilPlane(ox+14,5,28,10,3.2);
  wall("x",ox,ox+28,0,3.2,0,TEX.tile,.8,.16);
  wall("z",0,10,ox,3.2,0,TEX.tile,.8,.16,[[2.2,4.2]]); wall("z",0,10,ox+28,3.2,0,TEX.tile,.8,.16);
  // ── the same furniture as the station he arrived in — seven minutes later, one shade deader ──
  { const bn=mkBench(); at(bn,ox+10,0,1.0,Math.PI); addCollider(ox+10,1.0,1.9,.6);
    interact(bn,"A platform bench",()=>say(null,"Someone's umbrella leans against it, closed and patient. Its owner is not coming back for it."));
    const um=box(.06,.85,.06,new THREE.MeshLambertMaterial({color:0x1c2028})); um.position.set(ox+10.7,.42,1.15); um.rotation.z=.18; scene.add(um);
    const vm=mkVending(false); at(vm,ox+17,0,.65,0); addCollider(ox+17,.62,1.0,.7);
    interact(vm,"The vending machine",()=>say(null,"Dark. Its brothers uptown still hum. Down here even the machines have given up."));
    const ck=mkWallClock(11,47,true); ck.position.set(ox+14,2.55,.2); scene.add(ck);
    interact(ck,"The station clock",()=>say(null,"Eleven-forty-seven. Seven minutes have passed all night. He doesn't ask which seven."));
    const posterTex2=(t2,c1,c2)=>tex((g,s)=>{ g.fillStyle=c1; g.fillRect(0,0,s,s);
      g.fillStyle=c2; g.font="bold 24px Courier New"; g.textAlign="center";
      t2.split("|").forEach((ln,i)=>g.fillText(ln,s/2,42+i*30)); grime(g,s,16,.55); },128);
    const p1=decal(posterTex2("LAST TRAIN|23:59|MIND THE|CLOSING DOORS","#2a3038","#b8b09a"),1.0,1.25);
    p1.position.set(ox+6.5,1.8,.2); p1.rotation.z=-.02; scene.add(p1);
    const p2=decal(posterTex2("LOST|PROPERTY|—|ASK BELOW","#3a3028","#c0b89c"),.85,1.1);
    p2.position.set(ox+21.5,1.85,.2); p2.rotation.z=.03; scene.add(p2); }
  // the stairs he came down by — rising back toward the street, out of reach now
  { const conc2=new THREE.MeshLambertMaterial({map:TEX.concrete});
    for(let i2=0;i2<5;i2++){ const top=.18+i2*.2;
      const st=box(.32,top,1.9,conc2); st.position.set(ox-.2-i2*.3,top/2,3.2); scene.add(st); }
    const back=new THREE.Mesh(new THREE.PlaneGeometry(2.0,2.4),new THREE.MeshBasicMaterial({color:0x020304}));
    back.position.set(ox-1.7,1.6,3.2); back.rotation.y=Math.PI/2; scene.add(back);
    const ex=new THREE.Mesh(new THREE.PlaneGeometry(.9,.28),new THREE.MeshBasicMaterial({map:tex((g,s)=>{ g.fillStyle="#0a2416";g.fillRect(0,0,s,s);
      g.fillStyle="#4ab868"; g.font="bold 64px Courier New"; g.textAlign="center"; g.fillText("EXIT",s/2,s/2+20); },128)}));
    ex.position.set(ox-.1,2.5,3.2); ex.rotation.y=Math.PI/2; scene.add(ex);
    const gl2=new THREE.PointLight(0x3aa860,.4,4,1.8); gl2.position.set(ox-.3,2.0,3.2); scene.add(gl2);
    addCollider(ox+.05,3.2,.35,2.0); }
  { const edge=box(28,.1,.2,new THREE.MeshBasicMaterial({color:0xb8a030})); edge.position.set(ox+14,.05,6); scene.add(edge);
    const pit=new THREE.Mesh(new THREE.PlaneGeometry(28,4),new THREE.MeshLambertMaterial({color:0x0a0a0c})); pit.rotation.x=-Math.PI/2; pit.position.set(ox+14,-.8,8); scene.add(pit);
    addCollider(ox+14,6.15,28,.3,"platformEdge"); }
  for(let x=ox+3;x<ox+27;x+=5){ const p=box(.5,3.2,.5,new THREE.MeshLambertMaterial({map:TEX.tile})); p.position.set(x,1.6,3.4); scene.add(p); addCollider(x,3.4,.7,.7); }
  const sg=new THREE.Mesh(new THREE.PlaneGeometry(3,.4),new THREE.MeshBasicMaterial({map:tex((g,s)=>{ g.fillStyle="#101014"; g.fillRect(0,0,s,s);
    g.fillStyle="#c8c8c0"; g.font="bold 36px Courier New"; g.textAlign="center"; g.fillText("HOMEBOUND — LOCAL",s/2,s/2+12); },256)})); sg.position.set(ox+14,2.5,5.8); scene.add(sg);
  for(const x of[ox+6,ox+14,ox+22]){ const f=mkFluorescent(); f.position.set(x,3.14,3); scene.add(f); }
  trainGrp=new THREE.Group(); scene.add(trainGrp);
  // three cars: body on an underframe and bogies, roof, waist stripe, framed lit windows, a double door at each car's centre
  const carMat=new THREE.MeshLambertMaterial({color:0x4a4f58}), carDark=new THREE.MeshLambertMaterial({color:0x1d2026}),
    stripe=new THREE.MeshLambertMaterial({color:0x7a3a2c}), lit=new THREE.MeshBasicMaterial({color:0xc8b880}), litDim=new THREE.MeshBasicMaterial({color:0x8f8460});
  const tp=(w,h,d,x,y,z,m)=>{ const b=box(w,h,d,m); b.position.set(x,y,z); trainGrp.add(b); return b; };
  for(let c=0;c<3;c++){ const cx=c*9-9;
    tp(8.6,2.15,2.2,cx,1.5,0,carMat);                              // body
    tp(8.6,.12,1.9,cx,2.63,0,carDark);                             // roof
    tp(8.3,.3,1.7,cx,.28,0,carDark);                               // underframe
    for(const bx of[-2.9,2.9])tp(1.5,.34,1.5,cx+bx,.17,0,carDark); // bogies
    tp(8.6,.1,.02,cx,1.12,-1.11,stripe);                           // waist stripe, platform side
    for(const wx of[-3.2,-1.6,1.6,3.2]){ tp(1.22,.82,.02,cx+wx,1.72,-1.105,carDark); tp(1.08,.68,.02,cx+wx,1.72,-1.115,lit); }
    for(const dx of[-.3,.3]){ tp(.57,1.96,.03,cx+dx,1.42,-1.11,carDark); tp(.36,.62,.02,cx+dx,1.78,-1.13,litDim); }
    if(c<2)tp(.4,2.0,1.6,cx+4.5,1.4,0,carDark);                    // gangway to the next car
  }
  for(const hz of[-.62,.62]){ const hl=new THREE.Mesh(new THREE.SphereGeometry(.11,8,6),new THREE.MeshBasicMaterial({color:0xfff2c8,fog:false})); hl.position.set(-13.32,.78,hz); trainGrp.add(hl); }
  tp(.03,.34,1.5,-13.31,2.2,0,litDim);                             // destination blind on the leading car
  trainGrp.position.set(ox+42,0,8); trainGrp.userData.arriving=false;
  // the open doorway: a lit gap exactly over the centre car's double door
  boardDoor=new THREE.Mesh(new THREE.PlaneGeometry(1.14,1.96),new THREE.MeshBasicMaterial({color:0x6e6548}));
  boardDoor.position.set(ox+14,1.42,6.8); boardDoor.rotation.y=Math.PI; boardDoor.visible=false; scene.add(boardDoor);
  const ixB=interact(boardDoor,"Board the train",()=>endingB()); ixB.enabled=false; boardDoor.userData.ix=ixB;
});
function metroLogic(dt){
  if(curZone!=="metro")return;
  if(!figure.visible&&!figureBoarded){ figure.visible=true; figure.position.set(822,0,5.2); figureT=-999; }
  if(!figureBoarded&&figure.visible){
    const d=Math.hypot(player.x-figure.position.x,player.z-figure.position.z);
    if(d<8&&!trainGrp.userData.arriving){ trainGrp.userData.arriving=true; AU.trainArrive();
      say(null,"Wind first — the tunnel exhales. Then light on the rails. The train she has been waiting for, all year.",5200); }
    if(trainGrp.userData.arriving&&trainGrp.position.x>800+14){ trainGrp.position.x-=dt*3.1;
      if(trainGrp.position.x<=800+14)trainGrp.position.x=800+14; }
    if(trainGrp.userData.arriving&&trainGrp.position.x<=800+14.5&&d<6){
      figureBoarded=true; AU.doorChime(); AU.doorHiss(); AU.drone();
      say(null,"The doors open. She does not look back — she has never once looked back — she steps aboard, and the long hair settles, like water going still.",6400);
      afterSpeech(()=>{ figure.visible=false; setObjective("<b>Board the train.</b>");
        boardDoor.visible=true; boardDoor.userData.ix.enabled=true; },3800);
    }
  }
}
/* Thomas, seated and slumped, hands clasped between his knees. Built facing local +z, then turned to face
   the empty seat across the aisle. (x,seatY,z) is the top of the cushion under him. */
function mkThomasSeated(x,seatY,z){ const g=group();
  const coat=new THREE.MeshLambertMaterial({color:0x2b2e33}), coatDk=new THREE.MeshLambertMaterial({color:0x1c1e22}),
    trouser=new THREE.MeshLambertMaterial({color:0x1a1b1e}), skin=new THREE.MeshLambertMaterial({color:0x9a8672}),
    hairM=new THREE.MeshLambertMaterial({color:0x3a3632}), shirt=new THREE.MeshLambertMaterial({color:0x8a8a84});
  const P=(w,h,d,px,py,pz,m,rx=0)=>{ const b=box(w,h,d,m); b.position.set(px,py,pz); b.rotation.x=rx; g.add(b); return b; };
  P(.4,.18,.3,0,.1,-.02,coat);                                   // hips and coat skirt
  P(.42,.5,.24,0,.42,0,coat,.14);                                // torso, leaning forward
  P(.52,.1,.25,0,.68,.035,coat,.14);                             // shoulders
  P(.1,.34,.02,-.07,.5,.135,coatDk,.14); P(.1,.34,.02,.07,.5,.135,coatDk,.14); // lapels
  P(.07,.2,.02,0,.56,.13,shirt,.14);                             // shirt front
  const neck=new THREE.Mesh(new THREE.CylinderGeometry(.048,.055,.1,8),skin); neck.position.set(0,.77,.06); g.add(neck);
  const head=group(); head.position.set(0,.9,.085); head.rotation.x=.3; g.add(head); // bowed
  { const sk=new THREE.Mesh(new THREE.SphereGeometry(.11,12,10),skin); sk.scale.set(.9,1.12,1); head.add(sk);
    const hr=new THREE.Mesh(new THREE.SphereGeometry(.116,12,8,0,Math.PI*2,0,Math.PI*.52),hairM); hr.scale.set(.92,1.12,1.02); hr.position.set(0,.008,-.012); hr.rotation.x=-.25; head.add(hr);
    const nose=box(.024,.05,.035,skin); nose.position.set(0,-.01,.108); head.add(nose);
    const brow=box(.13,.016,.02,hairM); brow.position.set(0,.03,.1); head.add(brow);
    for(const sx of[-1,1]){ const ear=box(.02,.045,.03,skin); ear.position.set(sx*.1,0,0); head.add(ear); } }
  for(const sx of[-1,1]){
    P(.15,.13,.44,sx*.105,.08,.24,trouser);                      // thigh
    P(.12,.46,.13,sx*.105,-.3,.42,trouser);                      // shin
    P(.12,.07,.25,sx*.105,-.525,.47,coatDk);                     // shoe, sole on the car floor
    rod(g,[sx*.27,.66,.03],[sx*.26,.36,.14],.055,coat);          // upper arm
    rod(g,[sx*.26,.36,.14],[sx*.05,.2,.36],.045,coat);           // forearm, resting on the thigh
  }
  const hands=new THREE.Mesh(new THREE.SphereGeometry(.055,8,6),skin); hands.scale.set(1.5,.8,1); hands.position.set(0,.19,.38); g.add(hands);
  g.position.set(x,seatY,z); g.rotation.y=-Math.PI/2; return g; }
let endingCar=null, endingWindows=[], endingFilm=false, endingFilmStart=0;
function buildEndingCar(){
  if(endingCar)return;
  inZone("metro",()=>{
    endingCar=new THREE.Group(); scene.add(endingCar);
    const add=(w,h,d,x,y,z,mat)=>{const m=box(w,h,d,mat);m.position.set(x,y,z);endingCar.add(m);return m;};
    const enamel=new THREE.MeshLambertMaterial({color:0x75786f});
    const fabric=new THREE.MeshLambertMaterial({color:0x334e4b});
    add(3.4,.12,12,860,-.06,0,M.metalDark);
    add(3.4,.12,12,860,2.5,0,enamel);
    for(const side of [-1,1]){
      add(.12,.95,12,860+side*1.7,.47,0,enamel);
      add(.12,.45,12,860+side*1.7,2.27,0,enamel);
      for(let z=-4;z<=4;z+=2){
        add(.65,.16,1.7,860+side*1.2,.48,z,fabric);
        add(.12,.65,1.7,860+side*1.5,.85,z,fabric);
        add(.12,1.2,.13,860+side*1.7,1.5,z-1,enamel);
        const window=add(.08,1.0,1.65,860+side*1.72,1.5,z,new THREE.MeshBasicMaterial({color:0x788782})); endingWindows.push(window);
      }
    }
    const light=new THREE.PointLight(0xe2d5ae,1.3,15,1.2); light.position.set(860,2.2,0);endingCar.add(light);
    endingCar.add(mkThomasSeated(861.22,.56,.2));
  });
}
function endingB(){
  running=false; uiOpen=null; GS.ending="B"; document.exitPointerLock?.(); $("menuToggle").style.display="none";
  const f=$("fader"); f.style.transition="opacity 700ms"; f.style.opacity=1;
  AU.trainDepart(); dread=1;
  later(()=>{
    buildEndingCar(); endingCar.visible=true; endingFilm=true; setZone("metro"); endingFilmStart=performance.now();
    for(const id of["objective","inv","battery","journalHint","reticle","prompt"]){ const el=$(id); if(el)el.style.visibility="hidden"; }
    player.yaw=-Math.PI/2; player.pitch=-.06; camera.position.set(859.4,1.25,.3);
    f.style.opacity=0; say(null,"Thomas. A seat across from an empty one. The train to her hometown.",4800);
  },800);
  later(()=>{player.yaw=.12;player.pitch=0;camera.position.set(860,1.6,3);dread=.8;},2500);
  later(()=>{player.yaw=Math.PI/2;camera.position.set(860.7,1.3,0);dread=.12;say("THOMAS","If there is time left. Just to sit beside her.",4000);},5200);
  later(()=>{f.style.transition="opacity 1400ms";f.style.opacity=1;},8200);
  later(()=>{
    endingFilm=false; endingCar.visible=false; dread=0;
    finishGame("TRANSIT",`A window full of morning. Thomas is on his way to Eileen’s hometown.<br><br>
      <em style="color:#a89a7c">Not to save her. Just to sit. Like the roof.</em><br><br>
      <span style="color:#54606c">ENDING B of 2 — every minute was chosen.</span>`);
  },9800);
}
/* ════════ ELEVATOR SYSTEM ════════ */
const ELEV_DEST={ G:["lobbyG",201.4,3,-Math.PI/2], 8:["floor8",1.4,1.1,-Math.PI/2], 21:["floor21",601.4,1.1,-Math.PI/2] };
function openElev(from){
  uiOpen="elev"; document.exitPointerLock?.();
  const B=$("elevBtns"); B.innerHTML="";
  const cur={lobbyG:"G",floor8:"8",floor21:"21"}[from];
  [["21","21 — THE TOP",GS.elev21],["8","8 — THE FLATS",true],["G","G — GROUND",GS.elevG]].forEach(([id,lbl,ok])=>{
    const b=document.createElement("button");
    b.textContent=lbl+(id===cur?"  ·  (here)":ok?"":"  ·  dead button");
    b.style.cssText="display:block;width:230px;margin:6px auto;background:#141a20;border:1px solid "+(ok?"#3a4450":"#242a30")+";color:"+(ok?"#e8b060":"#54606c")+";padding:9px;cursor:pointer;font:12px 'Courier New';letter-spacing:2px";
    b.onclick=()=>{ if(id===cur){ closeElev(); return; }
      if(!ok){ AU.rattle(); say(null,id==="G"?"The button is dead. The car itself seems undecided about the ground floor.":"Dead. Whatever wakes this button hasn't happened yet."); return; }
      closeElev(); AU.elevRide();
      const [zn,x,z,yaw]=ELEV_DEST[id];
      travel(zn,x,z,yaw,()=>{
        AU.ding();
        if(zn==="floor21"){ say(null,"The 21st floor is loud with other people's lives: a couple mid-argument, a baby refusing the whole idea of night.",5600);
          if(GS.metroOpen)setObjective("Down again. The <b>metro</b> at the end of the street.");
          else if(GS.safeKey)setObjective("Open <b>Eileen's safe</b> — in the wardrobe, in the bedroom of 8001.");
          else if(GS.ledgeOn||inv.has("piece3"))setObjective("The <b>ledge</b> — on the roof. Their safe place.");
          else setObjective("The stairs at the end of the corridor. <b>Up, to the terrace door.</b>"); }
        if(zn==="lobbyG"&&!GS.alley2&&!GS.metroOpen)setObjective("Ground floor. <b>The back door — into the alley.</b>");
        if(zn==="lobbyG"&&GS.metroOpen)setObjective("The <b>front doors</b>. The street. The subway.");
      }); };
    B.appendChild(b); });
  $("elevOverlay").classList.add("show");
}
function closeElev(){ $("elevOverlay").classList.remove("show"); if(uiOpen==="elev"){uiOpen=null; relock();} }
$("elevClose").onclick=closeElev;
/* ════════ per-frame full-game logic ════════ */
function fullGameTick(dt,t){
  rainPts.visible=!!ZONES[curZone].rain;
  if(rainPts.visible){ const P=rainGeo.attributes.position;
    for(let i=0;i<rainCount;i++){
      const d=rainDrops[i]; d.y-=dt*(7.5+(i%7)*.35); d.x-=dt*.55;
      if(rainZone!==curZone||d.y<.03||Math.hypot(d.x-player.x,d.z-player.z)>16){
        const a=Math.random()*Math.PI*2,r=2.6+Math.random()*11;
        d.x=player.x+Math.cos(a)*r;d.z=player.z+Math.sin(a)*r;d.y=rainZone!==curZone?Math.random()*9:8.5;
      }
      const near=Math.hypot(d.x-player.x,d.z-player.z)<2.2;
      P.setXYZ(i*2,d.x,d.y,d.z);P.setXYZ(i*2+1,d.x+(near?0:.016),d.y+(near?0:.15+(i%4)*.025),d.z);
    }
    rainZone=curZone;P.needsUpdate=true;
  }
  if(GS.chase&&curZone==="dream2"){
    const targetZ=Math.max(player.z-9,2.2);
    figure.position.z+=(targetZ-figure.position.z)*Math.min(1,dt*3);
    figure.position.x=502+Math.sin(t*1.7)*.4;
    if(player.z<4.6)endChase(); else chaseTick(dt);
  } else if(AU.chaseN)AU.chaseStop();
  if(curZone==="restock"&&GS.boxPhase&&wallIcons.length){
    // the wall marks are scratches: all but invisible until the torch is on them
    const fwd=camera.getWorldDirection(new THREE.Vector3()), to=new THREE.Vector3();
    for(const d of wallIcons){ to.copy(d.position).sub(camera.position); const dist=to.length();
      const lit=torchOn&&dist<8&&to.normalize().dot(fwd)>.9;
      if(lit&&!d.userData.revealed){ d.userData.revealed=true; AU.blip(520,.6,"sine",.05,-180); }
      d.material.opacity+=((lit?.95:.06)-d.material.opacity)*Math.min(1,dt*6); }
  }
  if(GS.tankFilled&&tankWater&&tankWater.position.y<2.75){ tankWater.position.y+=dt*.25;
    { const fl3=nodes.find(m=>m.userData.float); if(fl3){ fl3.position.y=tankWater.position.y+.12;
      if(fl3.userData.ix)fl3.userData.ix.prompt="A chime, riding the water"; } }
    const n3=nodes.find(n=>n.userData.float); if(n3)n3.position.y=Math.min(2.9,tankWater.position.y+.12); }
  metroLogic(dt);
  if(tvSlit&&curZone==="floor8")tvSlit.material.opacity=.22+.3*Math.abs(Math.sin(t*7.3)*Math.sin(t*2.1)); // television light under 8002
  if(curZone==="dream1")for(let i=0;i<gleams.length;i++)gleams[i].material.opacity=.3+.3*Math.abs(Math.sin(t*2+i));
}
/* ════════ credits ════════ */
function finishGame(title,body){
  for(const name of loops.keys())if(name!=="rain")setLoop(name,false);
  $("endTitle").textContent=title;
  $("endBody").innerHTML=body+'<br><br><span style="color:#54606c;font-size:11px">Voices and sound effects synthesised with ElevenLabs (AI-generated).</span>';
  $("endStats").textContent=`JOURNAL ${STORY_PAGES.filter(id=>collected.has(id)).length}/8 · TIME ${Math.round((performance.now()-startTime)/1000)}s`;
  $("menuToggle").style.display="none";
  const e=$("endScreen"); e.style.display="flex"; requestAnimationFrame(()=>e.style.opacity=1); running=false;
}
/* Story objects remain in their own zone and are revisitable. */
function placeJournal(zone,x,y,z,id,ry=0){ inZone(zone,()=>{
  const page=new THREE.Mesh(new THREE.PlaneGeometry(.27,.34),new THREE.MeshLambertMaterial({map:TEX.noteSmall,color:0x8f8874,side:THREE.DoubleSide})); // aged, so it stops being the brightest thing in the room
  page.position.set(x,y,z); page.rotation.y=ry; scene.add(page);
  interact(page,"Read Thomas’s journal page",()=>{AU.paper();collectNote(id);openNote(id);});
}); }
placeJournal("floor8",4.2,1.3,6.92,"n_medication",Math.PI); // living-room face of the z=7 divider (wall face is 6.93), beside the search board
placeJournal("restock",409.82,1.48,4.7,"n_threshold",-Math.PI/2);
placeJournal("floor21",615.1,1.8,5.72,"n_roof",Math.PI);
placeJournal("floor8",.12,1.18,6.1,"n_ticket",Math.PI/2);
inZone("terrace",()=>{
  // Brass backing plates make tiny chimes readable against the wet concrete.
  nodes.forEach(n=>{const rim=new THREE.Mesh(new THREE.TorusGeometry(.13,.018,5,12),M.metal); n.add(rim);});
  const lamp=new THREE.PointLight(0xcda768,.65,5,1.5); lamp.position.set(710,1.8,7); scene.add(lamp);
});

/* Per-level art pass. All additions keep established travel and puzzle lanes clear. */
const cloudLayers=[],rainRipples=[];
const contactTex=tex((c,S)=>{const grad=c.createRadialGradient(S/2,S/2,1,S/2,S/2,S/2);grad.addColorStop(0,'rgba(0,0,0,.48)');grad.addColorStop(1,'rgba(0,0,0,0)');c.fillStyle=grad;c.fillRect(0,0,S,S);},64);
function contact(x,z,w,d){const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),new THREE.MeshBasicMaterial({map:contactTex,transparent:true,depthWrite:false,opacity:.65}));m.rotation.x=-Math.PI/2;m.position.set(x,.014,z);scene.add(m);}
function focal(x,y,z,color,power=1,distance=5){const l=new THREE.PointLight(color,power,distance,1.5);l.position.set(x,y,z);scene.add(l);return l;}
function wallSign(text,x,y,z,ry=0,w=.9,h=.22){const g=group();g.position.set(x,y,z);g.rotation.y=ry;propLabel(g,text,w,h,0,0,0);scene.add(g);return g;}
function paperCluster(x,y,z,ry=0){const g=group();g.position.set(x,y,z);g.rotation.y=ry;scene.add(g);
  for(let i=0;i<4;i++){const page=new THREE.Mesh(new THREE.PlaneGeometry(.18,.24),new THREE.MeshLambertMaterial({map:TEX.noteSmall}));page.position.set((i%2)*.21-.1,Math.floor(i/2)*.27-.13,.005*i);page.rotation.z=(i-1.5)*.04;g.add(page);}return g;}
inZone('floor8',()=>{
  focal(3.15,1.65,5.3,0xe5b47a,.85,4.8);focal(11.0,2.25,7.2,0x91adb8,.95,6);focal(15.4,1.65,3.1,0xe3c593,.68,3.4);
  wallSign('08',.18,2.22,1.1,Math.PI/2,.43,.27);wallSign('8001',1.5,2.32,2.08,Math.PI,.5,.14);wallSign('8007',16.5,2.32,2.08,Math.PI,.5,.14);
  contact(2.3,5.4,1.05,1);contact(13.2,5.2,1.7,1.25);contact(10.6,5.9,2.35,1.2);
  // light on the rooms the player has to search: 8001 kitchen and bedroom, 8007 living room and bedroom
  focal(6.6,2.0,8.1,0x9ab0c0,.5,4.2);focal(2.3,2.0,8.1,0xb89a78,.42,4.2);focal(12.6,2.1,5.4,0x8a98a0,.5,5.5);focal(15.9,2.0,8.1,0x8a98a0,.4,4.2);
  // 8001's empty east side: the flyers he printed, stacked and pinned
  { const ft=mkTable(.5,.9,.62); at(ft,8.62,0,5.3,0); addCollider(8.62,5.3,.5,.9); contact(8.62,5.3,.9,1.2);
    const stack=box(.3,.12,.22,M.paper); stack.position.set(8.62,.71,5.15); stack.rotation.y=.2; scene.add(stack);
    const stack2=box(.3,.05,.22,M.paper); stack2.position.set(8.6,.67,5.55); stack2.rotation.y=-.3; scene.add(stack2);
    paperCluster(8.915,1.5,5.3,-Math.PI/2); focal(7.7,2.0,5.3,0x8a9aa8,.5,4.5);
    interact(stack,"A stack of flyers",()=>say("THOMAS","Four hundred of them. Her face looks wrong on every one. Photocopies eat the eyes first.")); }
  // Thomas's search wall: a year of police visits and handwritten leads.
  const board=box(.83,.64,.025,new THREE.MeshLambertMaterial({color:0x554535}));board.position.set(3.45,1.55,6.915);board.rotation.y=Math.PI;scene.add(board);
  paperCluster(3.45,1.55,6.9,Math.PI);wallSign('MISSING / EILEEN',3.45,1.98,6.92,Math.PI,.76,.11);
});
inZone('lobbyG',()=>{
  focal(205.1,2.25,3.6,0xcaa477,.8,7);wallSign('HALDANE COURT',205,2.35,.12,0,1.45,.21);
  wallSign('REAR ACCESS',206.45,1.92,5.82,Math.PI,.8,.16);paperCluster(207.4,1.45,.14);
  contact(209.4,3.5,.8,2);
});
inZone('restock',()=>{
  focal(408.5,2.2,4.4,0xd8b17d,1.15,5.5);wallSign('RESTOCK / 04',405,2.3,7.79,Math.PI,1.2,.19);
  for(const z of[.25,7.74]){const run=box(9,.045,.045,M.metalDark);run.position.set(405,2.35,z);scene.add(run);}
  for(const cr of crates)contact(cr.position.x,cr.position.z,.91,.88);
  // Generator trigger becomes visually identifiable before the dream transition.
  const badge=wallSign('POWER',409.82,1.96,4,-Math.PI/2,.48,.12);
});
inZone('floor21',()=>{
  focal(612.8,2.4,1.1,0xc5ac82,.6,5);wallSign('21 / ROOF ACCESS',614.4,2.22,2.09,Math.PI,1.2,.17);
  for(const x of[604,609.2,614.4]){const spill=new THREE.Mesh(new THREE.PlaneGeometry(.75,.04),new THREE.MeshBasicMaterial({color:0xd1a95a,transparent:true,opacity:.5}));spill.rotation.x=-Math.PI/2;spill.position.set(x,.013,.33);scene.add(spill);}
});
inZone('terrace',()=>{
  focal(716.5,4.2,2.5,0x9bb7cd,.85,6);focal(717.4,2.1,12.8,0xd9b780,.46,4);
  contact(716.5,2.5,3.5,3.2);contact(710,7,1.25,1.2);contact(705,11.2,3,2);
  // Tank seams, galvanized bands, rivets and outlet pipe establish a real vessel.
  const galvanised=new THREE.MeshPhongMaterial({color:0x818e8e,shininess:30});
  for(const y of[1.24,2.1,2.95]){const band=new THREE.Mesh(new THREE.TorusGeometry(1.102,.022,6,32),galvanised);band.rotation.x=Math.PI/2;band.position.set(716.5,y,2.5);scene.add(band);}
  for(let i=0;i<12;i++){const a=i*Math.PI/6;for(const y of[1.4,2.78]){const bolt=new THREE.Mesh(new THREE.SphereGeometry(.016,5,4),galvanised);bolt.position.set(716.5+Math.cos(a)*1.106,y,2.5+Math.sin(a)*1.106);scene.add(bolt);}}
  const tankPlate=wallSign('RAIN RESERVE',716.5,2.15,3.615,0,.63,.14);
  const pipe=group();rod(pipe,[0,0,0],[0,.95,0],.065,M.metal);rod(pipe,[0,.95,0],[-1.1,.95,0],.065,M.metal);pipe.position.set(717.5,0,2.5);scene.add(pipe);
  wallSign('FILL',710.5,1.32,.16,0,.45,.13);
  // Repeated crescent motif ties the photo / roof / final musical note together.
  const mark=new THREE.Mesh(new THREE.TorusGeometry(.055,.009,5,14,Math.PI*1.65),new THREE.MeshLambertMaterial({color:0xb3a079}));mark.position.set(717.5,1.14,13.61);mark.rotation.z=-.4;scene.add(mark);
});
for(const zone of ['arrival','metro'])inZone(zone,()=>{
  const ox=ZONES[zone].ox;focal(ox+8,2.5,3.4,0x90a9b6,.6,8);
  wallSign(zone==='arrival'?'EXIT / HALDANE COURT':'LAST SERVICE',ox+7,2.4,.14,0,2,.26);
  for(let i=0;i<6;i++){const strip=box(.02,.004,1.8,new THREE.MeshLambertMaterial({color:0x929080}));strip.position.set(ox+6+i*.11,.025,4.9);scene.add(strip);}
});
inZone('dream1',()=>{
  focal(100,1.4,8,0xa7c2cf,.6,8);focal(100,1.3,19,0xd9c29b,.7,6);
});
inZone('dream2',()=>{
  focal(502,2.1,24,0x667e86,.55,10);focal(502,1.9,2.4,0xb2bbc6,.6,6);
  for(let z=4;z<42;z+=7){const line=box(.026,.012,2.5,M.metalDark);line.position.set(500.53,1.3,z);line.rotation.y=.02;scene.add(line);}
});
inZone('alley',()=>{
  focal(317.5,2.5,4.8,0xd0a378,.82,5);
  wallSign('STORES',317.95,2.38,5.7,Math.PI,.72,.2);
  for(const x of[307,313]){const tube=group();rod(tube,[0,.1,0],[0,4.2,0],.065,M.metalDark);for(const y of[.8,2.4,3.8]){const bracket=box(.24,.06,.04,M.metal);bracket.position.set(0,y,.02);tube.add(bracket);}tube.position.set(x,0,.19);scene.add(tube);}
});
inZone('street',()=>{
  focal(-96,3,5.2,0xc9ae81,.9,10);focal(-95.2,3.2,12.5,0x8ea4b4,.6,8);focal(-96,3.2,22,0xc9ae81,.6,9);
  wallSign('HALDANE COURT',-91.8,2.4,7,-Math.PI/2,1.5,.22);
});
// Cloud canopy and faint wet-ground rings, instead of particle-sized squares.
const cloudTex=tex((c,S)=>{c.clearRect(0,0,S,S);for(let i=0;i<35;i++){const x=Math.random()*S,y=Math.random()*S,r=20+Math.random()*60;const g=c.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(90,106,119,.09)');g.addColorStop(1,'rgba(20,25,32,0)');c.fillStyle=g;c.fillRect(x-r,y-r,r*2,r*2);}},256);
for(const zone of ['street','alley','terrace'])inZone(zone,()=>{
  const B=ZONES[zone].bounds,cx=(B[0]+B[1])/2,cz=(B[2]+B[3])/2;
  const cloud=new THREE.Mesh(new THREE.PlaneGeometry(120,120),new THREE.MeshBasicMaterial({map:cloudTex,transparent:true,opacity:.6,depthWrite:false,side:THREE.DoubleSide,fog:false}));cloud.rotation.x=Math.PI/2;cloud.position.set(cx,22,cz);scene.add(cloud);cloudLayers.push(cloud);
  for(let i=0;i<9;i++){const ripple=new THREE.Mesh(new THREE.RingGeometry(.07,.085,14),new THREE.MeshBasicMaterial({color:0x778d9c,transparent:true,opacity:.12,depthWrite:false}));ripple.rotation.x=-Math.PI/2;ripple.position.set(B[0]+.5+Math.random()*(B[1]-B[0]-1),.024,B[2]+.5+Math.random()*(B[3]-B[2]-1));ripple.userData.phase=i*.73;scene.add(ripple);rainRipples.push(ripple);}
});


/* Architectural makeover: strong silhouettes, restrained fixtures, clear passage lanes. */
function architecturalBox(w,h,d,x,y,z,mat){const m=box(w,h,d,mat);m.position.set(x,y,z);scene.add(m);return m;}
inZone('lobbyG',()=>{
 const timber=new THREE.MeshLambertMaterial({color:0x303a32}),brass=new THREE.MeshPhongMaterial({color:0x8e7953,shininess:24});
 for(const z of[.17,5.83])for(const [a,b] of[[200.2,204.35],[205.65,209.8]]){
  architecturalBox(b-a,.92,.055,(a+b)/2,.46,z,timber);architecturalBox(b-a,.06,.09,(a+b)/2,.94,z,brass);
  for(let x=a+.12;x<b-.1;x+=.48)architecturalBox(.025,.76,.075,x,.45,z,brass);
 }
 // Ceiling coffers create scale without lowering the walkable ceiling.
 for(const x of[202.2,205,207.8])architecturalBox(.12,.16,5.7,x,2.92,3,timber);
 for(const z of[.22,3,5.78])architecturalBox(9.6,.16,.12,205,2.92,z,timber);
 for(const x of[200.18,209.82])for(const z of[.65,5.4]){
  architecturalBox(.28,2.8,.3,x,1.4,z,timber);architecturalBox(.4,.16,.42,x,.08,z,brass);architecturalBox(.42,.15,.44,x,2.72,z,brass);
 }
 // A central inset carpet guides the eye from the elevator to the service door.
 const rug=tex((g,S)=>{g.fillStyle='#412b2a';g.fillRect(0,0,S,S);g.strokeStyle='#96784e';g.lineWidth=10;g.strokeRect(14,14,S-28,S-28);g.lineWidth=2;g.strokeRect(26,26,S-52,S-52);for(let i=0;i<6;i++){g.beginPath();g.moveTo(S/2,38+i*32);g.lineTo(S/2+14,52+i*32);g.lineTo(S/2,66+i*32);g.lineTo(S/2-14,52+i*32);g.closePath();g.stroke();}grime(g,S,25,.25);});
 const r=new THREE.Mesh(new THREE.PlaneGeometry(2.2,3.5),new THREE.MeshLambertMaterial({map:rug}));r.rotation.x=-Math.PI/2;r.position.set(205,.025,3);scene.add(r);
 // Pendant brass cage and frosted globe.
 const fixture=group();rod(fixture,[0,0,0],[0,-.3,0],.018,brass);
 const globe=new THREE.Mesh(new THREE.SphereGeometry(.18,12,8),new THREE.MeshBasicMaterial({color:0xb9a878}));globe.position.y=-.43;fixture.add(globe);
 for(const y of[-.3,-.58]){const ring=new THREE.Mesh(new THREE.TorusGeometry(.19,.014,5,20),brass);ring.rotation.x=Math.PI/2;ring.position.y=y;fixture.add(ring);}fixture.position.set(205,2.95,3);scene.add(fixture);
 // Frosted porter grille and room-key hooks tell the story of the abandoned desk.
 for(let z=2.2;z<3.9;z+=.2)architecturalBox(.025,1.05,.018,209.84,1.76,z,brass);
 wallSign('PORTER / OFF DUTY',209.78,1.5,3,-Math.PI/2,1.0,.22);
 wallSign('HALDANE',200.35,2.48,3,Math.PI/2,1.18,.25);
 wallSign('08 — RESIDENTS   /   21 — ROOF',202.5,1.92,5.82,Math.PI,2.3,.24);
 // Brass strips on floor inlay.
 for(const x of[203.7,206.3])architecturalBox(.025,.008,4.7,x,.013,3,brass);
});
for(const [zone,ox,length] of[['arrival',900,22],['metro',800,28]])inZone(zone,()=>{
 const iron=new THREE.MeshLambertMaterial({color:0x273e38}),stone=new THREE.MeshLambertMaterial({color:0x6a736c}),rail=new THREE.MeshPhongMaterial({color:0x505960,shininess:65});
 // Subway tile dado and repeating structural ribs.
 architecturalBox(length,.95,.035,ox+length/2,.5,.14,new THREE.MeshLambertMaterial({map:TEX.stationTile}));
 architecturalBox(length,.09,.055,ox+length/2,1.03,.17,iron);
 for(let x=ox+2;x<ox+length-1;x+=4){
  architecturalBox(.19,3.05,.2,x,1.525,.23,iron);
  architecturalBox(.20,.2,5.8,x,3.02,3.1,iron);
  architecturalBox(.4,.16,.35,x,.08,.25,stone);
 }
 // Track sleepers, steel running rails and recessed cable runs.
 for(let x=ox+.4;x<ox+length;x+=.65)architecturalBox(.14,.12,2.7,x,-.6,8,M.woodDark);
 for(const z of[7.3,8.7])architecturalBox(length,.15,.075,ox+length/2,-.45,z,rail);
 for(const y of[.2,.34])architecturalBox(length,.035,.04,ox+length/2,y,.2,iron);
 // Long tactile strip uses geometry strips, not floating specks.
 architecturalBox(length,.018,.32,ox+length/2,.017,5.7,new THREE.MeshLambertMaterial({color:0x998348}));
 for(let x=ox+.2;x<ox+length;x+=.26)architecturalBox(.018,.009,.24,x,.03,5.7,iron);
 wallSign('MERIDIAN / HALDANE COURT',ox+length*.48,2.24,.23,0,3.5,.43);
 wallSign(zone==='arrival'?'WAY OUT  >':'HOMEBOUND  /  23:59',ox+length*.76,2.55,4.7,Math.PI,2.7,.32);
 // Illuminated route map and enamel frame on the platform wall.
 const map=tex((g,S)=>{g.fillStyle='#b0ad94';g.fillRect(0,0,S,S);g.strokeStyle='#304f49';g.lineWidth=7;g.beginPath();g.moveTo(24,150);g.lineTo(220,100);g.stroke();for(let i=0;i<6;i++){g.fillStyle=i===2?'#8b342a':'#2a3d35';g.beginPath();g.arc(26+i*38,150-i*10,7,0,7);g.fill();}g.fillStyle='#242f2c';g.font='bold 20px monospace';g.fillText('NORTH LINE',24,45);g.font='14px monospace';g.fillText('YOU ARE HERE',65,205);grime(g,S,8,.16);});
 const frame=mkFrame(map,1.5,.94);frame.position.set(ox+3.8,1.72,.23);scene.add(frame);
 focal(ox+3.8,2.3,.8,0xa3baac,.65,4);
});
// Give each train carriage an underframe, roof, window gaskets and door hardware.
function detailTrain(train,centres,length,width){const rubber=new THREE.MeshLambertMaterial({color:0x111b1b});
 for(const cx of centres){
  propPart(train,length-.3,.14,width-.1,cx,2.66,0,M.metalDark);
  for(const dx of[-length*.32,length*.32]){propPart(train,1.3,.3,width*.78,cx+dx,.2,0,rubber);for(const zz of[-width*.46,width*.46]){const wheel=new THREE.Mesh(new THREE.CylinderGeometry(.25,.25,.12,12),M.metalDark);wheel.rotation.x=Math.PI/2;wheel.position.set(cx+dx,.12,zz);train.add(wheel);}}
  for(const side of[-1,1]){propPart(train,length,.1,.035,cx,.79,side*(width/2+.03),M.metal);for(let x=-length/2+.6;x<length/2;x+=1.6){propPart(train,1.17,.035,.025,cx+x,2.08,side*(width/2+.045),rubber);propPart(train,1.17,.035,.025,cx+x,1.32,side*(width/2+.045),rubber);}}
 }
}
detailTrain(arrTrain,[0],22,1.72);detailTrain(trainGrp,[-9,0,9],8.6,2.2);
/* after all builds: runtime scene.add goes to scene root */
ZONE=null;

/* ---------------- DEBUG MENU ---------------- */
const DBG={open:false,noclip:false,speed:1,infBatt:false,freezeDread:false,fullbright:false,raw:false,showCol:false,hud:false};
const dbgAmb=new THREE.AmbientLight(0xffffff,0); scene.add(dbgAmb);
let colGroup=null;
function dbgBtn(id,fn){ $(id).onclick=fn; }
function dbgFlag(id,key,lbl,after){ dbgBtn(id,()=>{ DBG[key]=!DBG[key];
  $(id).textContent=lbl+": "+(DBG[key]?"ON":"OFF"); $(id).classList.toggle("on",DBG[key]); after&&after(); }); }
function toggleDebug(){ DBG.open=!DBG.open; $("dbgPanel").classList.toggle("show",DBG.open);
  if(DBG.open){ uiOpen="debug"; document.exitPointerLock?.(); }
  else if(uiOpen==="debug"){ uiOpen=null; relock(); } }
function dbgEnsureRunning(){ if(!running&&$("title").style.display!=="none"){ beginGame(); } }
function dbgSkipIntro(){
  dbgEnsureRunning();
  GS.dream1Done=true; setZone("floor8");
  player.seated=false; canStand=true; player.x=2.35; player.z=5.55; player.yaw=-1.34; player.pitch=0;
  ringing=false; try{AU.ringStop();}catch(e){}
  phoneAnswered=true; door8001Open=true; c8001.on=false;
  setObjective("Leave <b>flat 8001</b>. Her old flat is <b>8007</b>.");
  toast("DEBUG: intro skipped");
}
dbgBtn("dbSkip",dbgSkipIntro);
dbgFlag("dbNoclip","noclip","Noclip");
dbgFlag("dbInfBatt","infBatt","∞ Battery");
dbgFlag("dbFreeze","freezeDread","Freeze dread");
dbgFlag("dbHud","hud","HUD",()=>{ $("dbgHud").style.display=DBG.hud?"block":"none"; });
dbgFlag("dbBright","fullbright","Fullbright",()=>{ dbgAmb.intensity=DBG.fullbright?1.6:0; });
dbgBtn("dbRaw",()=>{ DBG.raw=!DBG.raw; $("dbRaw").textContent="PS2 FX: "+(DBG.raw?"OFF":"ON"); $("dbRaw").classList.toggle("on",DBG.raw); });
dbgFlag("dbCol","showCol","Colliders",()=>{
  if(DBG.showCol){ colGroup=new THREE.Group();
    for(const c of colliders){ const w=c.maxX-c.minX,d=c.maxZ-c.minZ;
      const m=new THREE.Mesh(new THREE.BoxGeometry(w,1.6,d),new THREE.MeshBasicMaterial({color:c.on?0xff4040:0x606060,wireframe:true}));
      m.position.set((c.minX+c.maxX)/2,.8,(c.minZ+c.maxZ)/2); m.userData.col=c; colGroup.add(m); }
    scene.add(colGroup); }
  else if(colGroup){ scene.remove(colGroup); colGroup=null; } });
$("dbSpd").oninput=e=>{ DBG.speed=+e.target.value; $("dbSpdV").textContent=DBG.speed.toFixed(1); };
$("dbDread").oninput=e=>{ dread=+e.target.value; $("dbDreadV").textContent=dread.toFixed(2); };
dbgBtn("dbBatt",()=>{ battery=100; toast("DEBUG: battery 100%"); });
$("dbgToggle").onclick=()=>{ if(!uiOpen||uiOpen==="debug")toggleDebug(); };
dbgBtn("dbOpen7",()=>{ dbgEnsureRunning(); door8007Open=true; c8007.on=false; ix8007.enabled=false; toast("DEBUG: 8007 opened"); });
dbgBtn("dbSolve",()=>{ dbgEnsureRunning(); solvePuzzle(); toast("DEBUG: puzzle 1 solved"); });
dbgBtn("dbGen",()=>{ dbgEnsureRunning();
  if(!inv.has("key_restock"))give("key_restock","🗝","RESTOCK");
  GS.restockUnlocked=true; GS.generatorOn=true; try{AU.sting();}catch(e){}
  fadeTo(()=>startChase(),400); toast("DEBUG: chase"); });
dbgBtn("dbBoxes",()=>{ dbgEnsureRunning();
  if(!GS.boxPhase){ genSet.visible=false; mossSet.visible=true; mossSet.userData.light.intensity=.55; GS.boxPhase=true; syncRestock(); }
  GS.boxFound={key:true,piece:true,note:true};
  if(!inv.has("key_terrace"))give("key_terrace","🗝","TERRACE");
  if(!inv.has("piece2"))give("piece2","🧩","PIECE #2");
  collectNote("n_boxes"); GS.alley2=true; GS.elev21=true; GS.elevG=true; if(moonSpr)moonSpr.visible=true;
  toast("DEBUG: box room solved"); });
dbgBtn("dbMusic",()=>{ dbgEnsureRunning(); GS.tankFilled=true; GS.nodeStep=4;
  collectNote("n_order1"); collectNote("n_order2"); solveMusicBox(); toast("DEBUG: music box solved"); });
dbgBtn("dbLedge",()=>{ dbgEnsureRunning();
  if(!inv.has("piece3"))give("piece3","🧩","PIECE #3"); afterPiece3(); toast("DEBUG: ledge shown"); });
dbgBtn("dbEndB",()=>{ dbgEnsureRunning(); GS.ending="B"; GS.photoTaken=true;
  ["photo|🖼|THE PHOTO","piece1|🧩|PIECE #1","piece2|🧩|PIECE #2","piece3|🧩|PIECE #3"].forEach(s=>{
    const [id,ic,lbl]=s.split("|"); if(!inv.has(id))give(id,ic,lbl); });
  GS.elevG=true; GS.elev21=true;
  toast("DEBUG: Ending-B setup — place the photo in the 8001 frame"); });
dbgBtn("dbFigure",()=>{ dbgEnsureRunning(); figureShown=true; figure.visible=true;
  figure.position.set(player.x+Math.sin(player.yaw)*-6,0,player.z+Math.cos(player.yaw)*-6);
  figureT=0; try{AU.drone();}catch(e){} toast("DEBUG: Figure spawned"); });
dbgBtn("dbFinish",()=>{ dbgEnsureRunning(); finishSlice(); });
dbgBtn("dbNotes",()=>{ JOURNAL_ORDER.forEach(collectNote); toast("DEBUG: all notes"); });
dbgBtn("dbItems",()=>{ dbgEnsureRunning();
  piece1.visible=false; keyR.visible=false; ixPiece.enabled=false; ixKey.enabled=false;
  if(!inv.has("piece1"))give("piece1","🧩","PIECE #1");
  if(!inv.has("key_restock"))give("key_restock","🗝","RESTOCK");
  checkObjective(); });
root.querySelectorAll("#dbgPanel [data-tpz]").forEach(b=>{ b.onclick=()=>{
  dbgEnsureRunning(); const p=b.dataset.tpz.split(","); const zn=p[0];
  player.seated=false; canStand=true; setZone(zn);
  player.x=+p[1]; player.z=+p[2]; player.yaw=+p[3]; player.pitch=0;
  toast("DEBUG: teleported → "+b.textContent); }; });
let fpsAcc=0,fpsN=0,fpsShow=0;
function dbgHudTick(dt){ if(!DBG.hud)return;
  fpsAcc+=dt; fpsN++; if(fpsAcc>=.5){ fpsShow=Math.round(fpsN/fpsAcc); fpsAcc=0; fpsN=0; }
  $("dbgHud").textContent=
`FPS   ${fpsShow}
POS   ${player.x.toFixed(2)}, ${player.z.toFixed(2)}
YAW   ${player.yaw.toFixed(2)}  PITCH ${player.pitch.toFixed(2)}
DREAD ${dread.toFixed(2)}   BATT ${battery.toFixed(0)}%
FLAGS ${DBG.noclip?"noclip ":""}${DBG.infBatt?"∞batt ":""}${DBG.fullbright?"bright ":""}${DBG.raw?"rawFX ":""}phase:${player.seated?"seated":phoneAnswered?"post-phone":"pre-phone"}
DOORS 8001:${door8001Open?"open":"shut"} 8007:${door8007Open?"open":"shut"}  PUZZLE:${puzzleSolved?"solved":"—"}`;
}

/* ---------------- Main loop ---------------- */
const clock=new THREE.Clock();
let stepAcc=0, bobT=0;
function tick(){
  if(disposed)return;
  requestAnimationFrame(tick);
  const dt=Math.min(.05,clock.getDelta()); const t=clock.elapsedTime;

  pollPad(dt);
  /* door open animation */
  if(door8001Open&&d8001.rotation.y> -1.9)d8001.rotation.y-=dt*2.2;
  if(door8007Open&&d8007.rotation.y> -1.9)d8007.rotation.y-=dt*2.2;

  /* wake sequence: seated */
  if(player.seated){
    player.x=seatPos.x; player.z=seatPos.z;
    camera.position.set(seatPos.x,seatPos.y+Math.sin(t*1.4)*.008,seatPos.z);
    if(keys.KeyE&&running&&canStand){ keys.KeyE=false; standUp(); }
    else if(keys.KeyE&&running&&dreamCanSkip()){ keys.KeyE=false; dreamNext(); }
  } else if(running&&!travelLock&&(!uiOpen||uiOpen==="debug")){
    const run=keys.ShiftLeft||keys.ShiftRight||padRun;
    const sp=(run?CFG.run:CFG.walk)*dt*DBG.speed;
    let mx=0,mz=0;
    if(keys.KeyW){mx-=Math.sin(player.yaw);mz-=Math.cos(player.yaw);}
    if(keys.KeyS){mx+=Math.sin(player.yaw);mz+=Math.cos(player.yaw);}
    if(keys.KeyA){mx-=Math.cos(player.yaw);mz+=Math.sin(player.yaw);}
    if(keys.KeyD){mx+=Math.cos(player.yaw);mz-=Math.sin(player.yaw);}
    if(padMove[1]){mx+=Math.sin(player.yaw)*padMove[1];mz+=Math.cos(player.yaw)*padMove[1];}   // stick or touch: forward is negative Y
    if(padMove[0]){mx+=Math.cos(player.yaw)*padMove[0];mz-=Math.sin(player.yaw)*padMove[0];}
    const len=Math.hypot(mx,mz);
    if(len>0){ mx/=len;mz/=len;
      let nx=player.x+mx*sp, nz=player.z+mz*sp;
      if(!DBG.noclip){ [nx,nz]=collide(nx,nz); [nx,nz]=collide(nx,nz);
        // clamp to current zone bounds
        const B=ZONES[curZone].bounds;
        nx=Math.max(B[0],Math.min(B[1],nx)); nz=Math.max(B[2],Math.min(B[3],nz));
      } else { const B=ZONES[curZone].bounds; nx=Math.max(B[0]-3,Math.min(B[1]+3,nx)); nz=Math.max(B[2]-3,Math.min(B[3]+3,nz)); }
      const moved=Math.hypot(nx-player.x,nz-player.z);
      player.x=nx; player.z=nz;
      stepAcc+=moved; bobT+=moved*3.2;
      if(stepAcc>(run?.72:.62)){ stepAcc=0;
        const g=ZONES[curZone].ground; const onStair=g&&Math.abs((g(player.x,player.z)||0)-player.floorY)>.02;
        onStair?AU.stepStair():AU.step(run); }
    }
    const gy=(ZONES[curZone].ground?ZONES[curZone].ground(player.x,player.z):0)||0;
    player.floorY += (gy-player.floorY)*Math.min(1,dt*18);
    camera.position.set(player.x,player.floorY+CFG.eye+Math.sin(bobT)*.028,player.z);
  }
  camera.rotation.y=player.yaw; camera.rotation.x=player.pitch;

  /* torch follows camera */
  torch.position.copy(camera.position);
  const dir=new THREE.Vector3(0,0,-1).applyEuler(camera.rotation);
  torchTarget.position.copy(camera.position).add(dir.multiplyScalar(6));
  if(torchOn){ if(DBG.infBatt)battery=100; battery=Math.max(0,battery-CFG.torch.drain*(running&&!uiOpen?dt:0));
    let it=CFG.torch.intensity;
    if(battery<18)it*= .6+.4*Math.random(); // dying flicker
    if(battery<=0){torchOn=false;say("THOMAS","There it goes.");}
    torch.intensity=it;
  } else { torch.intensity=Math.max(0,torch.intensity-dt*8);
    battery=Math.min(100,battery+CFG.torch.recharge*(running&&!uiOpen?dt:0)); }  // recharges while off
  $("battFill").style.width=battery+"%";
  $("battFill").style.background = torchOn ? (battery<18?"#c86a4a":"var(--hud)") : "#6a8a6a";

  /* corridor flicker fluorescent */
  for(const f of flickers){ const on=Math.random()>.12? (Math.sin(t*23)+Math.sin(t*7.7)>-.8):false;
    f.userData.light.intensity=on?.7:.06; f.userData.tube.material.color.setHex(on?0xb8c8b0:0x2a2e28); }
  /* living lamp subtle breathing */
  if(lamp1.userData.light)lamp1.userData.light.intensity=.95+Math.sin(t*2.1)*.05;

  /* Figure behavior: glimpsed, then flees/vanishes (waking floors only) */
  if(figure.visible){ figure.lookAt(player.x,figure.position.y,player.z);
    figure.position.y=Math.sin(t*2)*.02;
    figure.userData.arms?.forEach((arm,i)=>arm.rotation.x=Math.sin(t*2+i*Math.PI)*.07);
    if(curZone==="floor8"&&!GS.chase){ figureT+=dt;
      const dist=Math.hypot(player.x-figure.position.x,player.z-figure.position.z);
      if(figureT>7||dist<5){ figure.visible=false; AU.burst(.3,120,.3,1); dread=Math.min(1,dread+.3);
        const sighting=speech;
        afterSpeech(()=>{
          if(curZone!=="floor8"||speech!==sighting)return;
          say(null,"Gone. The corridor keeps the shape of her for a second, the way a bell keeps a note.");
        },0);
      } } }

  /* dread decay & tie into post + fog */
  if(!DBG.freezeDread)dread=Math.max(0,dread-dt*.05);
  if(DBG.open){ $("dbDread").value=dread; $("dbDreadV").textContent=dread.toFixed(2); }
  dbgHudTick(dt);
  if(running&&!uiOpen&&!travelLock)fullGameTick(dt,t);
  cloudLayers.forEach(c=>c.rotation.z=Math.sin(t*.008)*.03);
  if(running&&!uiOpen)rainRipples.forEach(r=>{const phase=(t*.65+r.userData.phase)%1;r.scale.setScalar(.3+phase*2.5);r.material.opacity=(1-phase)*.16;});
  if(musicBox?.userData.drum&&GS.musicSolved)musicBox.userData.drum.rotation.x+=dt*.8;
  postMat.uniforms.dread.value=dread;
  postMat.uniforms.time.value=t;
  scene.fog.far=baseFogFar-dread*4; // tighten fog as dread rises (per lighting revision)

  /* interaction raycast */
  let hit=null;
  if(running&&!uiOpen&&!player.seated&&!travelLock&&!phoneTalking)hit=pickInteract();
  if(hit&&!player.seated){ $("prompt").style.opacity=1; $("promptText").textContent=hit.prompt;
    if(keys.KeyE){ keys.KeyE=false; hit.fn(); } }
  else $("prompt").style.opacity= player.seated&&running&&(canStand||dreamCanSkip())?1:0;
  if(player.seated&&running&&(canStand||dreamCanSkip()))$("promptText").textContent=canStand?"Stand":"Go on";

  if(endingFilm){
    const film=(performance.now()-endingFilmStart)/1000;
    endingWindows.forEach((w,i)=>w.material.color.setRGB(.22+.23*Math.abs(Math.sin(film*3+i)),.27+.22*Math.abs(Math.sin(film*3+i)),.3+.2*Math.abs(Math.sin(film*3+i))));
    postMat.uniforms.dread.value=film<3?.6:.08;
  }
  /* render: scene → RT → post (or raw if debug) */
  if(DBG.raw){ renderer.setRenderTarget(null); renderer.render(scene,camera); }
  else { renderer.setRenderTarget(rt); renderer.render(scene,camera);
    renderer.setRenderTarget(null); renderer.render(postScene,postCam); }
}
/* ============================================================
   SAVE / LOAD — IndexedDB, 3 manual slots + 1 autosave slot
   ============================================================ */
const SAVE_DB="noirTransitSaves", SAVE_STORE="saves", SAVE_VER=1;
function idbOpen(){ return new Promise((res,rej)=>{
  const rq=indexedDB.open(SAVE_DB,SAVE_VER);
  rq.onupgradeneeded=()=>{ if(!rq.result.objectStoreNames.contains(SAVE_STORE))rq.result.createObjectStore(SAVE_STORE,{keyPath:"slot"}); };
  rq.onsuccess=()=>{ if(disposed){rq.result.close();rej(new Error("Game unmounted"));return;} databases.add(rq.result);res(rq.result); }; rq.onerror=()=>rej(rq.error); }); }
async function idbPut(rec){ try{ const db=await idbOpen(); return await new Promise((res,rej)=>{
  const tx=db.transaction(SAVE_STORE,"readwrite"); tx.objectStore(SAVE_STORE).put(rec);
  tx.oncomplete=()=>res(true); tx.onerror=()=>rej(tx.error); }); }catch(e){ console.warn("save failed",e); return false; } }
async function idbGet(slot){ try{ const db=await idbOpen(); return await new Promise((res,rej)=>{
  const tx=db.transaction(SAVE_STORE,"readonly"); const rq=tx.objectStore(SAVE_STORE).get(slot);
  rq.onsuccess=()=>res(rq.result||null); rq.onerror=()=>rej(rq.error); }); }catch(e){ return null; } }
async function idbGetAll(){ try{ const db=await idbOpen(); return await new Promise((res,rej)=>{
  const tx=db.transaction(SAVE_STORE,"readonly"); const rq=tx.objectStore(SAVE_STORE).getAll();
  rq.onsuccess=()=>res(rq.result||[]); rq.onerror=()=>rej(rq.error); }); }catch(e){ return []; } }
async function idbDelete(slot){ try{ const db=await idbOpen(); return await new Promise((res,rej)=>{
  const tx=db.transaction(SAVE_STORE,"readwrite"); tx.objectStore(SAVE_STORE).delete(slot);
  tx.oncomplete=()=>res(true); tx.onerror=()=>rej(tx.error); }); }catch(e){ return false; } }

const ZONE_LABEL={arrival:"The Last Train",street:"Haldane Court — Street",dream1:"A Dream",floor8:"8th Floor",
  lobbyG:"Ground Floor Lobby",alley:"The Back Alley",restock:"The Restock Room",dream2:"A Dream",
  floor21:"21st Floor",terrace:"The Terrace",metro:"The Platform"};

function thumbnail(){ try{
    const src=$("c"); const t=document.createElement("canvas"); t.width=160; t.height=120;
    t.getContext("2d").drawImage(src,0,0,160,120); return t.toDataURL("image/jpeg",.55);
  }catch(e){ return null; } }

/* gather everything needed to resume — zone, transform, progress flags, inventory, journal */
function captureState(){
  return { t:Date.now(), elapsed:performance.now()-startTime,
    zoneLabel:ZONE_LABEL[curZone]||curZone, objective:$("objText")?$("objText").innerHTML:"",
    thumb:thumbnail(),
    GS:JSON.parse(JSON.stringify(GS)), inv:[...inv], invMeta:JSON.parse(JSON.stringify(invMeta)), collected:[...collected],
    player:{x:player.x,z:player.z,yaw:player.yaw,floorY:player.floorY,seated:player.seated}, canStand,
    crateOpened:crates.map(c=>!!c.userData.opened),
    curZone, torchOn, battery, dread,
    door8001Open, door8007Open, phoneAnswered, puzzleSolved, figureShown,
    dialed, locked:!!locked, note8004Given:!!note8004Given, figureBoarded:!!figureBoarded };
}

/* rebuild the running-game variables from a saved record, then re-derive every visual */
function applyState(s){
  clearTimeline(); travelLock=false; uiOpen=null; endingFilm=false; if(endingCar)endingCar.visible=false;
  recordings.stopAll(); loops.clear(); speech=null; subTimer=null;
  phoneTalking=false; dreamSteps=null; dreamTimer=null;
  $("subtitle").innerHTML="";
  for(const id of ["noteOverlay","dialOverlay","journalOverlay","elevOverlay","choiceOverlay","pauseOverlay"])$(id).classList.remove("show");
  $("title").style.display="none"; $("fader").style.opacity=0; $("endScreen").style.display="none";
  for(const k in keys)keys[k]=false;
  setZone(s.curZone);
  player.x=s.player.x; player.z=s.player.z; player.yaw=s.player.yaw; player.pitch=0;
  player.floorY=s.player.floorY||0; player.seated=!!s.player.seated; if(player.seated)seatPos={x:s.player.x,y:1.05,z:s.player.z}; canStand=(s.canStand!==false);
  Object.assign(GS,JSON.parse(JSON.stringify(INITIAL_GS)),s.GS);
  crates.forEach((cr,i)=>cr.userData.opened=!!s.crateOpened?.[i]);
  inv.clear(); (s.inv||[]).forEach(id=>inv.add(id)); Object.assign(invMeta,s.invMeta||{}); renderInv();
  collected.clear(); (s.collected||[]).forEach(id=>collected.add(id)); renderJournal();
  torchOn=!!s.torchOn; battery=(s.battery??100); dread=s.dread||0;
  door8001Open=!!s.door8001Open; door8007Open=!!s.door8007Open; phoneAnswered=!!s.phoneAnswered;
  ringing=false; try{AU.ringStop();}catch(e){}
  puzzleSolved=!!s.puzzleSolved; figureShown=!!s.figureShown; dialed=s.dialed||""; locked=document.pointerLockElement===$("c"); lookReadyAt=performance.now()+180;
  note8004Given=!!s.note8004Given; figureBoarded=!!s.figureBoarded;
  startTime=performance.now()-(s.elapsed||0);
  syncPropsToState();
  setObjective(s.objective||"");
  toast("Loaded — "+(s.zoneLabel||s.curZone));
}

/* one-time trigger effects (door creaks, item drops, box-room swap...) are idempotent by flag,
   so a loaded game just re-derives current visual truth from GS + inventory instead of replaying them */
function syncPropsToState(){
  c8001.on=!door8001Open; c8007.on=!door8007Open; ix8007.enabled=!door8007Open;
  d8001.rotation.y=door8001Open?-1.9:0; d8007.rotation.y=door8007Open?-1.9:0;
  note8004Mesh.visible=note8004Given; note8004Mesh.position.x=note8004Given?7.05:7.4;
  zoneGroups.floor8.children.filter(o=>o.userData.noteDoor).forEach(o=>o.position.x=o.userData.homeX-(note8004Given?.35:0));
  const has1=inv.has("piece1")||GS.safeKey;
  piece1.visible=puzzleSolved&&!has1; ixPiece.enabled=piece1.visible;
  keyR.visible=puzzleSolved&&!inv.has("key_restock"); ixKey.enabled=keyR.visible;
  syncRestock();
  crates.forEach(cr=>{
    const found=cr.userData.reward&&GS.boxFound[cr.userData.reward];
    cr.userData.opened=!!(cr.userData.opened||found);
    cr.userData.lid.position.set(0,cr.userData.opened?.2:.575,cr.userData.opened?-.5:0);
    cr.userData.lid.rotation.x=cr.userData.opened?-1.2:0;
  });
  syncCrateIx();
  genProp.userData.lever.rotation.z=GS.generatorOn?-.5:0;
  tankWater.position.y=GS.tankFilled?2.75:1.35;
  const fl=nodes.find(n=>n.userData.float); fl.position.y=GS.tankFilled?2.87:1.42;
  nodes.forEach(n=>n.children[0].material.emissive.setHex(NODE_ORDER.slice(0,GS.nodeStep).includes(n.userData.idx)?0x6a5a20:0x2a2210));
  GS.piece3=!!(GS.piece3||inv.has("piece3")||GS.safeKey);
  const musicDone=GS.musicSolved||GS.nodeStep>=4||GS.piece3;
  piece3Mesh.visible=!!musicDone&&!GS.piece3; piece3Mesh.userData.ix3.enabled=piece3Mesh.visible;
  note3Mesh.visible=!!musicDone; note3Mesh.userData.ixn3.enabled=!!musicDone;
  ledgeSpot.visible=!!GS.ledgeOn; ledgeSpot.userData.ix.enabled=!!GS.ledgeOn;
  terrPhotoMesh.visible=!GS.photoTaken; terrPhotoMesh.userData.ix.enabled=!GS.photoTaken;
  moonSpr.visible=!!GS.alley2;
  safeProp.userData.door.rotation.y=GS.safeOpen?1.6:0; safeProp.userData.door.position.x=GS.safeOpen?-.28:0;
  hangFrame(!!GS.piece4);
  frameDown.children[1].material.map=GS.piece4?TEX.photo:TEX.noteSmall; frameDown.children[1].material.needsUpdate=true;
  figure.visible=false; trainGrp.position.x=figureBoarded?814:842; trainGrp.userData.arriving=figureBoarded;
  boardDoor.visible=figureBoarded; boardDoor.userData.ix.enabled=figureBoarded;
  if(!phoneAnswered&&curZone==="floor8"){ringing=true; AU.ringStart();}
  // Recover old saves made between a flag change and its delayed reward.
  if(GS.piece4&&!GS.safeKey&&[1,2,3,4].every(n=>inv.has("piece"+n)))assembleKey();
  if(GS.safeOpen){GS.metroOpen=true; collectNote("n_letter");}
  if(GS.generatorOn&&!GS.boxPhase){GS.generatorOn=false; genProp.userData.lever.rotation.z=0;}
  syncAmbience();
}

/* shared bring-up: fade the title out, unlock the fader, start the clock, lock the pointer */
function enterPlayMode(){
  AU.init(); if(AU.ctx&&AU.ctx.resume)AU.ctx.resume(); $("title").style.opacity=0; later(()=>$("title").style.display="none",1400);
  running=true; startTime=performance.now();
  later(()=>{ $("fader").style.opacity=0; },300);
  requestLock();
}

async function doSave(slot){
  if(travelLock||GS.chase||curZone==="dream1"||curZone==="dream2"){toast("No saving inside a dream. The autosave from just before it is kept.");return;}
  const s=captureState(); s.slot=slot;
  const ok=await idbPut(s);
  if(disposed)return;
  toast(ok?("Saved — slot "+slot):"Save failed — this browser may be blocking local storage");
  if(ok)renderPauseSlots();
}
async function doLoad(slot){
  const s=await idbGet(slot);
  if(disposed)return;
  if(!s){ toast("Nothing saved there."); return; }
  const wasTitle=$("title").style.display!=="none";
  closePause();
  if(wasTitle) enterPlayMode();
  applyState(s);
  relock();
}
async function doDelete(slot){ await idbDelete(slot); if(!disposed)renderPauseSlots(); }

/* fired at every zone transition — skipped during scripted/dream sequences so a resume never
   lands mid-cutscene */
function autosaveCheckpoint(){
  if(!running||GS.chase||curZone==="dream1"||curZone==="dream2"||uiOpen)return;
  const s=captureState(); s.slot="auto"; idbPut(s);
}

function fmtElapsed(ms){ const m=Math.floor(ms/60000), sec=Math.floor((ms%60000)/1000); return m+":"+(sec<10?"0":"")+sec; }
function fmtDate(t){ const d=new Date(t); return d.toLocaleDateString(undefined,{month:"short",day:"numeric"})+" "+d.toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"}); }

function slotCardHTML(rec,slot,isAuto){
  const label=isAuto?"AUTOSAVE":("SLOT "+slot);
  const canSave=!isAuto&&!pauseFromTitle;
  if(!rec) return `<div class="saveSlot empty">${isAuto?"NO AUTOSAVE YET":"EMPTY — "+label}${!canSave?"":`<div class="saveBtns" style="margin-top:10px"><button data-act="save" data-slot="${slot}">SAVE HERE</button></div>`}</div>`;
  return `<div class="saveSlot">
    <img class="saveThumb" src="${rec.thumb||""}">
    <div class="saveMeta"><b>${label} · ${rec.zoneLabel||rec.curZone}</b><br>${fmtDate(rec.t)} · ${fmtElapsed(rec.elapsed||0)} played</div>
    <div class="saveBtns">
      <button data-act="load" data-slot="${slot}">LOAD</button>
      ${!canSave?"":`<button data-act="save" data-slot="${slot}">OVERWRITE</button>`}
      <button data-act="del" data-slot="${slot}" class="danger">DELETE</button>
    </div></div>`;
}
async function renderPauseSlots(){
  const all=await idbGetAll(); if(disposed)return; const bySlot={}; all.forEach(r=>bySlot[r.slot]=r);
  $("slotsGrid").innerHTML=slotCardHTML(bySlot["auto"],"auto",true)+[1,2,3].map(n=>slotCardHTML(bySlot[n],n,false)).join("");
  root.querySelectorAll("#pauseOverlay [data-act]").forEach(b=>{
    b.onclick=()=>{ const slot=b.dataset.slot==="auto"?"auto":+b.dataset.slot;
      if(b.dataset.act==="save")doSave(slot);
      else if(b.dataset.act==="load")doLoad(slot);
      else if(b.dataset.act==="del")doDelete(slot); }; });
}
let pauseFromTitle=false;
function openPause(fromTitle){
  pauseFromTitle=fromTitle;
  uiOpen="pause"; document.exitPointerLock?.();
  if(!fromTitle&&AU.ctx&&AU.ctx.suspend)AU.ctx.suspend();
  $("pauseTitle").textContent=fromTitle?"LOAD GAME":"PAUSED";
  $("pauseResume").style.display=fromTitle?"none":"block";
  $("pauseBack").textContent=fromTitle?"CANCEL":"BACK TO TITLE";
  $("pauseBack").dataset.arm="";
  renderPauseSlots(); renderBinds();
  $("pauseOverlay").classList.add("show");
}
function closePause(){ $("pauseOverlay").classList.remove("show"); if(uiOpen==="pause")uiOpen=null; if(AU.ctx&&AU.ctx.resume)AU.ctx.resume(); }
$("journalClose").onclick=closeJournal;
/* ---- settings: every control writes SET, applies it, and saves it ---- */
function applySettings(){
  postMat.uniforms.brightness.value=SET.brightness; postMat.uniforms.grain.value=SET.grain?1:0;
  if(CFG.RH!==SET.detail){ CFG.RH=SET.detail; onResize(); }
  if(AU.out){ AU.out.gain.value=SET.vol; AU.master.gain.value=SET.volSfx; AU.amb.gain.value=SET.volAmb; AU.voice.gain.value=SET.volVoice; AU.music.gain.value=SET.volMusic; }
  const sub=$("subtitle"); if(sub&&sub.style){ sub.style.fontSize={s:"14px",l:"22px"}[SET.subSize]||""; sub.style.background=SET.subBack?"rgba(0,0,0,.8)":""; sub.style.padding=SET.subBack?"6px 14px":""; }
  for(const [id,key] of SETTING_INPUTS){ const el=$(id); if(!el)continue; if(typeof SET[key]==="boolean")el.checked=SET[key]; else el.value=SET[key]; }
}
const SETTING_INPUTS=[["brightnessSetting","brightness"],["grainSetting","grain"],["detailSetting","detail"],["volumeSetting","vol"],["voiceVolSetting","volVoice"],["sfxVolSetting","volSfx"],["ambVolSetting","volAmb"],["musicVolSetting","volMusic"],["subSizeSetting","subSize"],["subBackSetting","subBack"]];
for(const [id,key] of SETTING_INPUTS){ const el=$(id); if(!el)continue;
  const read=e=>{ const t=e.target; SET[key]=typeof SET[key]==="boolean"?!!t.checked:typeof SET[key]==="number"?Number(t.value):t.value; applySettings(); saveSettings(); };
  el.oninput=read; el.onchange=read; }
const BIND_LABEL={fwd:"Forward",back:"Back",left:"Left",right:"Right",run:"Run",use:"Interact",torch:"Torch",journal:"Journal",hint:"Hint"};
function renderBinds(){ const L=$("bindList"); if(!L)return;
  const bs="background:#141a20;border:1px solid #3a4450;color:#c8d0d8;padding:5px 8px;margin:3px;cursor:pointer;font:11px 'Courier New';letter-spacing:1px";
  L.innerHTML=Object.keys(BIND_LABEL).map(a=>'<button data-bind="'+a+'" style="'+bs+'">'+BIND_LABEL[a]+': <b style="color:#e8b060">'+(rebinding===a?"press a key…":String(SET.binds[a]).replace(/^Key|^Digit/,""))+'</b></button>').join("")
    +'<button data-bind="__reset" style="'+bs+'">Reset keys</button>';
  root.querySelectorAll("#bindList [data-bind]").forEach(b=>{ b.onclick=()=>{
    if(b.dataset.bind==="__reset"){ SET.binds={...DEFAULT_BINDS}; rebinding=null; saveSettings(); } else rebinding=b.dataset.bind;
    renderBinds(); }; }); }
/* saves leave the browser as one JSON file, and come back the same way */
if($("exportSaves"))$("exportSaves").onclick=async()=>{ const all=await idbGetAll(); if(disposed)return;
  const blob=new win.Blob([JSON.stringify({game:"noir-transit",version:1,saves:all})],{type:"application/json"});
  const a=document.createElement("a"); a.href=win.URL.createObjectURL(blob); a.download="noir-transit-saves.json"; a.click();
  later(()=>win.URL.revokeObjectURL(a.href),4000); toast(all.length?"Saves exported":"No saves to export yet"); };
if($("importSaves"))$("importSaves").onclick=()=>$("importFile").click();
if($("importFile"))$("importFile").onchange=async e=>{ const f=e.target.files&&e.target.files[0]; if(!f)return;
  try{ const j=JSON.parse(await f.text()); if(j.game!=="noir-transit"||!Array.isArray(j.saves))throw new Error("format");
    for(const s of j.saves)if(s&&s.slot!=null)await idbPut(s);
    if(disposed)return; toast("Saves imported"); renderPauseSlots(); $("continueBtn").classList.remove("hide"); }
  catch{ toast("That file is not a NOIR save export."); }
  e.target.value=""; };
/* first run: set brightness against three reference patches before the game starts */
function openCalib(done){ const o=$("calibOverlay"), sl=$("calibSlider"); o.classList.add("show"); sl.value=SET.brightness;
  const paint=()=>{ const b=Number(sl.value); [["calibA",7],["calibB",16],["calibC",36]].forEach(([id,v])=>{ const c=Math.min(255,Math.round(v*b)); $(id).style.background="rgb("+c+","+c+","+c+")"; }); };
  sl.oninput=()=>{ SET.brightness=Number(sl.value); paint(); applySettings(); }; paint();
  $("calibDone").onclick=()=>{ SET.calibrated=true; saveSettings(); o.classList.remove("show"); done(); }; }
applySettings();
$("pauseResume").onclick=()=>{ closePause(); relock(); };
$("pauseBack").onclick=()=>{
  if(pauseFromTitle){ closePause(); uiOpen=null; return; }
  if($("pauseBack").dataset.arm){ location.reload(); return; }
  $("pauseBack").dataset.arm="1"; $("pauseBack").textContent="CONFIRM — QUIT?";
  later(()=>{ $("pauseBack").dataset.arm=""; $("pauseBack").textContent="BACK TO TITLE"; },3000); };
$("menuToggle").onclick=()=>{ if(!uiOpen&&running)openPause(false); };
$("continueBtn").onclick=()=>openPause(true);
idbGetAll().then(all=>{ if(disposed)return; if(all.length)$("continueBtn").classList.remove("hide"); });

/* ── landing front page: PLAY reveals the title screen ── */
{ const dismiss=()=>{ $("landing").classList.add("gone"); beginGame(); };
  $("ldPlay1").onclick=dismiss; $("ldPlay2").onclick=dismiss;
  $("ldMore").onclick=()=>$("ldFile").scrollIntoView({behavior:"smooth"});
  $("ldContinue").onclick=()=>{ $("landing").classList.add("gone"); openPause(true); };
  idbGetAll().then(all=>{ if(disposed)return; if(all.length)$("ldContinue").style.display="inline-block"; }); }


$("dbgToggle").style.display=new URLSearchParams(location.search).has("debug")?"block":"none";
tick();

/* first knock objective hint */
later(()=>{},0);

$("noteClose").onclick=closeNote;
$("restartGame").onclick=()=>location.reload();
// Resource cleanup is safe during Strict Mode effect replay and Fast Refresh.
return dispose;

  } catch(error) { dispose(); throw error; }
}
