import { createRecordedAudio, lineId, speakerKey } from "./recordedAudio.cjs";

/** Imperative Three.js scene mounted by React. Each mount owns all resources. */
/** opts.base: the site's base path ("" at a domain root, "/Noir-Transit" on a GitHub Pages project site); every file URL is prefixed with it. */
export function createGame(root, THREE, opts={}) {
  const BASE=opts.base||"";
  const document=root.ownerDocument;
  const win=document.defaultView;
  const touchDevice=win.matchMedia?.("(hover: none) and (pointer: coarse)")??{matches:false};
  let disposed=false, rendererResource=null, targetResource=null, audioResource=null;
  const recordings=createRecordedAudio(BASE,win,()=>audioResource?.ctx,(path,voice)=>{
    const a=audioResource; if(!a)return null;
    if(voice)return a[voice];
    return /\/(rain|wind|station|train|tenants|genHum|siren)\.mp3$/.test(path)?a.amb:a.master;
  });
  const renderScenes=[], timeouts=new Set(), intervals=new Set(), frames=new Set(), databases=new Set(), listeners=[];
  function listen(target,type,handler,options){ target.addEventListener(type,handler,options); listeners.push(()=>target.removeEventListener(type,handler,options)); }
  const addEventListener=(type,handler,options)=>listen(win,type,handler,options);
  function setTimeout(fn,ms){if(disposed)return 0;const id=win.setTimeout(()=>{timeouts.delete(id);if(!disposed)fn();},ms);timeouts.add(id);return id;}
  function clearTimeout(id){win.clearTimeout(id);timeouts.delete(id);}
  function setInterval(fn,ms){if(disposed)return 0;const id=win.setInterval(()=>{if(!disposed)fn();},ms);intervals.add(id);return id;}
  function clearInterval(id){win.clearInterval(id);intervals.delete(id);}
  function requestAnimationFrame(fn){if(disposed)return 0;const id=win.requestAnimationFrame(t=>{frames.delete(id);if(!disposed)fn(t);});frames.add(id);return id;}
  function requestLock(){
    const canvas=root.querySelector('#c');
    if(disposed||!canvas||touchDevice.matches||root.classList?.contains?.("touch-input"))return;
    try{canvas.requestPointerLock?.()?.catch?.(()=>{});}catch{}
  }
  function dispose(){
    if(disposed)return; disposed=true;
    timeouts.forEach(id=>win.clearTimeout(id)); intervals.forEach(id=>win.clearInterval(id)); frames.forEach(id=>win.cancelAnimationFrame(id));
    listeners.forEach(remove=>remove()); databases.forEach(db=>db.close());
    if(document.pointerLockElement===root.querySelector('#c'))document.exitPointerLock?.();
    root.classList?.remove("cine");
    root.querySelector("#cineSkip")?.remove();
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
const SET={brightness:1,grain:true,detail:240,vol:.8,volVoice:1,volSfx:1,volAmb:1,volMusic:.6,dialogue:true,narration:true,calibrated:false,binds:{...DEFAULT_BINDS}};
let storageOK=false;
try{ storageOK=!!win.localStorage; const saved=JSON.parse(win.localStorage.getItem(SETTINGS_KEY)||"null");
  if(saved)Object.assign(SET,saved,{binds:{...DEFAULT_BINDS,...(saved.binds||{})}}); }catch{}
function saveSettings(){ try{ win.localStorage.setItem(SETTINGS_KEY,JSON.stringify(SET)); }catch{} }
/* The engine reads the default key codes everywhere; a rebound key is translated to its action's default code,
   and a default code whose action now lives on another key does nothing. */
function keyName(action){return String(SET.binds[action]).replace(/^Key|^Digit/,"").toUpperCase();}
function syncControlLabels(){
  const prompt=root.querySelector("#prompt kbd"),batteryLabel=root.querySelector("#battery .lbl");
  if(prompt)prompt.textContent=keyName("use");
  if(batteryLabel)batteryLabel.textContent=touchDevice.matches?"TORCH":"FLASHLIGHT · "+keyName("torch");
  $("journalHint").textContent=keyName("journal")+" · JOURNAL";
  if($("cineSkip"))$("cineSkip").textContent=touchDevice.matches?"SKIP":keyName("use")+" · SKIP";
}
function canonKey(code){
  for(const a in SET.binds)if(SET.binds[a]===code)return DEFAULT_BINDS[a];
  for(const a in DEFAULT_BINDS)if(DEFAULT_BINDS[a]===code)return null;
  return code;
}

/* ---------------- Audio (procedural Web Audio) ---------------- */
const AU=audioResource={ctx:null,master:null,ringTimer:null,chaseN:null,out:null,amb:null,voice:null,dialogue:null,narration:null,music:null,
  /* Effects, ambience, voice and music share the master output. Dialogue and narration have their own switches. */
  init(){ if(this.ctx)return; const C=window.AudioContext||window.webkitAudioContext; this.ctx=new C();
    this.out=this.ctx.createGain(); this.out.gain.value=SET.vol; this.out.connect(this.ctx.destination);
    const bus=v=>{ const g=this.ctx.createGain(); g.gain.value=v; g.connect(this.out); return g; };
    this.master=bus(SET.volSfx); this.amb=bus(SET.volAmb); this.voice=bus(SET.volVoice); this.music=bus(SET.volMusic);
    for(const key of ["dialogue","narration"]){
      const channel=this[key]=this.ctx.createGain();
      channel.gain.value=Number(SET[key]); channel.connect(this.voice);
    }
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
  setLoop("station",(curZone==="arrival"&&!ride.active)||(curZone==="metro"&&!endingFilm));
  setLoop("tenants",curZone==="floor21");
  setLoop("siren",curZone==="alley"&&GS.alley2);
  setLoop("genHum",curZone==="restock"&&GS.generatorOn&&!GS.boxPhase);
  setLoop("train",endingFilm||ride.active);
}

/* ---------------- Procedural textures (ps2ify: 256², nearest) ---------------- */
function tex(draw,size=256,height=size){
  const c=document.createElement("canvas"); c.width=size; c.height=height;
  const g=c.getContext("2d"); draw(g,size);
  const t=new THREE.CanvasTexture(c);
  t.magFilter=THREE.NearestFilter; t.minFilter=THREE.NearestFilter;
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.anisotropy=1;
  return t;
}
function routeSign(text,width,height,ink,back){
  const texture=tex((g,w)=>{
    const h=g.canvas.height;
    g.fillStyle=back; g.fillRect(0,0,w,h);
    g.strokeStyle=ink; g.lineWidth=4; g.strokeRect(4,4,w-8,h-8);
    g.font="bold "+Math.round(h*.72)+"px sans-serif";
    g.textAlign="center"; g.textBaseline="middle"; g.fillStyle=ink;
    g.fillText(text,w/2,h*.53,w-24);
  },256,Math.round(256*height/width));
  texture.wrapS=texture.wrapT=THREE.ClampToEdgeWrapping;
  texture.minFilter=THREE.LinearFilter; texture.magFilter=THREE.LinearFilter;
  return new THREE.Mesh(new THREE.PlaneGeometry(width,height),new THREE.MeshBasicMaterial({map:texture}));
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

// Repaint the same canvas so tiled clones retain their independent UV transforms.
function paintArt(texture,file,lift=false){
  if(!win.Image||!texture?.image?.getContext)return;
  const art=new win.Image();
  art.onload=()=>{
    if(disposed)return;
    const canvas=texture.image, ctx=canvas.getContext("2d");
    ctx.drawImage(art,0,0,canvas.width,canvas.height);
    if(lift){
      ctx.globalCompositeOperation="lighter";
      ctx.fillStyle="rgb(37,44,53)";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.globalCompositeOperation="source-over";
    }
    texture.needsUpdate=true;
    scene.traverse(object=>{
      for(const material of Array.isArray(object.material)?object.material:[object.material]){
        if(material?.map?.image===canvas)material.map.needsUpdate=true;
      }
    });
  };
  art.src=BASE+"/art/"+file;
}

/* ---------------- Three.js scene ---------------- */
const renderer=rendererResource=new THREE.WebGLRenderer({canvas:$("c"),antialias:false,preserveDrawingBuffer:true});
renderer.setPixelRatio(1);
const scene=new THREE.Scene(); renderScenes.push(scene);
scene.background=new THREE.Color(0x07070c);
scene.fog=new THREE.Fog(0x07070c,CFG.fogNear,CFG.fogFar);
const camera=new THREE.PerspectiveCamera(72,4/3,0.05,320);

/* ============ ZONE SYSTEM (full game) ============
   Environments live in separate groups at big world offsets; only the
   current zone's group is visible; colliders/interactables are zone-tagged. */
const ZONES={
  arrival: {ox:900,oz:0, bounds:[898.6,921.4,1.2,7.2], fog:[0x090b10,3,22], bg:0x090b10, rain:false},
  street:  {ox:-100,oz:0, bounds:[-101.7,-83.6,-1.7,29.7], fog:[0x0c0e16,7,62], bg:0x0a0c12, rain:true},
  dream1:  {ox: 100,oz:0, bounds:[ 98.4,101.6,-.6,23.6],   fog:[0x54565a,4,30], bg:0x54565a, rain:false},
  floor8:  {ox:   0,oz:0, bounds:[ .35,23.65,.35,12.85],    fog:[0x07070c,CFG.fogNear,CFG.fogFar], bg:0x07070c, rain:false},
  lobbyG:  {ox: 200,oz:0, bounds:[200.35,209.65,.35,5.65], fog:[0x07070c,3,24], bg:0x07070c, rain:false},
  alley:   {ox: 300,oz:0, bounds:[300.35,321.65,-3.65,5.65], fog:[0x0b0d14,5,44], bg:0x090b10, rain:true},
  restock: {ox: 400,oz:0, bounds:[400.35,409.65,.35,7.65], fog:[0x0a0908,2.5,18], bg:0x0a0908, rain:false},
  dream2:  {ox: 500,oz:0, bounds:[500.4,503.6,.4,45.6],    fog:[0x1a1c1e,4,30], bg:0x1a1c1e, rain:false},
  floor21: {ox: 600,oz:0, bounds:[600.35,617.65,.35,5.65], fog:[0x07070c,3,24], bg:0x07070c, rain:false},
  terrace: {ox: 700,oz:0, bounds:[700.4,723.6,.4,17.6],    fog:[0x05070c,4,32], bg:0x05070c, rain:true},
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
  if(curZone!==name){phoneTalking=false; lastLine="";}
  if(curZone==="dream1"&&name!=="dream1"){
    camera.rotation.z=0;
    root.classList?.remove("dream-film");
    figure.rotation.set(0,0,0);
  }
  curZone=name;
  figureGlow.intensity=name==="dream2"?1.1:0;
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
  const width=root.clientWidth||innerWidth, height=root.clientHeight||innerHeight;
  const aspect=width/Math.max(1,height);
  camera.fov=aspect<1?88:72;
  camera.aspect=aspect; camera.updateProjectionMatrix();
  const scale=touchDevice.matches?Math.min(1,800/Math.max(width,height)):1;
  // Keep the selected detail on the short axis when a phone rotates.
  const renderHeight=aspect<1?Math.min(Math.round(height*scale),Math.round(CFG.RH/Math.max(aspect,.01))):CFG.RH;
  CFG.RW=Math.max(1,Math.round(renderHeight*aspect)); rt.setSize(CFG.RW,renderHeight);
  postMat.uniforms.res.value.set(CFG.RW,renderHeight);
  renderer.setSize(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)),false);
}
addEventListener("resize",onResize); onResize();

/* ---------------- Materials with texel density ---------------- */
function boundApartmentLights(shader){
  shader.uniforms.noirCameraWorld={value:camera.matrixWorld};
  shader.vertexShader=shader.vertexShader
    .replace("#include <common>","#include <common>\nvarying vec2 noirRoomPosition;")
    .replace("#include <project_vertex>","#include <project_vertex>\nnoirRoomPosition = (modelMatrix * vec4(transformed, 1.0)).xz;");
  shader.fragmentShader=shader.fragmentShader
    .replace("#include <common>",`#include <common>
      varying vec2 noirRoomPosition;
      uniform mat4 noirCameraWorld;
      int noirRoom(vec2 p) {
        if (p.y < 2.2) return 1;
        if (p.x < 9.0) return 2;
        return 3;
      }`)
    .replace("#include <lights_fragment_begin>",THREE.ShaderChunk.lights_fragment_begin.replace(
      "getPointDirectLightIrradiance( pointLight, geometry, directLight );",
      `getPointDirectLightIrradiance( pointLight, geometry, directLight );
       if (noirRoom((noirCameraWorld * vec4(pointLight.position, 1.0)).xz) != noirRoom(noirRoomPosition)) {
         directLight.color = vec3(0.0);
       }`
    ));
}
function surf(t,w,h,tile,tint){ // clone texture, repeat = dim/tile (uniform texel density per docs)
  const tx=t.clone(); tx.needsUpdate=true; tx.repeat.set(Math.max(.5,w/tile),Math.max(.5,h/tile));
  tx.offset.set(Math.random(),Math.random());
  const options={map:tx,color:tint??0xffffff};
  if(ZONE!=="floor8")return new THREE.MeshLambertMaterial(options);
  // Large quads need per-pixel lighting and lamps should stay on their side of the walls.
  const m=new THREE.MeshPhongMaterial({...options,specular:0x000000,shininess:1});
  m.onBeforeCompile=boundApartmentLights;
  return m;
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
const torchClues=[];
function torchClue(mesh,tint=0xe1c89c){
  const original=mesh.material;
  // These clues have their own surface so the beam never brightens unrelated props.
  mesh.material=new THREE.MeshPhongMaterial({
    color:original.color,map:original.map,side:original.side,
    emissive:tint,emissiveMap:original.map,emissiveIntensity:0,specular:0x26221a,shininess:18,
  });
  torchClues.push({mesh,zone:ZONE});
  return mesh;
}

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
// Shared low-poly forms. Keep all dimensions in metres, centred on the original pivots.
const ovalGeo=new THREE.SphereGeometry(1,12,8);
function oval(g,m,x,y,z,rx,ry,rz){
  const mesh=put(g,new THREE.Mesh(ovalGeo,m),x,y,z);
  mesh.scale.set(rx,ry,rz); return mesh;
}
function profile(points,depth,m,edge=0){
  const shape=new THREE.Shape(points.map(([x,y])=>new THREE.Vector2(x,y)));
  const geo=new THREE.ExtrudeGeometry(shape,{depth,bevelEnabled:edge>0,bevelThickness:edge,bevelSize:edge,bevelSegments:1});
  geo.translate(0,0,-depth/2);
  return new THREE.Mesh(geo,m);
}
function pad(w,h,d,m){
  const r=Math.min(.045,w*.18,h*.24,d*.24),x=w/2-r,y=h/2-r;
  return profile([[-x,-y],[x,-y],[x,y],[-x,y]],d-2*r,m,r);
}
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
    put(g,pad(.39,.065,.36,M.cloth),0,.497,0);
  }
  if(type==='table'){
    const top=g.children[0];const w=top.geometry.parameters.width,d=top.geometry.parameters.depth,y=top.position.y;
    propPart(g,w-.08,.11,.035,0,y-.08,d/2-.025,wood);propPart(g,w-.08,.11,.035,0,y-.08,-d/2+.025,wood);
  }
  if(type==='bed'){
    for(const x of[-.46,.46]){propPart(g,.05,.58,.07,x,.3,.9,wood);propPart(g,.05,.85,.07,x,.65,-.97,wood);}
    for(const x of[-.3,-.1,.1,.3])propPart(g,.025,.5,.03,x,.61,-.96,wood);
    for(const x of[-.46,.46])oval(g,wood,x,1.105,-.97,.05,.056,.05);
  }
  if(type==='stove'){
    propPart(g,.5,.43,.022,0,.4,.322,dark);propPart(g,.39,.28,.026,0,.4,.338,new THREE.MeshPhongMaterial({color:0x131c20,shininess:55}));
    rod(g,[-.24,.69,.35],[.24,.69,.35],.018,metal);
    for(let i=0;i<4;i++){const k=new THREE.Mesh(new THREE.CylinderGeometry(.025,.025,.02,10),dark);k.rotation.x=Math.PI/2;k.position.set(-.2+i*.135,.79,.335);g.add(k);}
  }
  if(type==='sink'){
    const spout=new THREE.CatmullRomCurve3([[0,.94,-.254],[0,1.124,-.254],[0,1.196,-.209],[0,1.183,-.072],[0,1.107,-.053]].map(p=>new THREE.Vector3(...p)));
    g.add(new THREE.Mesh(new THREE.TubeGeometry(spout,14,.018,8,false),metal));
    for(const side of [-1,1]){
      put(g,cylinder(.031,.037,.06,8,metal),side*.107,.967,-.255);
      put(g,box(.082,.018,.028,side<0?lam(0x773a31):lam(0x324758)),side*.107,1.003,-.255);
    }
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
    propPart(g,.151,.052,.016,0,.498,.326,metal);
  }
  if(type==='bench'){
    rod(g,[-.77,.45,-.22],[-.77,.68,-.22],.023,metal);rod(g,[.77,.45,-.22],[.77,.68,-.22],.023,metal);
    for(const x of[-.6,.6])for(const z of[-.1,.15]){const n=new THREE.Mesh(new THREE.SphereGeometry(.013,5,4),metal);n.position.set(x,.495,z);g.add(n);}
  }
  if(type==='dumpster'){
    for(const x of[-.75,.75])for(const z of[-.32,.32]){const wheel=new THREE.Mesh(new THREE.CylinderGeometry(.08,.08,.06,8),dark);wheel.rotation.z=Math.PI/2;wheel.position.set(x,.08,z);g.add(wheel);}
    for(const x of[-.55,-.18,.18,.55])propPart(g,.032,.68,.025,x,.5,.412,metal);
    propLabel(g,'NO HOT ASHES',.65,.15,0,.63,.43);
  }
  if(type==='elevator'){
    propLabel(g,'HALDANE COURT',.82,.08,0,2.23,.08);
    for(const x of[-.72,.72])propPart(g,.03,2.1,.03,x,1.1,.09,metal);
  }
  if(type==='pill'){
    const label=new THREE.Mesh(new THREE.CylinderGeometry(.0305,.0305,.048,12,1,true),new THREE.MeshLambertMaterial({map:TEX.noteSmall}));label.position.y=.047;g.add(label);
    for(let i=0;i<10;i++){const a=i*.628;propPart(g,.006,.014,.006,Math.cos(a)*.029,.096,Math.sin(a)*.029,M.white);}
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
  put(g,pad(1,.16,1.9,stripped?M.clothCold:M.cloth),0,.41,0);
  if(!stripped){
    const cover=new THREE.PlaneGeometry(1.28,1.36,24,20),v=cover.attributes.position;
    for(let i=0;i<v.count;i++){
      const u=v.getX(i),t=v.getY(i),edge=Math.max(0,Math.abs(u)-.48);
      const fold=.024*Math.sin(17*u+3*t)+.014*Math.sin(31*u-7*t);
      v.setXYZ(i,u-Math.sign(u)*edge*.78,.549+fold-edge-.06*Math.max(0,-t-.55),.269-t+.039*Math.sin(u*6));
    }
    cover.computeVertexNormals();
    g.add(new THREE.Mesh(cover,lam(0x495546,{side:THREE.DoubleSide})));
    put(g,pad(1.014,.078,.168,lam(0x687060)),0,.574,-.342,0,.065);
    put(g,pad(.679,.127,.361,M.white),-.093,.55,-.724,-.061,.085,-.047);
  }
  const hb=box(1.05,.7,.06,M.woodDark); hb.position.set(0,.55,-1.0); g.add(hb); return dressProp(g,"bed"); }
function mkWardrobe(open,empty=false){ const g=group();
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
  const garmentColors=[0x2a2620,0x1a2028,0x3a2a22,0x24201a];
  const paneled=(dx,w)=>{ const d=box(w,1.85,.04,woodM);
    const p1=box(w-.14,.7,.02,woodD); p1.position.set(0,.42,.03); d.add(p1);
    const p2=box(w-.14,.7,.02,woodD); p2.position.set(0,-.42,.03); d.add(p2);
    const kn=new THREE.Mesh(new THREE.SphereGeometry(.03,8,8),M.metalDark); kn.position.set(dx>0?-(w/2-.08):(w/2-.08),0,.05); d.add(kn);
    return d; };
  if(open){
    for(let i=0;i<4;i++){
      const hanger=put(g,group(),empty?[-.49,-.34,.18,.26][i]:-.42+i*.275,1.7,-.05,0,(i-1.5)*.27);
      const wire=empty?M.metal:woodD;
      put(hanger,new THREE.Mesh(new THREE.TorusGeometry(.027,.005,5,10,Math.PI*1.52),wire),0,0,0,0,Math.PI/2,-Math.PI/2);
      rod(hanger,[0,-.026,0],[0,-.089,0],.005,wire);
      for(const side of [-1,1])rod(hanger,[0,-.089,0],[0,-.178,side*.19],.008,wire);
      rod(hanger,[0,-.178,-.19],[0,-.178,.19],.006,wire);
      if(!empty){
        const cloth=lam(garmentColors[i]),length=.581+.053*(i%3);
        put(hanger,profile([[-.193,-.16],[-.064,-.096],[.064,-.096],[.193,-.16],[.153,-length],[.02,-length-.041],[-.171,-length]],.133,cloth,.015),0,0,0,0,Math.PI/2);
        rod(hanger,[0,-.19,.154],[.027,-length+.066,.191],.05,cloth);
      }
    }
    for(const side of [-1,1]){
      const hinge=put(g,group(),side*.646,1,.313,0,side*1.37,0);
      put(hinge,paneled(side,.64),-side*.32,0,0);
    }
  } else {
    const dl=paneled(-1,.64); dl.position.set(-.33,1.0,.31); g.add(dl);
    const dr=paneled(1,.64); dr.position.set(.33,1.0,.31); g.add(dr);
  }
  return g; }
function mkNightstand(){ const g=group(); const b=box(.45,.55,.45,M.wood); b.position.y=.275; g.add(b);
  const dr=box(.38,.16,.02,M.woodDark); dr.position.set(0,.4,.23); g.add(dr);
  const kn=box(.04,.04,.03,M.metalDark); kn.position.set(0,.4,.25); g.add(kn); return dressProp(g,"nightstand"); }
function mkFridge(ajar=false){
  const g=group(),enamel=wetMat(lam(0x96998a),.17,26),chrome=wetMat(lam(0xa9a898),.35,30);
  put(g,pad(.72,1.684,.532,enamel),0,.852,-.034);
  put(g,box(.68,1.506,.027,M.metalDark),0,.905,.24);
  put(g,pad(.696,.493,.075,enamel),0,1.431,.286);
  const door=put(g,group(),.343,.66,.281,0,ajar?.114:0,0);
  put(door,pad(.692,1.016,.082,enamel),-.343,0,0);
  for(const y of [.19,.435])put(door,box(.044,.032,.069,chrome),-.613,y,.064);
  put(door,pad(.042,.3,.042,chrome),-.613,.312,.103);
  put(g,pad(.197,.035,.052,chrome),-.187,1.251,.349);
  propLabel(g,'HALDANE',.219,.043,0,1.567,.327);
  put(g,box(.641,.091,.024,M.metalDark),0,.084,.256);
  for(let i=0;i<8;i++)put(g,box(.031,.051,.017,chrome),-.263+i*.075,.084,.273);
  if(ajar){
    rod(g,[-.245,1.166,.223],[-.245,1.166,.44],.008,chrome);
    oval(g,chrome,-.245,1.166,.467,.025,.008,.041);
  }
  return g;
}
function mkCup(){
  const g=group(),china=lam(0xcac5ac);
  put(g,cylinder(.048,.039,.092,14,china),0,.046,0);
  put(g,cylinder(.041,.041,.002,14,lam(0x493731)),0,.093,0);
  put(g,new THREE.Mesh(new THREE.TorusGeometry(.027,.006,6,12),china),.047,.052,0);
  return g;
}
function mkStove(){ const g=group(); const b=box(.62,.9,.62,M.white); b.position.y=.45; g.add(b);
  const top=box(.62,.03,.62,M.metalDark); top.position.y=.905; g.add(top);
  for(const x of [-.15,.15])for(const z of [-.15,.15]){
    const size=x===z?.105:.082;
    put(g,cylinder(size,size,.022,14,M.black),x,.931,z);
    put(g,new THREE.Mesh(new THREE.TorusGeometry(size*.77,.009,5,14),M.metal),x,.945,z,Math.PI/2);
  }
  return dressProp(g,"stove");
}
function mkCounterSink(len){
  const g=group(),steel=wetMat(lam(0x858b88),.27,31);
  put(g,box(len,.737,.62,M.woodPale),0,.369,0);
  put(g,box(len,.172,.04,M.woodPale),0,.82,.288);
  for(const side of [-1,1]){
    put(g,box((len-.5)/2,.04,.64,steel),side*(len+.5)/4,.92,0);
    put(g,box(.5,.04,.126,steel),0,.92,side*.257);
    put(g,box(.023,.155,.39,M.metal),side*.259,.834,0);
    put(g,box(.5,.155,.023,M.metal),0,.834,side*.205);
  }
  put(g,box(.503,.024,.394,M.metalDark),0,.759,0);
  put(g,cylinder(.044,.044,.01,12,steel),0,.775,0);
  put(g,cylinder(.025,.025,.011,10,M.black),0,.778,0);
  for(let i=0;i<6;i++)put(g,box(.019,.009,.41,M.metal),.32+i*.063,.944,.012);
  return dressProp(g,"sink");
}
function mkRadiator(){ const g=group(); for(let i=0;i<8;i++){ const f=box(.06,.5,.16,M.metal); f.position.set(-.35+i*.1,.3,0); g.add(f);} 
  const t=box(.8,.05,.16,M.metal); t.position.y=.56; g.add(t); return dressProp(g,"radiator"); }
function mkPhone(extension=''){
 const g=group(),shell=new THREE.MeshPhongMaterial({color:0x292f2c,shininess:40}),brass=new THREE.MeshPhongMaterial({color:0xb6a584,shininess:32});
 put(g,pad(.31,.066,.26,shell),0,.038,0);put(g,pad(.285,.061,.234,shell),0,.081,-.005);
 const dial=new THREE.Mesh(new THREE.CylinderGeometry(.076,.076,.013,24),brass);dial.position.set(0,.114,.052);g.add(dial);
 const cap=new THREE.Mesh(new THREE.CylinderGeometry(.03,.03,.015,18),shell);cap.position.set(0,.121,.052);g.add(cap);
 for(let i=0;i<10;i++){const a=i*.52+.3;const hole=new THREE.Mesh(new THREE.CylinderGeometry(.008,.008,.002,8),M.black);hole.position.set(Math.cos(a)*.056,.122,.052+Math.sin(a)*.056);g.add(hole);}
 const arc=new THREE.CatmullRomCurve3([-.12,-.08,0,.08,.12].map(x=>new THREE.Vector3(x,.216-2.8*x*x,-.08)));
 g.add(new THREE.Mesh(new THREE.TubeGeometry(arc,12,.022,8,false),shell));
 for(const x of[-.12,.12]){
   put(g,cylinder(.031,.047,.058,14,shell),x,.158,-.08);
   put(g,cylinder(.048,.048,.008,14,brass),x,.129,-.08);
   propPart(g,.025,.065,.025,x*.63,.139,-.08,brass);
 }
 const points=[];for(let i=0;i<70;i++){const t=i/69;points.push(new THREE.Vector3(-.14-Math.sin(t*Math.PI)*.1+Math.cos(t*70)*.012,.145-t*.09,-.08+t*.23+Math.sin(t*70)*.012));}
 g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),70,.004,5,false),shell));
 if(extension)propLabel(g,extension,.052,.023,0,.131,.052).rotation.x=-Math.PI/2;
 return g;
}

/* ── prop makers: platform/street/corridor furniture (PS2-era readable silhouettes) ── */
function mkBench(){ const g=group(); const wood=new THREE.MeshLambertMaterial({map:TEX.doorWood}), iron=M.metalDark;
  // seat: four slats with a hairline gap, front edge at -z, backrest at +z (rotated by callers)
  for(let i=0;i<4;i++)put(g,box(1.8,.04,.09,wood),0,.45,-.2+i*.105);
  // backrest: three slats leaning BACK (top toward +z) at a relaxed angle
  const lean=.22;
  for(let i=0;i<3;i++){ const y=.6+i*.13; put(g,box(1.8,.1,.03,wood),0,y,.19+(y-.45)*Math.tan(lean)+.02,lean); }
  for(const lx of[-.82,0,.82]){                                                              // cast-iron side frames
    put(g,box(.055,.45,.055,iron),lx,.225,-.2);                                              // front leg
    put(g,box(.055,.45,.055,iron),lx,.225,.2);                                               // rear leg
    put(g,box(.05,.06,.48,iron),lx,.4,0);                                                    // seat rail
    put(g,box(.05,.56,.05,iron),lx,.45+.28*Math.cos(lean),.2+.28*Math.sin(lean),lean);      // back post, leaning back
    put(g,box(.06,.025,.52,iron),lx,.0125,0); }                                              // skid foot
  for(const x of[-.82,.82]){
    const rail=new THREE.CatmullRomCurve3([[-.18,.43],[-.2,.614],[-.13,.675],[.15,.675],[.25,.63]].map(([z,y])=>new THREE.Vector3(x,y,z)));
    g.add(new THREE.Mesh(new THREE.TubeGeometry(rail,12,.026,7,false),iron));
    put(g,pad(.069,.043,.31,wood),x,.697,.017);
  }
  return g; }
function mkVending(on=true){ const g=group();
  const enamel=wetMat(lam(on?0x762c24:0x432824),.19,25);
  put(g,pad(.9,1.8,.6,enamel),0,.9,0);
  put(g,pad(.8,1.06,.06,M.metalDark),0,1.058,.303);
  const face=tex((c,s)=>{
    c.fillStyle='#15191b'; c.fillRect(0,0,s,s);
    for(let row=0;row<4;row++){
      const y=8+row*62;
      for(let col=0;col<5;col++){
        const x=12+col*42;
        c.fillStyle=['#a84532','#b49752','#477077','#728058'][(row+Math.floor(col/2))%4];
        c.fillRect(x,y,31,44);
        c.fillStyle='#dfd3b1';c.fillRect(x,y,31,3);c.fillRect(x,y+40,31,3);
        c.beginPath();c.arc(x+15,y+21,9,0,Math.PI*2);c.fill();
        c.fillStyle='rgba(255,255,255,.21)';c.fillRect(x+4,y+3,4,37);
      }
      c.fillStyle='#69645a';c.fillRect(0,y+45,215,6);
      c.fillStyle='#cec398';c.fillRect(218,y+12,26,18);
    }
    grime(c,s,9,.21);
  },256);
  put(g,new THREE.Mesh(new THREE.PlaneGeometry(.739,.971),on?new THREE.MeshBasicMaterial({map:face,color:0xc2bfa8}):lam(0x888888,{map:face})),0,1.055,.336);
  put(g,pad(.81,.167,.084,enamel),0,1.69,.31);
  propLabel(g,'COLD DRINKS',.685,.134,0,1.69,.356);
  put(g,pad(.53,.197,.056,M.metalDark),-.096,.32,.308);
  put(g,box(.46,.121,.019,M.black),-.096,.317,.34);
  put(g,box(.48,.034,.092,M.metal),-.096,.242,.365);
  put(g,box(.121,.235,.046,M.metal),.294,.333,.314);
  put(g,box(.075,.016,.018,M.black),.294,.398,.34);
  put(g,cylinder(.033,.033,.036,10,M.metalDark),.294,.285,.347,Math.PI/2);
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
// Cars move as a unit. Bake untextured parts once per finish so each car
// submits one draw per material instead of a separate draw for each fitting.
function bakeCarParts(car){
  const batches=new Map();
  for(const part of car.children){
    const material=part.material;
    if(!batches.has(material))batches.set(material,{positions:[],normals:[]});
    const {positions,normals}=batches.get(material);
    part.updateMatrix();
    const geo=part.geometry.index?part.geometry.toNonIndexed():part.geometry.clone();
    geo.applyMatrix4(part.matrix);
    positions.push(...geo.attributes.position.array);
    normals.push(...geo.attributes.normal.array);
    geo.dispose();
  }
  car.clear();
  for(const [material,{positions,normals}] of batches){
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geo.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
    car.add(new THREE.Mesh(geo,material));
  }
  return car;
}
function mkSedan(color=0x2c3438,driving=false){
  const g=group(), paint=wetMat(lam(color),.38,34), glass=wetMat(lam(0x14212b),.52,52);
  const trim=wetMat(lam(0x92948c),.48,30), rubber=lam(0x101114);
  const front=driving?new THREE.MeshBasicMaterial({color:0xfff2d0}):lam(0xb6b29d);
  const rear=driving?new THREE.MeshBasicMaterial({color:0xe13b25}):lam(0x8e2d21);
  // Long bonnet, clipped boot and inset glazing. Nose points down local +X.
  g.add(profile([[-2.07,.36],[-2.07,.74],[-1.85,.83],[-1.36,.86],[1.12,.86],[2.05,.74],[2.07,.36]],1.61,paint,.035));
  g.add(profile([[-1.42,.84],[-.92,1.32],[.41,1.32],[1.13,.84]],1.46,glass,.015));
  put(g,pad(1.47,.075,1.54,paint),-.25,1.345,0);
  for(const side of [-1,1]){
    const z=side*.758;
    for(const [a,b] of [[-1.42,-.92],[-.31,-.29],[1.13,.41]])rod(g,[a,.84,z],[b,1.33,z],.036,paint,6);
    put(g,box(3.98,.025,.025,trim),0,.58,side*.844);
    put(g,box(2.55,.028,.055,trim),-.14,.875,side*.77);
    for(const x of [-1.02,-.12])put(g,box(.17,.032,.03,trim),x,.756,side*.85);
    oval(g,paint,.86,.925,side*.845,.12,.063,.12);
    for(const x of [-1.42,1.42]){
      put(g,cylinder(.333,.333,.19,16,rubber),x,.342,side*.808,Math.PI/2);
      put(g,cylinder(.205,.205,.022,12,trim),x,.342,side*.906,Math.PI/2);
      put(g,cylinder(.137,.137,.03,10,M.metalDark),x,.342,side*.918,Math.PI/2);
    }
    put(g,box(.15,.105,1.75,trim),side*2.08,.39,0);
    put(g,box(.056,.155,.34,front),2.09,.632,side*.59);
    put(g,box(.056,.155,.37,rear),-2.09,.633,side*.57);
  }
  put(g,box(.032,.21,.77,rubber),2.094,.60,0);
  for(const y of [.54,.62,.70])put(g,box(.026,.014,.76,trim),2.115,y,0);
  put(g,box(.03,.13,.4,lam(0xc5ab70)),-2.1,.57,0);
  return bakeCarParts(g);
}

// Props and atmosphere recovered from the November environment pass.
const lam=(color,options)=>new THREE.MeshLambertMaterial({color,...options});
function cylinder(top,bottom,height,segments,material){
  return new THREE.Mesh(new THREE.CylinderGeometry(top,bottom,height,segments),material);
}
function put(group,mesh,x,y,z,rx=0,ry=0,rz=0){
  mesh.position.set(x,y,z); mesh.rotation.set(rx,ry,rz); group.add(mesh); return mesh;
}
function wetMat(material,amount=.5,shine=28){
  if(material.isMeshPhongMaterial){
    material.specular.setScalar(amount); material.shininess=shine;
    return material;
  }
  return new THREE.MeshPhongMaterial({color:material.color,map:material.map,specular:new THREE.Color().setScalar(amount),shininess:shine});
}
function pl(color,intensity,dist,x,y,z){ const light=new THREE.PointLight(color,intensity,dist,1.5); light.position.set(x,y,z); scene.add(light); return light; }
function glowPlane(w,h,color,x,y,z,ry=0){ const mesh=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color})); mesh.position.set(x,y,z); mesh.rotation.y=ry; scene.add(mesh); return mesh; }
function mkVan(col=0x6c716d){ const g=group(); const bodyM=wetMat(lam(col),.5,34), glassM=lam(0x10181e), trim=wetMat(lam(0x15181a),.4,30), seam=lam(0x1c2020);
  g.add(profile([[-2.49,.42],[2.59,.42],[2.59,.92],[1.99,1.023],[-2.49,1.023]],1.84,bodyM,.029));
  put(g,pad(3.34,1.17,1.902,bodyM),-.88,1.42,0);
  put(g,pad(1.12,.089,1.87,bodyM),1.194,1.827,0);
  g.add(profile([[.75,1.006],[2.053,1.006],[1.707,1.8],[.75,1.8]],1.82,glassM));
  for(const sz of[-1,1]){
    rod(g,[1.72,1.797,sz*.917],[2.067,1.004,sz*.917],.044,bodyM);
    put(g,box(.069,.785,.04,bodyM),.82,1.396,sz*.919);
    put(g,box(.052,.78,.034,seam),1.523,1.394,sz*.915);
    put(g,box(1.24,.114,.05,bodyM),1.416,1.055,sz*.927);
    put(g,box(.04,1.0,.03,seam),-.4,1.42,sz*.955); put(g,box(.04,1.0,.03,seam),-2.2,1.42,sz*.955);   // sliding door / panel seams
    put(g,box(.14,.034,.034,M.metal),.987,.921,sz*.959); put(g,box(.14,.03,.02,M.metal),-.5,1.2,sz*.96); // handles
    put(g,box(.12,.2,.12,trim),1.88,1.5,sz*1.04);                                              // mirror
    rod(g,[1.855,1.407,sz*.917],[1.88,1.457,sz*1.04],.021,trim);
    put(g,box(3.1,.052,.052,M.metalDark),-.88,2.038,sz*.7); }                                     // roof rails
  for(const rx of[-1.7,-.9,-.1])put(g,box(.04,.05,1.4,M.metalDark),rx,2.07,0);                  // roof bars
  for(const [wx,wz] of[[-1.45,-.9],[1.65,-.9],[-1.45,.9],[1.65,.9]]){
    put(g,cylinder(.37,.37,.24,14,M.black),wx,.37,wz,Math.PI/2); put(g,cylinder(.2,.2,.25,8,lam(0x54585a)),wx,.37,wz,Math.PI/2);
    put(g,box(.9,.1,.06,trim),wx,.76,wz*1.03); }                                              // arch lips
  put(g,box(5.14,.16,1.96,trim),0,.4,0);                                                      // sill + bumpers
  put(g,box(.06,.314,1.145,trim),2.63,.7,0);
  for(const y of [.608,.697,.786])put(g,box(.022,.018,1.108,M.metal),2.668,y,0);                                                      // grille
  for(const hz of[-.7,.7]){ put(g,box(.04,.16,.3,new THREE.MeshBasicMaterial({color:0x4a463a})),2.63,.78,hz);   // dead headlamps
    put(g,box(.04,.5,.12,new THREE.MeshBasicMaterial({color:0x5a1410})),-2.52,1.0,hz*1.18); }   // tail lamps up the rear pillars
  for(const side of [-1,1]){
    put(g,pad(.754,1.273,.046,bodyM),-2.563,1.235,side*.391,0,Math.PI/2);
    put(g,pad(.609,.46,.032,glassM),-2.606,1.514,side*.389,0,Math.PI/2);
    put(g,box(.042,.044,.161,trim),-2.596,1.067,side*.151);
  }
  put(g,box(.024,.12,.36,lam(0x8a8a78)),-2.602,.732,0);
  const enamel=tex((c,s)=>{
    c.fillStyle='#223033'; c.fillRect(0,0,s,s);
    c.strokeStyle='#a59468';c.lineWidth=5;c.strokeRect(5,5,s-10,s-10);
    c.fillStyle='#e7dbb8';c.textAlign='center';
    c.font='bold 83px Courier New';c.fillText('ADAIR & SON',s/2,132,221);
    c.font='bold 49px Courier New';c.fillText('DELIVERIES · HALDANE WARD',s/2,207,218);
    grime(c,s,12,.19);
  },256);
  const signMat=lam(0xffffff,{map:enamel,emissive:0x242421,emissiveMap:enamel});
  for(const side of [-1,1])put(g,new THREE.Mesh(new THREE.PlaneGeometry(1.56,.527),signMat),-1.303,1.414,side*.959,0,side>0?0:Math.PI);
  return g; }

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
function mkHoseCab(){ const g=group(); const red=new THREE.MeshLambertMaterial({color:0x9a2a22}), dark=new THREE.MeshLambertMaterial({color:0x1a1210});
  // recessed red steel cabinet with a hose reel, brass nozzle, a handle and a lettered glass door
  const back=box(.62,.86,.05,red); g.add(back);
  for(const [w,h,x,y] of[[.62,.05,0,.405],[.62,.05,0,-.405],[.05,.86,-.285,0],[.05,.86,.285,0]]){ const fr=box(w,h,.16,red); fr.position.set(x,y,.055); g.add(fr); }
  const inner=box(.5,.72,.01,dark); inner.position.z=.03; g.add(inner);
  const reel=new THREE.Group(); reel.position.set(-.04,-.03,.075);
  for(const r of[.07,.11,.15,.19]){ const t=new THREE.Mesh(new THREE.TorusGeometry(r,.026,6,18),new THREE.MeshLambertMaterial({color:0xb8b0a0})); reel.add(t); }   // coiled canvas hose
  for(const a of[0,Math.PI/3,2*Math.PI/3]){ const sp=box(.46,.018,.03,new THREE.MeshLambertMaterial({color:0x7a1e18})); sp.rotation.z=a; reel.add(sp); }
  g.add(reel);
  const noz=box(.05,.14,.05,new THREE.MeshLambertMaterial({color:0xb08a3a})); noz.position.set(.2,-.18,.07); noz.rotation.z=-.35; g.add(noz);   // brass nozzle on its bracket
  const glass=new THREE.Mesh(new THREE.PlaneGeometry(.5,.72),new THREE.MeshLambertMaterial({color:0x8a9aa0,transparent:true,opacity:.14,depthWrite:false})); glass.position.z=.14; g.add(glass);
  const handle=box(.03,.1,.025,new THREE.MeshLambertMaterial({color:0xc8c0a8})); handle.position.set(.23,0,.15); g.add(handle);
  const lbl=decal(tex((g2,s)=>{ g2.clearRect(0,0,s,s); g2.fillStyle="#e4dcc6"; g2.font="bold 56px Courier New"; g2.textAlign="center";
    g2.fillText("FIRE HOSE",s/2,s/2+18); },256),.42,.1); lbl.position.set(0,.31,.145); g.add(lbl); return g; }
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
    const brass=wetMat(lam(0xa48853),.34,28);
    put(g,pad(.084,.264,.028,brass),.79,1,side*.065);
    put(g,cylinder(.03,.03,.025,12,brass),.45,1.61,side*.073,Math.PI/2);
    put(g,cylinder(.015,.015,.03,10,M.black),.45,1.61,side*.077,Math.PI/2);
    put(g,cylinder(.015,.015,.013,8,M.black),.79,.944,side*.08,Math.PI/2);
    if(numTex)put(g,pad(.383,.234,.035,brass),.45,1.79,side*.046);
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
function mkKey(){
  const g=group(),brass=wetMat(lam(0xb49655),.42,30);
  put(g,new THREE.Mesh(new THREE.TorusGeometry(.028,.007,7,14),brass),0,0,0,Math.PI/2);
  rod(g,[0,0,.026],[0,0,.102],.007,brass);
  put(g,cylinder(.012,.012,.013,10,brass),0,0,.042,Math.PI/2);
  for(const [z,w] of [[.073,.015],[.087,.023],[.099,.017]])put(g,box(w,.009,.008,brass),w/2,0,z);
  g.add(pickTarget(.2,.08,.26,0,.02,.03)); return g; }
function mkPiece(){ const g=group(); const m=new THREE.MeshPhongMaterial({color:0xa38a54,shininess:28});
  const outline=new THREE.Shape();
  outline.moveTo(-.04,-.04);outline.lineTo(.04,-.04);outline.lineTo(.04,-.01);
  outline.bezierCurveTo(.078,-.032,.078,.032,.04,.01);
  outline.lineTo(.04,.04);outline.lineTo(-.04,.04);outline.lineTo(-.04,.01);
  outline.bezierCurveTo(-.003,.032,-.003,-.032,-.04,-.01);outline.closePath();
  const geo=new THREE.ExtrudeGeometry(outline,{depth:.016,bevelThickness:.002,bevelSize:.002,bevelSegments:1,curveSegments:10});
  put(g,new THREE.Mesh(geo,m),0,-.008,0,-Math.PI/2);
  g.add(pickTarget(.22,.08,.22,.01,.02,.01)); return g; }
function mkFigure(){const g=group();
  const cloth=new THREE.MeshLambertMaterial({color:0x151b20}),hair=new THREE.MeshLambertMaterial({color:0x0c1116});
  oval(g,cloth,0,1.331,0,.247,.122,.142);
  put(g,cylinder(.071,.095,.18,9,cloth),0,1.465,0);
  put(g,cylinder(.186,.141,.32,12,cloth),0,1.196,0).scale.z=.78;
  put(g,cylinder(.14,.202,.23,12,cloth),0,.932,0).scale.z=.83;
  const skirt=new THREE.Mesh(new THREE.CylinderGeometry(.194,.296,.82,32,4),cloth);
  const hem=skirt.geometry.attributes.position;
  for(let i=0;i<hem.count;i++){
    const a=Math.atan2(hem.getX(i),hem.getZ(i)),drop=.5-hem.getY(i)/.82;
    const r=1+.085*drop*Math.cos(8*a);
    hem.setXYZ(i,hem.getX(i)*r,hem.getY(i)+.018*drop*Math.sin(5*a),hem.getZ(i)*r*(.84+.16*drop));
  }
  skirt.geometry.computeVertexNormals();skirt.position.y=.45;g.add(skirt);
  const head=new THREE.Mesh(new THREE.SphereGeometry(.135,12,10),hair);head.scale.set(.9,1.15,.9);head.position.y=1.61;g.add(head);
  g.userData.arms=[];
  // Keep her face in shadow, with the head tipped forward under the hair.
  head.position.set(.013,1.593,.037); head.rotation.z=-.14;
  const veil=lam(0x10161d),cuff=lam(0x303238);
  for(const side of [-1,1]){
    const arm=put(g,group(),side*.193,1.324,0);
    g.userData.arms.push(arm);
    const elbow=[side*.038,-.281,-.012],wrist=[side*.057,-.501,.055];
    oval(arm,cloth,0,0,0,.069,.078,.079);
    rod(arm,[0,0,0],elbow,.061,cloth);
    oval(arm,cloth,...elbow,.059,.061,.06);
    rod(arm,elbow,wrist,.049,cloth);
    put(arm,cylinder(.052,.055,.035,9,cuff),...wrist,-.29);
    oval(arm,hair,side*.056,-.569,.076,.032,.072,.039).rotation.x=-.25;
    const lock=put(g,cylinder(.059,.012,.482,7,veil),side*.116,1.37,.11,-.27,0,side*.12);
    lock.scale.z=.76;
    const collar=profile([[0,1.216],[.123,1.386],[.072,1.428]],.012,cuff);
    collar.scale.x=side;put(g,collar,0,0,.143);
  }
  for(let i=0;i<7;i++){
    const a=i*Math.PI/6;
    put(g,cylinder(.049,.009,.5+.054*(i%3),6,hair),Math.cos(a)*.103,1.377,-.077-Math.sin(a)*.07,.155);
  }
  oval(g,hair,0,1.45,-.077,.144,.257,.089);
  return g; }


/* ============================================================
   WORLD BUILD
   Corridor: x 0..18, z 0..2.2. Apartments extend north to z 13.2.
   8001: x 0..9 (door x1.05..1.95) · 8007: x 9..24 (door x16.05..16.95)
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
let doorKnocks={};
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
    note8004Mesh=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.32,.42),M.paper));
    note8004Mesh.material.side=THREE.DoubleSide;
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
  for(const [sx,lit] of[[4.3,false],[10.55,true],[14.5,false]]){
    const sc=mkSconce(); sc.position.set(sx,2.05,.1); scene.add(sc);
    if(lit){ const sl=new THREE.PointLight(0xc89858,.5,4.5,1.8); sl.position.set(sx,2.15,.4); scene.add(sl); } }
  const hc=mkHoseCab(); hc.position.set(15.2,1.5,2.14); hc.rotation.y=Math.PI; scene.add(hc);
  interact(hc,"FIRE HOSE — break glass",()=>say(null,"The glass is already cracked. The hose inside has perished into one solid coil. Some emergencies outlast their equipment."));
  // the drip: ceiling stain, bucket, ring of water — the floor8 drip sound made flesh
  const stainTex=tex((g,s)=>{ g.clearRect(0,0,s,s);   // a brown water bloom with a tide line, irregular, no hard outline
    for(let i=0;i<14;i++){ const r=10+Math.random()*30, x=s/2+(Math.random()-.5)*60, y=s/2+(Math.random()-.5)*44;
      const gr=g.createRadialGradient(x,y,r*.1,x,y,r); gr.addColorStop(0,"rgba(110,92,62,.09)"); gr.addColorStop(.8,"rgba(100,82,54,.07)"); gr.addColorStop(1,"rgba(84,66,40,0)");
      g.fillStyle=gr; g.beginPath(); g.arc(x,y,r,0,7); g.fill(); }
    for(let i=0;i<5;i++){ const x=s/2+(Math.random()-.5)*50, y=s/2+(Math.random()-.5)*36; g.fillStyle="rgba(90,72,46,.12)"; g.beginPath(); g.ellipse(x,y,3+Math.random()*7,2+Math.random()*4,Math.random()*3,0,7); g.fill(); } },128);
  const stain=new THREE.Mesh(new THREE.PlaneGeometry(1.1,.8),new THREE.MeshLambertMaterial({map:stainTex,transparent:true,depthWrite:false}));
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
const THOMAS_REAR=13.2, THOMAS_DIVIDER=8.5;
{
  const front=2.2, depth=THOMAS_REAR-front;
  floorPlane(4.5,(front+THOMAS_REAR)/2,9,depth,TEX.woodFloor,1);
  ceilPlane(4.5,(front+THOMAS_REAR)/2,9,depth,H);
  for(const x of[0,9])wall("z",front,THOMAS_REAR,x,H,0,TEX.wallpaper,.6,.16);
  wall("x",0,9,THOMAS_REAR,H,0,TEX.wallpaper,.6,.16);
  for(const [a,b] of[[0,doorGap8001[0]],[doorGap8001[1],9]]){
    const skin=new THREE.Mesh(new THREE.PlaneGeometry(b-a,H),surf(TEX.wallpaper,b-a,H,.6));
    skin.position.set((a+b)/2,H/2,front+.085); scene.add(skin);
  }
  wall("x",0,9,3.8,H,0,TEX.wallpaper,.6,.14,[[1.85,3.15]]);
  wall("x",0,9,THOMAS_DIVIDER,H,0,TEX.wallpaper,.6,.14,[[1.85,3.15],[5.6,7.8]]);
  wall("z",THOMAS_DIVIDER,THOMAS_REAR,4.5,H,0,TEX.wallpaper,.6,.14);
  baseboard("x",0,9,THOMAS_REAR,-1);
  for(const x of[0,9])baseboard("z",front,THOMAS_REAR,x,x===0?1:-1);
}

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
    setObjective("Search <b>8007</b> — Eileen's old flat. She said: <b>find the note.</b> No lamp works in there — use the <b>torch</b>.");
  },900);
});
/* animate doors opening (rotation) in tick */

/* ============ 8001 DRESSING ============ */
/* living: chair(wake) + side table + phone + pills, shelf half-empty W wall, radiator, photos */
const wakeChair=mkChair(); at(wakeChair,2.3,0,5.4,Math.PI+.26); addCollider(2.3,5.4,.5,.5);
const sideT=mkTable(.6,.5,.6); at(sideT,3.15,0,5.35,0); addCollider(3.15,5.35,.6,.5);
const phone1=mkPhone('8001'); at(phone1,3.15,.65,5.3,-.4);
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

/* bedroom (x 0..4.5, z 8.5..13.2) */
const bed1=mkBed(false); at(bed1,1.1,0,11.6,Math.PI/2); addCollider(1.1,11.6,2.0,1.1);
const ns1=mkNightstand(); at(ns1,2.35,0,12.85,Math.PI); addCollider(2.35,12.85,.5,.5);
interact(ns1,"Her nightstand is gone",()=>say("THOMAS","One nightstand. There used to be two. I gave hers away in month three. I regret it every night."));
const ward1=mkWardrobe(true); at(ward1,3.75,0,12.78,Math.PI); addCollider(3.75,12.78,1.4,.7);
/* kitchenette (x 4.5..9, z 8.5..13.2): run along north wall */
const cs=mkCounterSink(1.5); at(cs,5.6,0,12.85,Math.PI); addCollider(5.6,12.85,1.5,.65);
const stove1=mkStove(); at(stove1,6.9,0,12.85,Math.PI); addCollider(6.9,12.85,.65,.65);
const fridge1=mkFridge(); at(fridge1,8.4,0,12.8,Math.PI); addCollider(8.4,12.8,.75,.62);
interact(fridge1,"Refrigerator",()=>say("THOMAS","One plate. One cup. You can count a year in dishes."));
const kt=mkTable(.8,.8,.72); at(kt,5.6,0,9.75); addCollider(5.6,9.75,.8,.8);
const kc=mkChair(); at(kc,6.2,0,9.75,-Math.PI/2); addCollider(6.2,9.75,.45,.45);
// Thomas has kept one place setting.
at(mkCup(),5.453,.745,9.57,.48);
put(kt,cylinder(.144,.093,.027,20,M.white),.075,.759,.05);
put(kt,new THREE.Mesh(new THREE.TorusGeometry(.125,.004,5,20),M.metalDark),.075,.774,.05,Math.PI/2);
/* cold under-cabinet glow */
{ const L=new THREE.PointLight(0x9ab0c0,.35,2.5,2); L.position.set(5.6,1.0,12.7); scene.add(L); }

/* ============ 8007 — HER FLAT, LARGER THAN HIS, ONE DECADE STALER ============
   x 9..24, z 2.2..13.2. Front door in the south wall at x 16.05..16.95.
   Living room  x 9..17,  z 2.2..8.4   books, the dining table and his note, the covered sofa, the boxes she was packing
   Kitchen      x 17..24, z 2.2..7.0   open to the living room; the fridge carries her note
   Bedroom      x 9..17,  z 8.4..13.2  stripped bed, two nightstands, the stuck drawer
   Box room     x 17..24, z 7.0..13.2  what she had already packed; her desk under the window
   Every collider matches its prop and every route keeps at least 1 m clear. */
function mkFlatWindow(w=1.3,h=1.4){ const g=group();
  const view=tex((c,sz)=>{ const gr=c.createLinearGradient(0,0,0,sz); gr.addColorStop(0,"#05070d"); gr.addColorStop(.55,"#121626"); gr.addColorStop(.8,"#3a2a24"); gr.addColorStop(1,"#1a1412");
    c.fillStyle=gr; c.fillRect(0,0,sz,sz);
    let x=0; while(x<sz){ const bw=10+Math.random()*26, bh=sz*(.25+Math.random()*.45); c.fillStyle=Math.random()<.5?"#07080c":"#0b0d12"; c.fillRect(x,sz-bh,bw-1,bh);
      for(let wy=sz-bh+4;wy<sz-2;wy+=6)for(let wx=x+2;wx<x+bw-3;wx+=4)if(Math.random()<.16){ c.fillStyle=Math.random()<.75?"#d8b060":"#90b4c8"; c.globalAlpha=.55+Math.random()*.45; c.fillRect(wx,wy,2,3); c.globalAlpha=1; }
      x+=bw; }
    c.strokeStyle="rgba(170,185,205,.25)"; c.lineWidth=1; for(let k=0;k<70;k++){ const rx=Math.random()*sz, ry=Math.random()*sz; c.beginPath(); c.moveTo(rx,ry); c.lineTo(rx-2,ry+9); c.stroke(); } },128);
  const glass=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({map:view,color:0xa0a4a8})); glass.position.z=.005; g.add(glass);
  const sheen=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({transparent:true,opacity:.07,color:0xc8d4dc,depthWrite:false})); sheen.position.z=.012; g.add(sheen);
  const fr=M.woodDark;
  for(const [bw,bh,x,y] of[[w+.12,.07,0,h/2+.03],[w+.12,.07,0,-h/2-.03],[.07,h+.12,-w/2-.03,0],[.07,h+.12,w/2+.03,0],[.04,h,0,0],[w,.04,0,.12]])put(g,box(bw,bh,.07,fr),x,y,.03);   // frame, mullion, transom
  put(g,box(w+.24,.05,.18,fr),0,-h/2-.08,.08);                                                     // sill
  for(const sx of[-1,1])put(g,box(.26,h+.3,.04,lam(0x3c3a40)),sx*(w/2+.12),.02,.06);               // curtains, drawn back
  put(g,cylinder(.014,.014,w+.7,6,M.metalDark),0,h/2+.2,.07,0,0,Math.PI/2);                              // curtain rod
  return g; }
{ const X0=9, X1=24, Z0=2.2, Z1=13.2, wallT=TEX.wallpaperOld, tint=0xb9c2c8;
  floorPlane((X0+X1)/2,(Z0+Z1)/2,X1-X0,Z1-Z0,TEX.planksOld,1.0);
  ceilPlane((X0+X1)/2,(Z0+Z1)/2,X1-X0,Z1-Z0,H);
  // Skin the corridor and shared apartment wall on this side.
  for(const seg of[[X0,doorGap8007[0]],[doorGap8007[1],18]]){ const len=seg[1]-seg[0];
    const p=new THREE.Mesh(new THREE.PlaneGeometry(len,H),surf(wallT,len,H,.6,tint)); p.position.set((seg[0]+seg[1])/2,H/2,Z0+.085); scene.add(p); }
  wall("x",18,X1,Z0,H,0,wallT,.6,.16);
  { const p=new THREE.Mesh(new THREE.PlaneGeometry(Z1-Z0,H),surf(wallT,Z1-Z0,H,.6,tint)); p.rotation.y=Math.PI/2; p.position.set(X0+.09,H/2,(Z0+Z1)/2); scene.add(p); }

  wall("z",Z0,Z1,X1,H,0,wallT,.6,.16);
  wall("x",X0,X1,Z1,H,0,wallT,.6,.16);
  // partitions
  wall("x",X0,17,8.4,H,0,wallT,.6,.14,[[15.3,16.3]]);     // living | bedroom, door
  wall("z",7.0,Z1,17,H,0,wallT,.6,.14);                    // bedroom | box room, and the stub closing the living-room corner
  wall("x",17,X1,7.0,H,0,wallT,.6,.14,[[19.6,20.7]]);     // kitchen | box room, door
  baseboard("x",X0,X1,Z1,-1); baseboard("z",Z0,Z1,X0,1); baseboard("z",Z0,Z1,X1,-1); baseboard("x",18,X1,Z0,1); baseboard("x",X0,16.05,Z0,1);
  // windows: bedroom and box room look north, the kitchen looks east over the sink
  for(const [x,z,ry,w,h,y] of[[15.2,Z1-.085,Math.PI,1.3,1.45,1.55],[21.2,Z1-.085,Math.PI,1.5,1.45,1.55],[X1-.085,4.85,-Math.PI/2,1.15,.9,1.75]]){
    const wnd=mkFlatWindow(w,h); wnd.position.set(x,y,z); wnd.rotation.y=ry; scene.add(wnd);
    interact(wnd,"The window",()=>say(null,"Rain on the glass. The city carries on below, lit and indifferent, exactly as it did the night she left.")); }
  { const rug=new THREE.Mesh(new THREE.PlaneGeometry(3.2,2.2),new THREE.MeshLambertMaterial({color:0x3a2e30})); rug.rotation.x=-Math.PI/2; rug.position.set(12.4,.012,6.2); scene.add(rug); }
}
/* entry: the telephone table just inside the door, the landline on it */
const telT=mkTable(.6,.42,.76,M.woodDark); at(telT,17.75,0,2.58,0); addCollider(17.75,2.58,.66,.48);
const phone7=mkPhone('8007'); at(phone7,17.75,.79,2.58,.3);
interact(phone7,"Eileen's landline",()=>{ openDial(); });
/* living: her books on the party wall */
const shelf7a=mkShelf(true); at(shelf7a,9.28,0,5.8,Math.PI/2); addCollider(9.28,5.8,.38,.97);
const shelf7b=mkShelf(true); at(shelf7b,9.28,0,6.85,Math.PI/2); addCollider(9.28,6.85,.38,.97);
const pageCheck=()=>{ if(collected.has("p10")&&collected.has("p34")&&collected.has("p56"))
  setObjective("All three pages. <b>Dial the number</b> — Eileen's landline."); };
interact(shelf7b,"Her books — one is bookmarked",()=>{ collectNote("p10"); AU.paper(); openNote("p10"); pageCheck(); });
{ const tab=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.085,.15),M.paper)); tab.position.set(9.5,1.32,6.75); tab.rotation.y=Math.PI/2; scene.add(tab); }
interact(shelf7a,"Full bookshelf",()=>say("THOMAS","Every spine is hers. This is what she looked like before me."));
/* dining table, two chairs (one pulled out, askew), his long note */
const dtable=mkTable(1.1,.8,.74); at(dtable,11.6,0,4.0); addCollider(11.6,4.0,1.15,.85);
const dc1=mkChair(); at(dc1,11.6,0,3.35,0); addCollider(11.6,3.35,.45,.45);
const dc2=mkChair(); at(dc2,11.95,0,4.78,Math.PI-.5); addCollider(11.95,4.78,.45,.45);
const grief=mkNote(); grief.position.set(11.6,.78,4.0); grief.rotation.z=.2; scene.add(grief);
interact(grief,"A long note in his handwriting",()=>{ collectNote("n_grief"); AU.paper(); openNote("n_grief"); });
/* the boxes she was packing, the one he keeps opening */
const pile2=mkBoxPile(5); at(pile2,14.7,0,4.6,-.4); addCollider(14.7,4.6,1.15,.95);
const lbl7=(t)=>decal(tex((g,s)=>{ g.clearRect(0,0,s,s); g.fillStyle="#3a3226"; g.font="bold 34px Courier New";
  g.textAlign="center"; g.fillText(t,s/2,s/2+12); },256),.34,.11);
{ const l3=lbl7("KITCHEN"); l3.position.set(14.45,.5,4.12); l3.rotation.y=Math.PI-.4; scene.add(l3);
  const tab=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.19,.14),M.paper)); tab.rotation.x=-Math.PI/2.3; tab.rotation.z=.4; tab.position.set(14.6,.74,4.5); scene.add(tab); }
interact(pile2,"Half-packed boxes",()=>{ collectNote("p34"); AU.paper(); openNote("p34"); pageCheck(); });
{ const ob=group(); const obm=box(.5,.34,.44,M.cardboard); obm.position.y=.17; ob.add(obm);
  for(const [fx,fr] of[[-.24,-1.9],[.24,1.9]]){ const flap=box(.22,.02,.44,new THREE.MeshLambertMaterial({color:0x5c4a30})); flap.position.set(fx,.36,0); flap.rotation.z=fr; ob.add(flap); }
  const cloth=box(.34,.06,.3,new THREE.MeshLambertMaterial({color:0x5a4a52})); cloth.position.set(-.04,.36,.02); cloth.rotation.y=.4; ob.add(cloth);
  const bk=box(.2,.05,.14,new THREE.MeshLambertMaterial({color:0x4a3428})); bk.position.set(.1,.39,-.06); bk.rotation.y=-.3; ob.add(bk);
  at(ob,14.0,0,5.9,.9); addCollider(14.0,5.9,.6,.6);
  interact(ob,"An opened box",()=>say("THOMAS","Her scarf. A paperback with her place still kept. I open a box, any box, and I look for her in it.")); }
/* the covered sofa against the bedroom wall, a chair alone facing the boxes, the floor lamp, loose papers */
{ const sofa=group(); const sheet=new THREE.MeshLambertMaterial({color:0x8f8878});
  const body=box(1.9,.62,.85,sheet); body.position.y=.34; sofa.add(body);
  const back=box(1.86,.48,.22,sheet); back.position.set(0,.7,-.32); back.rotation.x=-.12; sofa.add(back);
  for(const ax of[-.83,.83]){ const arm=box(.24,.28,.8,sheet); arm.position.set(ax,.66,0); sofa.add(arm); }
  const hem=box(1.98,.44,.88,new THREE.MeshLambertMaterial({color:0x746d5d})); hem.position.y=.2; sofa.add(hem);
  for(const fx of[-.5,.25,.7]){ const fold=box(.045,.52,.87,new THREE.MeshLambertMaterial({color:0x7d7666})); fold.position.set(fx,.32,0); sofa.add(fold); }
  at(sofa,12.4,0,7.8,Math.PI-.04); addCollider(12.4,7.8,2.05,.95);
  interact(sofa,"A sofa under a dust sheet",()=>say(null,"The sheet has settled into the shape beneath it. Nobody has sat here in a year, and the sheet remembers that too."));
  const lc=mkChair(); at(lc,13.1,0,5.9,2.2); addCollider(13.1,5.9,.45,.45);
  interact(lc,"A chair, alone in the room",()=>say("THOMAS","Facing the boxes. Someone sat here deciding what was worth keeping. Then stopped deciding."));
  const fl7=group(); { const pole=box(.04,1.5,.04,M.metalDark); pole.position.y=.75; fl7.add(pole);
    const base7=new THREE.Mesh(new THREE.CylinderGeometry(.16,.18,.04,10),M.metalDark); base7.position.y=.02; fl7.add(base7);
    const shade7=new THREE.Mesh(new THREE.CylinderGeometry(.14,.2,.24,10,1,true),new THREE.MeshLambertMaterial({color:0x6a5c42,side:THREE.DoubleSide})); shade7.position.y=1.56; fl7.add(shade7); }
  at(fl7,10.25,0,7.95,0); addCollider(10.25,7.95,.36,.36); }
const op=mkNote(); op.position.set(13.7,.005,3.2); op.rotation.z=1.2; scene.add(op);
interact(op,"Loose papers",()=>say(null,"Grocery lists. A dentist's number. The archaeology of an ordinary life."));
/* kitchen: the run along the east wall, her fridge with THE note, a small table with one cup */
const stove7=mkStove(); at(stove7,23.6,0,3.6,-Math.PI/2); addCollider(23.6,3.6,.66,.66);
const cs7=mkCounterSink(1.5); at(cs7,23.6,0,4.85,-Math.PI/2); addCollider(23.6,4.85,.66,1.52);
const fridge7=mkFridge(true); at(fridge7,23.6,0,6.4,-Math.PI/2); addCollider(23.6,6.4,.64,.77);
const fridgePaper=tex((c,s)=>{
  c.fillStyle='#bca875';c.fillRect(0,0,s,s);
  c.fillStyle='#432f22';
  for(const [row,width] of [82,95,71,89,49].entries())c.fillRect(13,34+row*14,width,4);
  c.fillRect(72,109,37,3);
},128);
const fnote=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.20,.25),lam(0x968d79,{map:fridgePaper})),0xb39b62);
fnote.material.specular.setHex(0x020202);
put(fnote,box(.214,.264,.005,M.woodDark),0,0,-.005);
fnote.rotation.z=.059;
fnote.position.set(23.265,1.35,6.4); fnote.rotation.y=-Math.PI/2; scene.add(fnote);
{ const mag=new THREE.Mesh(new THREE.CylinderGeometry(.015,.015,.01,8),new THREE.MeshLambertMaterial({color:0x7a2a22})); mag.rotation.z=Math.PI/2; mag.position.set(23.255,1.43,6.4); scene.add(mag); }
interact(fnote,"A note on the fridge",()=>{ collectNote("n_fridge"); AU.paper(); openNote("n_fridge");
  if(!(collected.has("p10")&&collected.has("p34")&&collected.has("p56")))
    setObjective("Her numbered pages: <b>the bookshelf · the half-packed boxes · the jammed drawer.</b> All in this flat."); });
interact(fridge7,"Her refrigerator",()=>say(null,"Unplugged. Propped open with a spoon so it wouldn't grow anything. She thought of things like that."));
{ const kt7=mkTable(.8,.8,.72); at(kt7,20.4,0,4.5); addCollider(20.4,4.5,.85,.85);
  const kc7=mkChair(); at(kc7,20.4,0,5.25,Math.PI); addCollider(20.4,5.25,.45,.45);
  at(mkCup(),20.25,.745,4.45); }
/* bedroom: stripped bed under the window wall, TWO nightstands (page 56 in one), the wardrobe open and empty */
const bed7=mkBed(true); at(bed7,12.6,0,12.05,0); addCollider(12.6,12.05,1.1,2.05);
const ns7a=mkNightstand(); at(ns7a,11.7,0,12.85,Math.PI); addCollider(11.7,12.85,.5,.5);
const ns7b=mkNightstand(); at(ns7b,13.5,0,12.85,Math.PI); addCollider(13.5,12.85,.5,.5);
interact(ns7a,"Nightstand — the drawer is stuck",()=>{ AU.burst(.2,400,.3,1); collectNote("p56"); openNote("p56"); pageCheck(); });
{ const tab=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.15,.075),M.paper)); tab.position.set(11.7,.52,12.58); tab.rotation.y=Math.PI; scene.add(tab); }
interact(ns7b,"Nightstand",()=>say(null,"Both of them, here. Nobody took one away in this flat."));
const ward7=mkWardrobe(true,true); at(ward7,9.42,0,10.6,Math.PI/2); addCollider(9.42,10.6,.68,1.42);
interact(ward7,"Wardrobe, open and empty",()=>say(null,"Hangers. Dust. The shape of clothes that left."));
/* box room: what she had already packed, and her desk under the window */
const pile1=mkBoxPile(5); at(pile1,23.15,0,8.4,.3); addCollider(23.15,8.4,1.15,1.0);
{ const l1=lbl7("BOOKS"); l1.position.set(22.95,.5,7.85); l1.rotation.y=Math.PI+.3; scene.add(l1);
  const l2=lbl7("WINTER"); l2.position.set(23.4,.85,8.3); l2.rotation.y=Math.PI+.3; scene.add(l2); }
interact(pile1,"Boxes against the wall",()=>say(null,"Taped, labeled in her hand: KITCHEN — BOOKS — WINTER. The move into 8001, after they married. She never unpacked the last of these."));
for(const [x,z,r,n] of[[23.15,10.0,-.2,4],[17.9,8.3,.5,3],[17.9,9.8,-.3,5],[18.4,12.45,.2,4]]){ const pb=mkBoxPile(n); at(pb,x,0,z,r); addCollider(x,z,1.15,1.0); }
{ const desk=mkTable(1.3,.62,.75,M.woodDark); at(desk,21.2,0,12.75); addCollider(21.2,12.75,1.35,.66);
  const dch=mkChair(); at(dch,21.2,0,12.05,0); addCollider(21.2,12.05,.45,.45);
  const p2=mkNote(); p2.position.set(21.0,.76,12.7); p2.rotation.z=.4; scene.add(p2);
  interact(desk,"Her desk",()=>say(null,"Cleared, except for a ring where a cup stood every morning. She always sat facing the window.")); }
/* NO ceiling light in 8007 — the windows and the fridge are all it has. */

/* reward drop items (hidden until dialed) */
const piece1=mkPiece(); piece1.scale.setScalar(1.32); piece1.position.set(17.0,.03,3.4); piece1.visible=false; scene.add(piece1);
const keyR=mkKey(); keyR.scale.setScalar(1.28); keyR.position.set(17.5,.03,3.5); keyR.rotation.y=1; keyR.visible=false; scene.add(keyR);
// The cut brass shares the same beam response as the paper clues.
for(const pickup of [keyR,piece1]){
  const brass=pickup.children[0].material;
  const finish=torchClue(pickup.children[0],0xd49b4c).material;
  pickup.children.forEach(part=>{if(part.material===brass)part.material=finish;});
}
const ixPiece=interact(piece1,"Take Puzzle Piece #1",()=>{ piece1.visible=false; ixPiece.enabled=false; give("piece1","🧩","PIECE #1"); checkObjective(); }); ixPiece.enabled=false;
const ixKey=interact(keyR,"Take the Old Restock key",()=>{ keyR.visible=false; ixKey.enabled=false; give("key_restock","🗝","RESTOCK"); checkObjective(); }); ixKey.enabled=false;

/* The Figure (glimpse after puzzle solved, corridor west end) */
const figure=mkFigure(); figure.position.set(1.2,0,1.1); figure.visible=false; _sceneAdd(figure);
const figureGlow=new THREE.PointLight(0xb4c2d2,0,7,1.4);
figureGlow.position.set(0,1.5,.4); figure.add(figureGlow);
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
  if(TONIGHT_PAGES.includes(id)&&!TONIGHT_PAGES.some(n=>collected.has(n)))later(()=>say("THOMAS","My handwriting. Tonight, written down already. I don't remember writing it.",5200),500); collected.add(id); toast(touchDevice.matches?"Journal updated":"Journal updated — "+keyName("journal")); renderJournal(); }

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

/* ---------------- Speech, objectives and overlays ---------------- */
let hintTimer=null, speech=null, lastLine="", caption=null;
function renderCaption(){
  const el=$("speechCaption");
  el.textContent=caption&&SET[caption.channel]?caption.text:"";
}
function clearCaption(){caption=null; renderCaption();}
function say(who,text,dur,after){
  if(phoneTalking&&!after)return;
  const speaker=speakerKey(who), id=lineId(who,text);
  if(!after&&lastLine===id)return;
  lastLine=id;
  speech?.stop(.025);
  clearCaption();
  const channel=speaker==="NARRATOR"?"narration":"dialogue";
  const line={channel,text:(who?who+" — ":"")+text.replace(/<[^>]+>/g,"")};
  function start(){caption=line; renderCaption();}
  function finish(){if(caption===line)clearCaption();}
  function fallback(){
    start();
    later(()=>{finish(); if(after)after();},dur||Math.max(2600,text.length*55));
  }
  speech=recordings.play("/audio/voice/"+id+".mp3",{
    volume:.8,phone:speaker==="EILEEN",voice:channel,onStart:start,
    onEnd:()=>{finish(); if(after)later(after,250);},onError:fallback,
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
function toast(t){ const el=$("toast"); if(touchDevice.matches&&el.childElementCount>=2)el.firstElementChild.remove(); const d=document.createElement("div"); d.textContent=t; d.className="fadein"; el.appendChild(d); later(()=>d.remove(),3800); }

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
  if(ev.repeat)return;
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
  [/dropped from the music box/,["Look at the foot of the music box."]],
  [/music box|chime is afloat/,["Four chimes are scattered across the roof. Two notes, one in the restock room and one beside the roof door, give their order.","One chime lies in the dry water tank. The three valves fill it if they are turned in the order the roof-door note gives.","Valves: second, first, third. Chimes: the meter, the wall, the tank, the parapet."]],
  [/ledge/,["It is where the parapet turns, at the far corner of the roof."]],
  [/face-down frame|restore the photograph/,["In 8001's living room, by the bookshelf.","Fit the photograph from the roof door into the frame."]],
  [/safe/,["In 8001's bedroom, inside the wardrobe."]],
  [/Board the train|waiting on the platform/,["Walk along the platform to her, then to the open train doors."]],
  [/^The subway,/,["Follow the street to the green SUBWAY sign."]],
  [/^The front doors/,["Leave the lobby through the front doors, then follow the street to the green SUBWAY sign."]],
  [/metro|subway|front doors/,["Elevator to G, out through the front doors, then to the far end of the street under the green SUBWAY sign."]],
  [/Step off the train/,["Follow the WAY OUT sign along the platform to the street exit."]],
  [/front steps/,["Haldane Court is the lit doorway at the far end of the street."]],
];
let hintKey="", hintLevel=0;
function showHint(){
  const h=HINTS.find(([re])=>re.test(curObjective));
  const list=h?h[1]:["Read the objective at the top of the screen, and open the journal for what Thomas has found so far."];
  if(hintKey!==curObjective){ hintKey=curObjective; hintLevel=0; }
  const txt=list[Math.min(hintLevel,list.length-1)]; hintLevel++;
  const el=$("hintText"); clearTimeout(hintTimer);
  el.textContent=txt; hintTimer=later(()=>el.textContent="",Math.max(4000,txt.length*60));
  return txt;
}
const padPrev={}, padMove=[0,0], touchMove=[0,0]; let padRun=false;
let touchRun=false, touchReset=()=>{};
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
  padMove[0]=touchMove[0]; padMove[1]=touchMove[1]; padRun=touchRun;
  const nav=win.navigator; if(!nav||!nav.getGamepads)return;
  let p=null; try{ for(const g of nav.getGamepads())if(g&&g.connected){ p=g; break; } }catch{ return; }
  if(!p)return;
  const dz=v=>Math.abs(v||0)<.18?0:v;
  padMove[0]+=dz(p.axes[0]); padMove[1]+=dz(p.axes[1]);
  if(running&&!uiOpen){ player.yaw-=dz(p.axes[2])*dt*2.6; player.pitch=Math.max(-1.45,Math.min(1.45,player.pitch-dz(p.axes[3])*dt*1.9)); }
  const btn=(i,a)=>{ const d=!!(p.buttons[i]&&p.buttons[i].pressed); if(d&&!padPrev[i])padAct(a); padPrev[i]=d; };
  btn(0,"use"); btn(1,"back"); btn(2,"torch"); btn(3,"journal"); btn(8,"hint"); btn(9,"pause");
  padRun||=!!((p.buttons[10]&&p.buttons[10].pressed)||(p.buttons[7]&&p.buttons[7].value>.4));
}
/* Touch: drag on the left half to walk, on the right half to look; the buttons do the rest. */
{ let tMove=null, tLook=null; const cv=$("c"), runButton=$("touchRun");
  const setTouchRun=on=>{touchRun=on; runButton.setAttribute?.("aria-pressed",String(on));};
  touchReset=()=>{tMove=tLook=null; touchMove[0]=touchMove[1]=0; if(touchRun)setTouchRun(false);};
  addEventListener("blur",touchReset);
  const each=(e,fn)=>{ for(let i=0;i<e.changedTouches.length;i++)fn(e.changedTouches[i]); };
  listen(cv,"touchstart",e=>{
    if(!running||uiOpen||travelLock||ride.active||player.seated)return;
    e.preventDefault(); root.classList?.add("touch-input");
    each(e,t=>{
      if(t.clientX<win.innerWidth/2){if(!tMove)tMove={id:t.identifier,x:t.clientX,y:t.clientY};}
      else if(!tLook)tLook={id:t.identifier,x:t.clientX,y:t.clientY};
    });
  },{passive:false});
  listen(cv,"touchmove",e=>{ e.preventDefault(); each(e,t=>{
    if(tMove&&t.identifier===tMove.id){
      const dx=t.clientX-tMove.x, dy=t.clientY-tMove.y, distance=Math.hypot(dx,dy);
      const strength=THREE.MathUtils.smoothstep(distance,6,48);
      touchMove[0]=distance?dx*strength/distance:0; touchMove[1]=distance?dy*strength/distance:0;
    }
    else if(tLook&&t.identifier===tLook.id){ if(!uiOpen){ player.yaw-=(t.clientX-tLook.x)*.005; player.pitch=Math.max(-1.45,Math.min(1.45,player.pitch-(t.clientY-tLook.y)*.005)); } tLook.x=t.clientX; tLook.y=t.clientY; } }); },{passive:false});
  const end=e=>each(e,t=>{ if(tMove&&t.identifier===tMove.id){ tMove=null; touchMove[0]=touchMove[1]=0; } if(tLook&&t.identifier===tLook.id)tLook=null; });
  listen(cv,"touchend",end); listen(cv,"touchcancel",end);
  root.querySelectorAll("#touchUI [data-touch]").forEach(b=>listen(b,"click",()=>{
    if(b===runButton)setTouchRun(!touchRun); else padAct(b.dataset.touch);
  }));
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
const ride={active:false,t:0,scroll:0,skipAt:0,fx:null,wall:null,lamps:[],glow:null,stopped:false,done:false};
const motionPreference=win.matchMedia?.("(prefers-reduced-motion: reduce)");
const reducedMotion=()=>!!motionPreference?.matches;
const easeBeat=(time,from,to)=>THREE.MathUtils.smoothstep(time,from,to);
// Shot times share the same clock as speech and braking. Hold each composition
// long enough to read the carriage, the reflection and finally the bag.
const RIDE_KEYS=[
  [0,-1.31,-.045],[8,-1.11,-.04],[13,.83,-.13],[19,.97,-.137],
  [23,.13,.02],[29,.02,.014],[34,-.052,-.915],[40,-.07,-.979],
  [44,-.35,-.046],[48,-.8,-.026],[52,-1.01,-.075],
];
const RIDE_BRAKE=44, RIDE_DIST=55, RIDE_SPEED=14, RIDE_T=2*RIDE_DIST/RIDE_SPEED;   // constant-deceleration stop
function buildRideFx(){ if(ride.fx)return; const g=ride.fx=new THREE.Group();
  const skip=document.createElement("button"); skip.id="cineSkip";
  skip.textContent=touchDevice.matches?"SKIP":keyName("use")+" · SKIP";
  skip.onclick=()=>finishRide(); root.appendChild(skip);
  // Thomas's hands on the folded pharmacy bag, seen from his seat.
  { const lap=ride.lap=group(),coat=lam(0x353842),paper=lam(0xbeb497),skin=lam(0xa88e75);
    for(const side of [-1,1]){
      const x=side*.132;
      put(lap,pad(.174,.146,.484,coat),x,0,-.181);
      oval(lap,coat,x,-.022,-.391,.087,.082,.084);
      rod(lap,[x,-.02,-.392],[x,-.376,-.428],.073,coat);
      rod(lap,[side*.235,.187,.018],[side*.156,.113,-.236],.065,coat);
      oval(lap,skin,side*.134,.126,-.27,.046,.041,.071);
      oval(lap,skin,side*.103,.155,-.266,.019,.016,.045).rotation.y=-side*.45;
    }
    const bag=put(lap,group(),0,.161,-.294,.24,.08,-.035);
    put(bag,pad(.227,.18,.114,paper),0,0,0);
    put(bag,box(.23,.038,.094,lam(0xa79a7d)),0,.096,0);
    const label=put(bag,group(),0,.117,0,-Math.PI/2);
    propLabel(label,"PHARMACY",.178,.056,0,0,0);
    const brass=wetMat(lam(0xb9a36a),.23,27);
    put(lap,new THREE.Mesh(new THREE.TorusGeometry(.03,.005,6,14),brass),-.099,.089,-.41,Math.PI/2);
    for(const a of [-.4,.45])put(lap,box(.014,.008,.078,brass),-.099+Math.sin(a)*.054,.088,-.41+Math.cos(a)*.054,0,a);
    lap.position.set(-4,1.026,.36); lap.visible=false; arrTrain.add(lap);
    const readingLight=put(lap,new THREE.PointLight(0xffd6a0,.58,1.42,1.5),.23,.62,-.18);
    ride.readingLight=readingLight;
  }
  const wt=tex((c,s)=>{ c.fillStyle="#0c0e10"; c.fillRect(0,0,s,s); for(let x=0;x<s;x+=32){ c.fillStyle="#14171a"; c.fillRect(x,0,5,s); }
    c.fillStyle="#1c2024"; c.fillRect(0,s*.3,s,3); c.fillRect(0,s*.36,s,2); c.fillRect(0,s*.72,s,5); grime(c,s,18,.5); speck(c,s,90,"rgba(70,76,80,.5)"); },128);
  wt.repeat.set(10,1); ride.wall=new THREE.Mesh(new THREE.PlaneGeometry(64,3.6),new THREE.MeshBasicMaterial({map:wt,fog:false})); ride.wall.position.set(0,1.5,-2.0); g.add(ride.wall);
  for(let i=0;i<8;i++){ const l=box(1.1,.12,.04,new THREE.MeshBasicMaterial({color:0xffdca8,fog:false})); l.position.set(0,1.82,-1.96); g.add(l); ride.lamps.push(l); }
  ride.glow=new THREE.PointLight(0xffd0a0,0,6.5,1.5); g.add(ride.glow);
  g.visible=false; _sceneAdd(g); }
function startRide(){
  buildRideFx();
  Object.assign(ride,{active:true,t:0,scroll:0,stopped:false,done:false,skipAt:performance.now()+1500});
  setZone("arrival"); player.seated=true; canStand=false; player.yaw=0; player.pitch=0; torchOn=false; keys.KeyE=false;
  setArrDoor(0); setObjective("…"); ride.lap.visible=true; root.classList.add("cine"); $("cineSkip").classList.remove("on");
  syncAmbience();
  $("fader").style.transition="opacity 2400ms"; later(()=>{ $("fader").style.opacity=0; },350);
  ride.cues=[
    [1.2,()=>say(null,"The last train of the night. Eleven stops, and he has been its only passenger for nine of them.",5600)],
    [13.6,()=>say(null,"Empty seats, each one still holding the shape of someone who got off.",4600)],
    [23.6,()=>say(null,"A year since Eileen. He still rides the line that runs under her street.",4800)],
    [34.6,()=>say("THOMAS","A prescription. A set of keys. Nothing else in these pockets worth the name.",4400)],
    [RIDE_BRAKE+1.5,()=>{setLoop("train",false); setLoop("station",true); AU.trainArrive(); say(null,"Haldane. End of the line.",3600);}],
  ];
  rideTick(0);
}
function rideTick(dt){ if(!ride.active)return; ride.t+=dt; const t=ride.t;
  if(!ride.done&&keys.KeyE&&performance.now()>ride.skipAt){ keys.KeyE=false; finishRide(); return; }
  while(ride.cues.length&&t>=ride.cues[0][0])ride.cues.shift()[1]();
  const still=reducedMotion();
  // where the train is: cruising deep in the tunnel, then one constant-deceleration stop at the platform
  const u=Math.max(0,Math.min(1,(t-RIDE_BRAKE)/RIDE_T)), v=t<RIDE_BRAKE?RIDE_SPEED:RIDE_SPEED*(1-u);
  arrTrain.position.x=911-RIDE_DIST*(1-u)*(1-u); ride.scroll+=v*dt;
  // his seat, and a little of the ride in his spine
  const jolt=still?0:(Math.sin(t*9.1)*.004+Math.sin(t*23)*.002)*(v/RIDE_SPEED);
  seatPos={x:arrTrain.position.x-4,y:TRAIN_FLOOR+1.2+jolt*(v>0?1:0),z:arrTrain.position.z+.36*arrTrain.scale.z}; player.x=seatPos.x; player.z=seatPos.z;
  // where he looks
  let k=0; while(k<RIDE_KEYS.length-2&&t>RIDE_KEYS[k+1][0])k++;
  const A=RIDE_KEYS[k],B=RIDE_KEYS[k+1],e=still?Number(t>=(A[0]+B[0])/2):easeBeat(t,A[0],B[0]);
  player.yaw=THREE.MathUtils.lerp(A[1],B[1],e);
  player.pitch=THREE.MathUtils.lerp(A[2],B[2],e);
  ride.readingLight.intensity=.17+.45*easeBeat(t,30,34)*(1-easeBeat(t,40,44));
  // the tunnel going by, until the station takes over
  const g=ride.fx; g.visible=seatPos.x<897; g.position.set(seatPos.x,0,7.3);
  ride.wall.material.map.offset.x=(ride.scroll/6.4)%1;
  ride.lamps.forEach((l,i)=>{ l.position.x=((i*8-ride.scroll)%64+64)%64-32; });
  const near=ride.lamps.reduce((a,l)=>Math.abs(l.position.x)<Math.abs(a.position.x)?l:a); ride.glow.position.set(near.position.x,2.0,-1.3);
  ride.glow.intensity=g.visible&&!still?1.5*Math.max(0,1-Math.abs(near.position.x)/5):0;
  // stopped: chime, doors, and he is on his feet in the doorway
  if(u>=1&&!ride.stopped){ ride.stopped=true; ride.t0=t; try{ AU.doorChime(); }catch(e){} }
  if(ride.stopped){ setArrDoor(Math.min(1,Math.max(0,(t-ride.t0-.7)/1.1))); if(t-ride.t0>2.4&&!ride.done){ ride.done=true; fadeTo(()=>finishRide(),500); } }
  $("cineSkip").classList.toggle("on",performance.now()>ride.skipAt&&!ride.stopped);
}

function finishRide(){
  if(!ride.active)return;
  ride.active=false; ride.done=true; clearTimeline(); speech?.stop(.1); clearCaption();
  ride.fx.visible=false; ride.lap.visible=false;
  root.classList.remove("cine"); $("cineSkip").classList.remove("on");
  arrTrain.position.x=911; $("hintText").textContent=""; $("fader").style.opacity=0;
  startArrival();
}

function beginGame(){
  if(storageOK&&!SET.calibrated&&$("calibOverlay")){ openCalib(()=>{ enterPlayMode(); startRide(); }); return; }
  enterPlayMode();
  startRide();
}
/* beat 1 — arrival: the last train pulls in, doors open, step onto the platform */
function startArrival(){
  setZone("arrival"); player.seated=false; canStand=true; player.floorY=0;
  player.x=911; player.z=6.5; player.yaw=0; player.pitch=0; setArrDoor(1);   // facing the open train doors
  AU.doorHiss();
  say(null,"The last train. It lets him out into a station the colour of an old bruise. Nobody else gets off.",6200);
  setObjective("Step off the train. <b>Find the way up to the street.</b>");
  // doors are already open on arrival; close them a beat after the player would step off
  later(()=>{ if(curZone==="arrival")AU.doorChime(); },3600);
}
$("startBtn").onclick=beginGame;
$("landing")?.style.setProperty?.("--ldhero","url("+BASE+"/art/hero.jpg)");


let ringing=false, phoneTalking=false;
function standUp(){ player.seated=false; player.x=2.35; player.z=6.15; setObjective("The telephone is ringing. <b>Answer it.</b>");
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
const GS={heardEntrances:{},elevG:false,elev21:false,restockUnlocked:false,generatorOn:false,boxPhase:false,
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
function mkDumpster(){
  const g=group(),paint=wetMat(lam(0x334d3e),.22,17),rubber=lam(0x17221e);
  g.add(profile([[-.72,.127],[.72,.127],[.794,.874],[-.794,.874]],.79,paint,.009));
  put(g,pad(1.655,.082,.854,paint),0,.869,0);
  for(const side of [-1,1]){
    const lid=put(g,pad(.808,.068,.855,rubber),side*.414,.944,0,.057);
    for(const x of [-.26,0,.26])put(lid,pad(.054,.042,.66,paint),x,.042,0);
    put(g,box(.24,.055,.066,M.metalDark),side*.414,.91,.444);
  }
  return dressProp(g,"dumpster");
}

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

function mkCrate24(){
  const g=group(),wood=lam(0xffffff,{map:TEX.crate});
  // The lid moves independently. Leave a real cavity in the box when it opens.
  for(const side of [-1,1]){
    put(g,box(.62,.55,.044,wood),0,.275,side*.288);
    put(g,box(.044,.55,.532,wood),side*.288,.275,0);
  }
  put(g,box(.54,.044,.54,M.woodDark),0,.03,0);
  const lid=put(g,box(.64,.06,.64,wood),0,.575,0);
  for(const x of [-.261,.261])put(lid,box(.046,.021,.64,M.metalDark),x,.036,0);
  g.userData.lid=lid; return dressProp(g,"crate");
}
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
 const pivot=put(g,group(),0,.27,-.17,-1.79);
 put(pivot,pad(.49,.034,.34,wood),0,0,.17);
 // The underside faces the player once the lid passes vertical.
 put(pivot,pad(.436,.012,.291,gold),0,-.02,.17);
 put(pivot,pad(.413,.012,.267,wood),0,-.028,.17);
 propLabel(pivot,'OUR SONG',.263,.075,0,-.036,.17).rotation.x=Math.PI/2;
 for(const side of [-1,1]){
   rod(g,[side*.112,.267,-.163],[side*.194,.267,-.163],.014,gold);
   put(g,box(.023,.108,.077,gold),side*.151,.121,-.027);
 }
 const drum=put(g,group(),0,.159,-.027);
 g.userData.drum=drum;
 put(drum,cylinder(.049,.049,.277,20,gold),0,0,0,0,0,Math.PI/2);
 put(g,box(.294,.025,.028,gold),0,.166,.104);
 for(let i=0;i<16;i++){
   const x=-.13+i*.017,a=i*2.4;
   put(g,box(.008,.006,.081,gold),x,.171,.063);
   oval(drum,gold,x,.049*Math.cos(a),.049*Math.sin(a),.005,.006,.006);
 }
 rod(g,[.23,.13,0],[.29,.13,0],.009,gold);rod(g,[.29,.13,0],[.29,.2,0],.009,gold);rod(g,[.29,.2,0],[.34,.2,0],.012,wood);
 propPart(g,.055,.042,.012,0,.2,.18,gold);return g;
}

function mkNode(){const g=group(),gold=new THREE.MeshPhongMaterial({color:0xc9b17a,emissive:0x282216,shininess:48});
 const d=new THREE.Mesh(new THREE.CylinderGeometry(.105,.105,.025,20),gold);d.rotation.x=Math.PI/2;g.add(d);
 const rim=new THREE.Mesh(new THREE.TorusGeometry(.087,.008,6,20),gold);rim.position.z=.02;g.add(rim);
 put(g,cylinder(.073,.073,.009,20,M.metalDark),0,0,.017,Math.PI/2);
 oval(g,gold,0,0,.023,.057,.057,.026);
 put(g,cylinder(.015,.015,.016,6,M.metalDark),0,0,.052,Math.PI/2);
 return g;}


function mkValve(){const g=group();
 rod(g,[0,0,0],[0,.72,0],.047,M.metal);for(const y of[.12,.58]){const flange=new THREE.Mesh(new THREE.CylinderGeometry(.077,.077,.035,10),M.metalDark);flange.position.y=y;g.add(flange);}
 const bronze=wetMat(lam(0xad8952),.31,27);
 put(g,cylinder(.104,.071,.137,8,bronze),0,.431,0);
 put(g,cylinder(.071,.104,.064,8,bronze),0,.531,0);
 put(g,cylinder(.07,.07,.053,6,bronze),0,.648,0);
 const wheel=new THREE.Group();wheel.position.y=.76;g.add(wheel);g.userData.wheel=wheel;
 const red=new THREE.MeshPhongMaterial({color:0x944632,shininess:18});const ring=new THREE.Mesh(new THREE.TorusGeometry(.13,.019,7,16),red);ring.rotation.x=Math.PI/2;wheel.add(ring);
 put(wheel,cylinder(.043,.043,.052,10,red),0,0,0);
 put(wheel,cylinder(.026,.026,.024,6,bronze),0,.034,0);
 for(let i=0;i<4;i++){const a=i*Math.PI/2;rod(wheel,[0,0,0],[Math.cos(a)*.12,0,Math.sin(a)*.12],.012,red);}
 return g;}


function mkSafe(){const g=group(),steel=new THREE.MeshPhongMaterial({color:0x60665e,shininess:20});
 propPart(g,.6,.04,.55,0,.025,0,steel);propPart(g,.6,.04,.55,0,.575,0,steel);propPart(g,.04,.55,.55,-.28,.3,0,steel);propPart(g,.04,.55,.55,.28,.3,0,steel);propPart(g,.55,.55,.035,0,.3,-.26,steel);
 const brass=wetMat(lam(0xb7a16c),.44,40),velvet=lam(0x60282c);
 const hinge=put(g,group(),-.259,.3,.303);
 g.userData.door=hinge;
 const door=put(hinge,pad(.513,.51,.063,steel),.259,0,0);
 for(const y of [-.162,.162])put(g,cylinder(.024,.024,.109,10,M.metalDark),-.259,.3+y,.303);
 put(door,pad(.453,.449,.021,M.metalDark),0,0,.033);
 put(door,pad(.423,.416,.018,steel),0,0,.047);
 put(door,cylinder(.104,.104,.023,24,brass),-.039,.025,.066,Math.PI/2);
 const dial=torchClue(cylinder(.083,.083,.024,24,M.metalDark),0x857359);
 put(door,dial,-.039,.025,.086,Math.PI/2);
 // The four lobes correspond to the assembled key.
 for(let i=0;i<4;i++){
   const a=i*Math.PI/2;
   put(door,box(.028,.052,.006,M.black),-.039+Math.sin(a)*.022,.025+Math.cos(a)*.022,.101,0,0,-a);
   put(door,cylinder(.015,.015,.007,10,M.black),-.039+Math.sin(a)*.048,.025+Math.cos(a)*.048,.101,Math.PI/2);
 }
 for(const y of [-.091,.091])rod(door,[.131,y,.052],[.131,y,.126],.018,brass);
 rod(door,[.131,-.096,.126],[.131,.096,.126],.019,brass);
 // The tray comes forward with the open door so its contents can be seen from standing height.
 const tray=put(g,group(),0,0,0);
 g.userData.tray=tray;
 put(tray,box(.49,.018,.47,velvet),0,.055,.01);
 put(tray,box(.493,.025,.018,brass),0,.062,.243);
 const letter=put(tray,pad(.242,.01,.15,M.paper),-.086,.079,.144,0,.12);
 put(letter,profile([[-.117,.067],[.117,.067],[0,-.015]],.002,lam(0xc1b596)),0,.007,0,-Math.PI/2);
 put(letter,cylinder(.016,.016,.005,10,velvet),0,.011,.004);
 put(tray,mkFrame(TEX.photo,.174,.213),-.125,.122,-.038,-1.106,.18);
 put(tray,pad(.125,.049,.107,velvet),.15,.092,.149);
 put(tray,pad(.118,.019,.098,M.cloth),.15,.116,.149);
 put(tray,pad(.125,.098,.029,velvet),.15,.155,.087,-.25);
 put(tray,new THREE.Mesh(new THREE.TorusGeometry(.026,.005,7,18),brass),.15,.143,.144,-.21);
 oval(tray,M.white,.15,.17,.138,.009,.008,.008);
 const stem=lam(0x767043),petal=lam(0xb27558);
 rod(tray,[.013,.072,-.093],[.145,.113,.019],.004,stem);
 oval(tray,stem,.074,.096,-.041,.039,.011,.012).rotation.y=.34;
 for(let i=0;i<5;i++){
   const a=i*Math.PI*.4;
   oval(tray,petal,.145+.022*Math.cos(a),.113,.019+.022*Math.sin(a),.021,.011,.014).rotation.y=-a;
 }
 oval(tray,brass,.145,.122,.019,.013,.009,.013);
 return g;}



/* ════════ ZONE: STREET (beat 4 + Ending B exit) ════════ */
/* ════════ ZONE: ARRIVAL — the last train in (opening) ════════ */
const TRAIN_SY=1.22, TRAIN_Y=-.63, TRAIN_FLOOR=.58*TRAIN_SY+TRAIN_Y+.05;   // walkable floor level, world units
function fitTrain(g){ g.scale.y=TRAIN_SY; g.position.y=TRAIN_Y; }
/* ── rolling stock: shared detailing for both trains ──
   The carriages were plain extrusions. This adds what makes a box read as a train: a turned
   roof with equipment pods, bogies, gangway bellows, a cab end with a destination blind and
   lamps, rub rails, and an interior with seat backs, grab poles and straps.
   The platform side is -z; +x is the trailing end. o = {cars:[centre x], carLen, hz, roofY, doors:[x], seats:[x], seatZ, blind} */
// Platform-side panels end at each door jamb, including the painted trim.
function trainSide(g,left,right,doors,height,depth,y,z,material){
  let from=left;
  for(const to of [...doors.filter(x=>x>left&&x<right).map(x=>x-.60),right]){
    if(to>from)put(g,box(to-from,height,depth,material),(from+to)/2,y,z);
    from=to+1.20;
  }
}
const gripGeo=new THREE.TorusGeometry(.062,.012,6,12);
const gripMat=new THREE.MeshLambertMaterial({color:0xb7ac8b});
function grabHandle(parent,x,y,z,angle=0){
  const grip=put(parent,group(),x,y,z,0,angle);
  put(grip,box(.029,.171,.015,M.metalDark),0,-.083,0);
  put(grip,new THREE.Mesh(gripGeo,gripMat),0,-.211,0);
}
function dressTrain(g,o){ const dk=lam(0x23292d), roofM=lam(0x3a4246), hz=o.hz, first=o.cars[0]-o.carLen/2, last=o.cars[o.cars.length-1]+o.carLen/2;
  for(const cx of o.cars){
    for(const sz of[-1,1])put(g,box(o.carLen,.12,.4,roofM),cx,o.roofY+.16,sz*(hz-.2),sz*.5);          // turned-down roof shoulders
    put(g,box(o.carLen-.3,.08,hz*1.25,roofM),cx,o.roofY+.24,0);
    for(const px of[-.26,.26]){ put(g,box(1.7,.16,.86,dk),cx+px*o.carLen,o.roofY+.34,0);                // equipment pods
      for(let i=0;i<5;i++)put(g,box(.04,.165,.8,M.black),cx+px*o.carLen-.6+i*.3,o.roofY+.34,0); }
    for(const bx of[-.32,.32]){ const x=cx+bx*o.carLen;                                                  // bogies
      put(g,box(1.9,.2,hz*1.5,dk),x,.02,0);
      for(const wx of[-.6,.6])for(const sz of[-1,1]){ put(g,cylinder(.3,.3,.14,12,M.black),x+wx,-.08,sz*(hz-.3),Math.PI/2);
        put(g,cylinder(.14,.14,.15,8,M.metal),x+wx,-.08,sz*(hz-.3),Math.PI/2); } }
    put(g,box(o.carLen*.36,.3,hz*1.2,dk),cx,.04,0);                                                      // underfloor equipment case
    put(g,box(o.carLen,.05,.04,dk),cx,2.1,-(hz+.03)); trainSide(g,cx-o.carLen/2,cx+o.carLen/2,o.doors,.07,.05,.98,-(hz+.035),dk);   // cant rail, rub rail
  }
  for(let i=0;i<o.cars.length-1;i++)put(g,box(o.cars[i+1]-o.cars[i]-o.carLen+.12,1.95,hz*1.45,M.black),(o.cars[i]+o.cars[i+1])/2,1.3,0);   // gangway bellows
  // cab ends: leading (-x) shows white, trailing (+x) shows red
  for(const [x,dir,lamp] of[[first,-1,0xfff0d0],[last,1,0xb02018]]){
    put(g,box(.14,2.0,hz*2,lam(0x4a5358)),x+dir*.05,1.36,0);
    put(g,box(.03,.62,hz*2-.5,lam(0x10181e)),x+dir*.125,1.72,0);
    put(g,box(.03,.9,.07,dk),x+dir*.13,1.6,0);                                                            // centre pillar
    const bl=new THREE.Mesh(new THREE.PlaneGeometry(hz*1.2,.2),new THREE.MeshBasicMaterial({map:tex((c,s)=>{ c.fillStyle="#0a0a08"; c.fillRect(0,0,s,s);
      c.fillStyle="#e8a838"; c.font="bold 38px Courier New"; c.textAlign="center"; c.fillText(o.blind,s/2,s/2+13); },256)}));
    bl.material.map.repeat.set(1,.3); bl.material.map.offset.set(0,.35); put(g,bl,x+dir*.126,2.2,0,0,dir*Math.PI/2);
    const lens=new THREE.MeshBasicMaterial({color:lamp});
    for(const side of [-1,1]){
      const z=side*(hz-.34);
      put(g,cylinder(.151,.151,.094,12,dk),x+dir*.147,.95,z,0,0,Math.PI/2);
      put(g,cylinder(.105,.105,.032,12,lens),x+dir*.199,.95,z,0,0,Math.PI/2);
      rod(g,[x+dir*.158,1.394,side*.18],[x+dir*.158,1.74,side*(hz-.385)],.018,dk);
    }
    put(g,box(.3,.16,.3,dk),x+dir*.24,.42,0); put(g,box(.2,.5,hz*1.7,dk),x+dir*.1,.3,0);                  // coupler, buffer beam
  }
  // interior
  // grab poles run floor-to-ceiling and the roof rail sits tight under the roof, so nothing floats or ends short
  const ceilY=o.roofY-.14, floorY=.6;
  for(const dx of o.doors)for(const sx of[-.62,.62])put(g,cylinder(.02,.02,ceilY-floorY,8,M.metal),dx+sx,(ceilY+floorY)/2,-hz+.42);
  for(const sx of o.seats){ put(g,pad(1.36,.44,.07,lam(0x3c444c)),sx,o.seatY+.3,o.seatZ+.22,-.12); put(g,box(.04,.3,.42,dk),sx-.68,o.seatY+.12,o.seatZ); put(g,box(.04,.3,.42,dk),sx+.68,o.seatY+.12,o.seatZ); }
  for(const cx of o.cars){ const railY=ceilY-.07;
    put(g,cylinder(.016,.016,o.carLen-.8,6,M.metal),cx,railY,-.1,0,0,Math.PI/2);                              // roof grab rail
    for(let x=cx-o.carLen/2+.8;x<=cx+o.carLen/2-.7;x+=2.4)put(g,box(.025,.07,.025,M.metal),x,railY+.035,-.1);   // brackets up into the roof
    for(let x=cx-o.carLen/2+1.2;x<cx+o.carLen/2-.9;x+=.8)grabHandle(g,x,railY,-.1);
  }
}


let arrTrain=null, arrDoors=[], arrivalExit;
function setArrDoor(k){ const d=arrDoors[1]; if(!d)return; d.userData.dl.position.x=-.27-k*.56; d.userData.dr.position.x=.27+k*.56; }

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
    paintArt(p1.material.map,"poster-coast.jpg");
    p1.position.set(ox+5.5,1.8,1.30); p1.rotation.z=.02; scene.add(p1);
    const p2=decal(posterTex("HALDANE|WARD|COUNCIL|NOTICES","#4a4034","#d0c8ac"),.9,1.2);
    paintArt(p2.material.map,"poster-council.jpg");
    p2.position.set(ox+16.8,1.85,1.30); p2.rotation.z=-.03; scene.add(p2); }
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
  { const ws=routeSign("WAY OUT ↑",1.8,.44,"#f6e59b","#1b2216");
    ws.position.set(ox+21.7,2.4,3.4); ws.rotation.y=-Math.PI/2; scene.add(ws);
    const gl=new THREE.PointLight(0xd8c060,.5,5,1.8); gl.position.set(ox+21.4,2.1,3.4); scene.add(gl); }
  // a couple of platform benches + a bin (lived-in)
  for(const bx of[ox+5,ox+15]){ const seat=box(1.4,.05,.4,M.woodDark); seat.position.set(bx,.5,1.7); scene.add(seat);
    for(const lx of[-.6,.6]){ const leg=box(.06,.5,.34,M.metalDark); leg.position.set(bx+lx,.25,1.7); scene.add(leg);} }

  // ── the train: a long car along the track side, with three door bays ──
  // ── the train: a textured shell with visible carriage interior and three door bays ──
  arrTrain=group();
  const carM=new THREE.MeshLambertMaterial({color:0x9ba5a8});   // painted silver body: flat colour, no stretched texture
  // Open the boarding side so the carriage is a real readable interior,
  // rather than a solid box with an invisible teleport trigger.
  const car=new THREE.Group();
  const roof=box(22,.28,1.7,carM); roof.position.set(0,2.36,0); car.add(roof);
  const lower=box(22,.36,1.7,carM); lower.position.set(0,.36,0); car.add(lower);
  const rear=box(22,1.55,.12,carM); rear.position.set(0,1.45,.79); car.add(rear);
  const frontTop=box(22,.28,.12,carM); frontTop.position.set(0,2.08,-.82); car.add(frontTop);
  trainSide(car,-11,11,[-7,0,7],.32,.12,.82,-.82,carM);
  arrTrain.add(car);
  const skirt=box(22,.4,1.72,surf(TEX.metal,22,.5,1.2,0x343c42)); skirt.position.set(0,.32,0); arrTrain.add(skirt);
  trainSide(arrTrain,-11,11,[-7,0,7],.18,.06,1.05,-.87,lam(0x2a4a7a));
  // bogie fairings + wheel arches along the underframe, so the car sits on running gear instead of on the floor like a bus
  for(const bx of[-7.6,-3.4,3.4,7.6]){ const fair=box(2.5,.34,.1,lam(0x1b2024)); fair.position.set(bx,.22,-.9); arrTrain.add(fair);
    for(const wx of[-.8,.8]){ const wheel=new THREE.Mesh(new THREE.CylinderGeometry(.3,.3,.06,14),lam(0x0e1012)); wheel.rotation.x=Math.PI/2; wheel.position.set(bx+wx,.3,-.96); arrTrain.add(wheel); } }
  // Glazing you can see through, with body pillars between the openings. The old flat dark
  // panels made the side read as one slab; now the lit, empty interior shows from the platform.
  const winM=new THREE.MeshBasicMaterial({color:0x7896a4,transparent:true,opacity:.1,depthWrite:false});
  const doorXs=[-7,0,7]; const openings=doorXs.map(dx=>[dx-.56,dx+.56]);
  for(let i=-9;i<=9;i++){
    const wx=i*1.05;
    if(doorXs.some(dx=>Math.abs(wx-dx)<1.05))continue;
    const w=box(.7,.6,.02,winM); w.position.set(wx,1.7,-.82); arrTrain.add(w); openings.push([wx-.35,wx+.35]);
    for(const [fy,fh] of[[2.02,.05],[1.38,.05]]){ const fr=box(.76,fh,.04,M.metalDark); fr.position.set(wx,fy,-.88); arrTrain.add(fr); }
    for(const fx of[-.365,.365]){ const fr=box(.035,.66,.04,M.metalDark); fr.position.set(wx+fx,1.7,-.88); arrTrain.add(fr); }
  }
  openings.sort((p,q)=>p[0]-q[0]); { let cur=-11;
    for(const [o0,o1] of openings.concat([[11,11]])){ if(o0-cur>.02){ const pil=box(o0-cur,.98,.12,carM); pil.position.set((cur+o0)/2,1.46,-.82); arrTrain.add(pil); } cur=Math.max(cur,o1); } }
  for(const [o0,o1] of openings)if(o1-o0<1){ const lower=box(o1-o0,.4,.12,carM); lower.position.set((o0+o1)/2,1.18,-.82); arrTrain.add(lower); }   // panel under each window
  const cabFloor=box(22,.08,1.45,surf(TEX.hallFloor,22,1.45,1.1)); cabFloor.position.set(0,.58,.02); arrTrain.add(cabFloor);
  const cabCeil=box(22,.08,1.42,surf(TEX.metal,22,1.42,2.2,0x808a88)); cabCeil.position.set(0,2.48,.02); arrTrain.add(cabCeil);
  const cabWall=box(21.7,1.65,.08,surf(TEX.metal,21.7,1.65,2.0,0x8c9490)); cabWall.position.set(0,1.48,.72); arrTrain.add(cabWall);
  for(const x of[-8,-4,0,4,8]){ const seat=pad(1.35,.12,.42,new THREE.MeshLambertMaterial({color:0x4d4540})); seat.position.set(x,.85,.42); arrTrain.add(seat); }
  for(const x of[-8,-4,0,4,8]){
    put(arrTrain,box(2.45,.045,.16,new THREE.MeshBasicMaterial({color:0xffe6b9})),x,2.19,.06);
  }
  for(const x of[-5,-2.5,2.5,5]){
    put(arrTrain,pad(1.32,.13,.28,lam(0x355153)),x,.88,-.57);
    put(arrTrain,pad(1.32,.38,.06,lam(0x355153)),x,1.12,-.69);
  }
  for(const lx of[-7,0,7]){ const cabGlow=new THREE.PointLight(0xe8dcb0,.7,6,1.6); cabGlow.position.set(lx,1.9,-.2); arrTrain.add(cabGlow); }
  // far-side windows (black tunnel glass), advert cards and a line map, so the carriage reads from inside
  for(let i=-9;i<=9;i++){ const wx=i*1.05; const fw=box(.74,.62,.02,new THREE.MeshBasicMaterial({color:0x05080b})); fw.position.set(wx,1.7,.675); arrTrain.add(fw);
    const fr=box(.8,.04,.03,M.metalDark); fr.position.set(wx,1.38,.67); arrTrain.add(fr); }
  { const ads=tex((g,s)=>{ const cols=["#3a4a3c","#4a3a30","#30384a","#4a4430","#3c3040"]; for(let i=0;i<5;i++){ g.fillStyle=cols[i]; g.fillRect(i*s/5+2,0,s/5-4,s);
        g.fillStyle="rgba(210,200,170,.55)"; g.fillRect(i*s/5+8,s*.25,s/5-18,s*.12); g.fillRect(i*s/5+8,s*.5,s/5-30,s*.08); } grime(g,s,10,.3); },128);
    for(const [z,ry] of[[.67,Math.PI],[-.74,0]]){ const t=ads.clone(); t.needsUpdate=true; t.repeat.set(4,1);
      const strip=new THREE.Mesh(new THREE.PlaneGeometry(21,.24),new THREE.MeshLambertMaterial({map:t})); strip.position.set(0,2.2,z); strip.rotation.y=ry; arrTrain.add(strip); }
    const map=new THREE.Mesh(new THREE.PlaneGeometry(1.5,.34),new THREE.MeshBasicMaterial({map:tex((g,s)=>{ g.fillStyle="#d8d2c0"; g.fillRect(0,0,s,s); g.strokeStyle="#2a4a7a"; g.lineWidth=6;
      g.beginPath(); g.moveTo(14,s/2); g.lineTo(s-14,s/2); g.stroke(); for(let i=0;i<11;i++){ g.fillStyle=i===10?"#a02a22":"#2a4a7a"; g.beginPath(); g.arc(14+i*(s-28)/10,s/2,i===10?9:6,0,7); g.fill(); }
      g.fillStyle="#22201a"; g.font="bold 18px Courier New"; g.fillText("MERIDIAN LINE",14,s/2-22); g.fillText("HALDANE",s-104,s/2+34); },256)}));
    map.material.map.repeat.set(1,.5); map.material.map.offset.set(0,.25); map.position.set(-2,2.2,.66); map.rotation.y=Math.PI; arrTrain.add(map); }
  // three door bays. The middle one is the one he uses: shut for the ride, open at the platform.
  arrDoors=[];
  for(const dx of[-7,0,7]){ const dgroup=group();
    const dl=box(.54,1.72,.05,lam(0x3a444a)); dl.position.set(-.27,1.16,-.86);
    const dr=box(.54,1.72,.05,lam(0x3a444a)); dr.position.set(.27,1.16,-.86);
    dgroup.add(dl); dgroup.add(dr);
    const sill=box(1.1,.06,.2,M.metal); sill.position.set(0,.6,-.94); dgroup.add(sill);
    const head=box(1.16,.08,.1,M.metalDark); head.position.set(0,2.06,-.88); dgroup.add(head);
    dgroup.position.set(dx,0,0);
    dgroup.userData.dl=dl; dgroup.userData.dr=dr; arrTrain.add(dgroup); arrDoors.push(dgroup); }
  for(const d of arrDoors)for(const lf of[d.userData.dl,d.userData.dr]){ put(lf,box(.32,.6,.012,winM),0,.36,-.032);            // door glazing
    put(lf,box(.4,.03,.02,M.metalDark),0,.02,-.03); }
  setArrDoor(1);
  dressTrain(arrTrain,{cars:[0],carLen:22,hz:.85,roofY:2.36,doors:[-7,0,7],seats:[-8,-4,0,4,8],seatY:.85,seatZ:.42,blind:"TERMINATES"});
  arrTrain.position.set(ox+11,0,7.70); fitTrain(arrTrain); arrTrain.scale.z=1.48; scene.add(arrTrain);
  // Train collision follows the stationary arrival train, leaving a real
  // doorway gap at the middle carriage entrance.
  addCollider(ox+5.62,7.70,9.34,2.50,"arrivalTrain");   // carriage side, either side of a 1.32 m doorway (was 1.1 m: a diagonal step caught on the jambs)
  addCollider(ox+16.38,7.70,9.34,2.50,"arrivalTrain");
  addCollider(ox+11,7.75,1.2,.5,"arrivalTrain");       // far side of the vestibule
  // Exit is a flat station doorway now; there is no staircase in this level.
  { const threshold=box(.34,.05,2.2,new THREE.MeshLambertMaterial({color:0x4a514c})); threshold.position.set(ox+21.95,.025,3.4); scene.add(threshold);
    const exitTrigger=box(1.4,2.2,1.5,new THREE.MeshBasicMaterial({visible:false,side:THREE.DoubleSide})); exitTrigger.position.set(ox+21.7,1.1,3.4); scene.add(exitTrigger);
    arrivalExit=interact(exitTrigger,"Up to the street",()=>{
      if(travelLock)return; arrivalExit.enabled=false;
      say(null,"Through the station exit and into the rain.",4200);
      AU.trainDepart();
      afterSpeech(()=>{
        travel("street",-92,25.2,.15,()=>{
          streetReveal();
          say(null,"Eleven-forty. The last block home. Rain the exact temperature of being alone. The prescription bag has gone soft in his pocket.",6500);
          setObjective("Home. <b>Up the front steps of Haldane Court.</b>"); }); },1600);
    },{range:3.0}); }

  // The carriage floor is also a real walkable surface when the player enters it.
  ZONES.arrival.ground=(x,z)=>{
    if(z>=6.2&&z<=7.3&&x>=ox+10.4&&x<=ox+11.6)return TRAIN_FLOOR;   // only in the doorway he actually uses
    return 0;
  };
});

/* ════════ ZONE: STREET (beat 4) ════════ */
inZone("street",()=>{
  const ox=-100;
  // rain-slick road, in pieces so the subway stair shaft (x ox+6.9..9.1, z 26.8..29.4) is a real hole in the street
  { const road=floorPlane(ox+8,12.4,19.4,28.8,TEX.asphalt,1.6); road.material=wetMat(road.material,.3,22); }
  { const road=floorPlane(ox+8,29.7,19.4,.6,TEX.asphalt,1.6); road.material=wetMat(road.material,.3,22); }
  { const road=floorPlane((ox-1.7+ox+6.9)/2,28.1,(ox+6.9)-(ox-1.7),2.6,TEX.asphalt,1.6); road.material=wetMat(road.material,.3,22); }
  { const road=floorPlane((ox+9.1+ox+17.7)/2,28.1,(ox+17.7)-(ox+9.1),2.6,TEX.asphalt,1.6); road.material=wetMat(road.material,.3,22); }
  { const sw=new THREE.Mesh(new THREE.PlaneGeometry(2.2,32),surf(TEX.concrete,2.2,32,1)); sw.rotation.x=-Math.PI/2; sw.position.set(ox+.9,.02,14); scene.add(sw);
    const sw2=sw.clone(); sw2.position.x=ox+15.1; scene.add(sw2); }
  wall("z",-1.6,29.6,ox-1.6,19,0,TEX.brickExt,.5,.2); wall("z",-1.6,29.6,ox+17.6,19,0,TEX.brickExt,.5,.2);
  wall("x",ox-1.6,ox+17.6,-1.6,19,0,TEX.brickExt,.5,.2);
  // Wet curb bands, drains, and shallow puddles give the narrow street a
  // continuous edge instead of leaving the asphalt floating between walls.
  for(const sx of[ox+.82,ox+15.18]){
    const curb=box(2.2,.12,.18,new THREE.MeshLambertMaterial({color:0x4b4d4a})); curb.position.set(sx,.06,14); scene.add(curb);
    for(const pz of[5.4,11.8,18.2,24.8]){
      const drain=box(1.3,.018,.22,new THREE.MeshBasicMaterial({color:0x151a1c})); drain.position.set(sx,.014,pz); scene.add(drain);
    }
  }
  for(const [px,pz,pw,pd] of[[ox+2.1,9.4,2.2,.55],[ox+6.3,18.6,1.7,.42],[ox+3.4,24.2,2.8,.5]]){
    const puddle=new THREE.Mesh(new THREE.PlaneGeometry(pw,pd),new THREE.MeshLambertMaterial({color:0x202b32,transparent:true,opacity:.68}));
    puddle.rotation.x=-Math.PI/2; puddle.rotation.z=(px+pz)%2*.18; puddle.position.set(px,.012,pz); scene.add(puddle);
  }
  // Small pools of warm light against the facade create readable noir
  // landmarks inside the dark street shell.
  for(const [lx,ly,lz] of[[ox+1.2,3.0,-1.35],[ox+7.8,3.6,-1.35]]){
    const wallLamp=new THREE.Mesh(new THREE.SphereGeometry(.06,7,5),new THREE.MeshBasicMaterial({color:0xd5ae72}));
    wallLamp.position.set(lx,ly,lz); scene.add(wallLamp);
    const wl=new THREE.PointLight(0xc89558,.3,5,1.8); wl.position.set(lx,ly,lz+.2); scene.add(wl);
  }
  // ── street furniture: a car nobody moved, a phone box, a hydrant, the litter of a wet year ──
  { const car=mkSedan(); at(car,ox+3.1,0,12,Math.PI/2+.03); addCollider(ox+3.1,12,2.0,4.4);
    interact(car,"A parked sedan",()=>say(null,"Rain has been washing this car for a long time. The tax disc expired in a different life."));
    const booth=mkPhoneBooth(); at(booth,ox+15.1,0,8.5,-Math.PI/2); addCollider(ox+15.1,8.5,1.1,1.1);
    interact(booth,"A public telephone",()=>{ AU.rattle();
      say("THOMAS","Dead line. Of course. The only phone that rings tonight is hers."); });
    const hyd=mkHydrant(); at(hyd,ox+.9,0,10,0); addCollider(ox+.9,10,.45,.45);
    // bus stop that no bus honours
    const bsp=box(.07,2.5,.07,M.metalDark); bsp.position.set(ox+15.6,1.25,17); scene.add(bsp);
    const bsn=decal(tex((g,s)=>{ g.fillStyle="#1c2430"; g.fillRect(0,0,s,s); g.fillStyle="#c8c4b0";
      g.font="bold 34px Courier New"; g.textAlign="center"; g.fillText("BUS 41",s/2,s/2-8);
      g.font="20px Courier New"; g.fillText("NIGHT SERVICE",s/2,s/2+22); g.fillText("SUSPENDED",s/2,s/2+44); grime(g,s,8,.3); },256),.55,.55);
    bsn.position.set(ox+15.6,2.2,17.04); scene.add(bsn); addCollider(ox+15.6,17,.3,.3);
    // wet newspaper + bags along the gutters
    for(const [nx,nz,nr] of[[ox+2.4,7.2,.4],[ox+6.1,15.6,2.2],[ox+3.1,20.5,1.1]]){
      const np=new THREE.Mesh(new THREE.PlaneGeometry(.4,.3),M.paper); np.rotation.x=-Math.PI/2; np.rotation.z=nr;
      np.position.set(nx,.018,nz); scene.add(np); }
    for(const [bx,bz] of[[ox+1.2,13.5],[ox+14.9,21.5]]){
      const bag=new THREE.Mesh(new THREE.SphereGeometry(.28,7,5),new THREE.MeshLambertMaterial({color:0x14161a}));
      bag.scale.y=.7; bag.position.set(bx,.19,bz); scene.add(bag); addCollider(bx,bz,.5,.5); } }
  // ── HALDANE COURT: restrained noir facade, readable entrance, wet street landmarks ──
  { const conc=new THREE.MeshLambertMaterial({map:TEX.concrete});
    // window grid on the building face (lit and dark flats)
    const litW=new THREE.MeshBasicMaterial({color:0x4a4230}), drkW=new THREE.MeshBasicMaterial({color:0x0c0e12});
    for(let r=0;r<12;r++)for(let c=0;c<12;c++){ const lit=(r*5+c)%7===3||(r===2&&c===4);
      const w=new THREE.Mesh(new THREE.PlaneGeometry(.8,1.1),lit?litW:drkW);
      w.position.set(ox+.8+c*1.6,3.4+r*1.15,-1.47); scene.add(w);
      const sill=box(.9,.06,.1,conc); sill.position.set(ox+.8+c*1.6,2.8+r*1.15,-1.5); scene.add(sill);
      if(lit&&r<2&&c<5){ const spill=new THREE.PointLight(0xb68d58,.08,3.5,2); spill.position.set(ox+.8+c*1.6,3.4+r*1.15,-.9); scene.add(spill); } }
    // The old entrance had a tall stack of narrow treads, thick side walls,
    // and a door that was visually disconnected from its landing.  Rebuild it
    // as a low two-step stoop: a common, readable street-level apartment entry.
    for(const px of[ox+2.48,ox+5.52]){ const pier=box(.28,3.05,.82,surf(TEX.brickExt,.28,3.05,.5,0xffffff)); pier.position.set(px,1.525,-1.02); scene.add(pier);
      addCollider(px,-1.02,.36,.95); }
    const porch=box(3.18,.44,1.15,conc); porch.position.set(ox+4,.22,.08); scene.add(porch);
    for(const [top,pz] of[[.28,.82],[.14,1.18]]){ const st=box(2.74,top,.36,conc); st.position.set(ox+4,top/2,pz); scene.add(st);
      const nose=box(2.72,.025,.045,new THREE.MeshLambertMaterial({color:0x777468})); nose.position.set(ox+4,top+.014,pz+.17); scene.add(nose); }
    // One short rail per side is enough to frame the stoop without creating a
    // second, colliding staircase silhouette.
    for(const sx of[ox+2.72,ox+5.28]){
      // [z, height of the surface the post stands on]: back of the landing, top of the steps, foot of the steps
      const P=[[-.2,.44],[.6,.44],[1.45,0]], H=.92, tops=P.map(([z,y])=>[z,y+H]);
      for(const [z,y] of P){ const post=cylinder(.028,.028,H,6,M.metalDark); post.position.set(sx,y+H/2,z); scene.add(post);
        const foot=box(.1,.02,.1,M.metalDark); foot.position.set(sx,y+.01,z); scene.add(foot); }
      for(const dy of[0,-.42])for(let i=0;i<2;i++){ const [z0,y0]=tops[i],[z1,y1]=tops[i+1], len=Math.hypot(z1-z0,y1-y0);
        const rail=box(dy?.03:.05,dy?.03:.05,len+.04,M.metalDark); rail.position.set(sx,(y0+y1)/2+dy,(z0+z1)/2); rail.rotation.x=Math.atan2(y0-y1,z1-z0); scene.add(rail); }
      addCollider(sx,.2,.12,.9); }
    { const canopy=box(3.1,.16,.78,M.woodDark); canopy.position.set(ox+4,2.86,-.72); scene.add(canopy);
      const canopyLip=box(3.16,.08,.06,new THREE.MeshLambertMaterial({color:0x4d3d2c})); canopyLip.position.set(ox+4,2.75,-.31); scene.add(canopyLip); }
    { const pl2=new THREE.PointLight(0xc8a870,.48,5,1.7); pl2.position.set(ox+4,2.2,.38); scene.add(pl2); }
    // Door, trim, landing and collision now share the same .44m threshold.
    { const back=box(3.18,.44,1.1,conc); back.position.set(ox+4,.22,-1.0); scene.add(back); }      // landing runs back to the wall
    const bd=mkDoor(plateTex("——")); bd.position.set(ox+3.55,.44,-1.46); scene.add(bd);
    doorTrim(ox+4,.44,-1.42);
    { const reveal=box(1.5,2.5,.06,lam(0x1a140e)); reveal.position.set(ox+4,1.69,-1.49); scene.add(reveal); }   // dark reveal behind the leaf
    addCollider(ox+4,-1.35,1.3,.3,"bldgDoor");
    // sign + entry lamp over the door
    // At the subway exit the sign is only a few pixels tall. An enamel
    // silhouette and a lit fascia keep it distinct from the windows.
    const sign=routeSign("HALDANE COURT",3.62,.67,"#2a1d12","#ffdd96");
    sign.material.fog=false;
    sign.position.set(ox+4,3.095,-.212); scene.add(sign);
    put(scene,pad(3.76,.784,.146,M.metalDark),ox+4,3.095,-.296);
    const amber=new THREE.MeshBasicMaterial({color:0xf1c680});
    for(const x of [ox+2.64,ox+5.36]){
      const housing=box(.266,1.06,.15,M.metalDark); housing.position.set(x,2.02,-.49); scene.add(housing);
      const lens=box(.171,.921,.045,amber); lens.position.set(x,2.02,-.397); scene.add(lens);
    }
    { const lampG=new THREE.Mesh(new THREE.SphereGeometry(.09,8,8),new THREE.MeshBasicMaterial({color:0xd8b070})); lampG.position.set(ox+4,2.62,-.6); scene.add(lampG); { const st=box(.02,.16,.02,M.metalDark); st.position.set(ox+4,2.72,-.6); scene.add(st); }
      const pl=new THREE.PointLight(0xd8a860,.8,6,1.7); pl.position.set(ox+4,2.4,-.5); scene.add(pl); }
    interact(bd,"Home",()=>{
      if(GS.metroOpen){ say("THOMAS","No. Not back inside. The station."); return; }
      if(travelLock)return; enterBuilding(); },{range:3.0});
    // Exact discrete ground profile for the two visible stoop treads.
    ZONES.street.ground=(x,z)=>{
      if(Math.abs(x-(ox+4))<1.55){ if(z<=.65)return .44; if(z<1.0)return .28; if(z<1.36)return .14; }
      return 0; };
  }
  // ── SUBWAY ENTRANCE — a real sunken stair at the end of the street, on the road's axis ──
  // Scaled to a person: 2.2 m wide shaft, 1.1 m railings, sign gantry 2.6 m up, steps 17 cm rise.
  { const cx=ox+8, Z0=26.8, Z1=29.4, W=1.1;                                  // shaft x cx±W, z Z0..Z1
    const conc2=new THREE.MeshLambertMaterial({map:TEX.concrete,color:0x9aa09a});
    const tileM=surf(TEX.tile,2.4,1.6,.8,0x9aa098), iron=new THREE.MeshLambertMaterial({color:0x1d2a22});
    const globeM=new THREE.MeshBasicMaterial({color:0x8affb0});
    // paved apron around the mouth (the shaft itself stays open)
    for(const [bx,bz,bw,bd] of[[cx,26.3,4.8,1.0],[cx,29.7,4.8,.6],[cx-(W+2.4)/2-.0,28.1,2.4-W+.0,2.6],[cx+(W+2.4)/2,28.1,2.4-W,2.6]]){
      const ap=box(bw,.05,bd,conc2); ap.position.set(bx,.025,bz); scene.add(ap); }
    // shaft: tiled walls, end wall, descending treads
    for(const sx of[-1,1]){ const w2=box(.15,1.5,Z1-Z0,tileM); w2.position.set(cx+sx*(W-.075),-.75,(Z0+Z1)/2); scene.add(w2); }
    const endw=box(W*2,1.5,.15,tileM); endw.position.set(cx,-.75,Z1+.075); scene.add(endw);
    const STEPS=8, TD=(Z1-Z0-.2)/STEPS;
    for(let i2=0;i2<STEPS;i2++){ const top=-.17*(i2+1), st=box(W*2-.3,.3,TD+.01,conc2); st.position.set(cx,top-.15,Z0+.1+TD*(i2+.5)); scene.add(st);
      const nose=box(W*2-.3,.03,.06,new THREE.MeshBasicMaterial({color:0x6f7d6b})); nose.position.set(cx,top+.016,Z0+.1+TD*(i2+1)-.04); scene.add(nose); }   // pale nosing so each tread reads in the dark
    const dark=new THREE.Mesh(new THREE.PlaneGeometry(1.7,1.1),new THREE.MeshBasicMaterial({color:0x010202})); dark.position.set(cx,-.82,Z1-.005); dark.rotation.y=Math.PI; scene.add(dark);
    // parapet + iron railing on both long sides and the far end
    const run=(x0,z0,x1,z1)=>{ const L=Math.hypot(x1-x0,z1-z0), a2=Math.atan2(x1-x0,z1-z0); const m=new THREE.Group(); m.position.set((x0+x1)/2,0,(z0+z1)/2); m.rotation.y=a2;
      put(m,box(.16,.4,L,conc2),0,.2,0); put(m,box(.05,.05,L,iron),0,1.08,0); put(m,box(.04,.04,L,iron),0,.74,0);
      for(let k=0;k<=Math.round(L/.9);k++){ const t=-L/2+k*(L/Math.round(L/.9)); put(m,box(.05,.7,.05,iron),0,.75,t); }
      scene.add(m); };
    run(cx-W-.0,Z0,cx-W,Z1+.15); run(cx+W,Z0,cx+W,Z1+.15); run(cx-W,Z1+.15,cx+W,Z1+.15);
    // gantry: two posts with green globes, a sign board between them at 2.6 m, hung over the stair head
    for(const sx of[-1,1]){ const post=box(.1,2.9,.1,iron); post.position.set(cx+sx*(W+.1),1.45,Z0-.05); scene.add(post);
      const gl=new THREE.Mesh(new THREE.SphereGeometry(.17,10,8),globeM); gl.position.set(cx+sx*(W+.1),3.0,Z0-.05); scene.add(gl); }
    const bar=box((W+.1)*2+.1,.5,.1,iron); bar.position.set(cx,2.6,Z0-.05); scene.add(bar);
    const ms=routeSign("SUBWAY",2.2,.47,"#afffc1","#0a2416");
    ms.position.set(cx,2.6,Z0-.11); ms.rotation.y=Math.PI; scene.add(ms);
    // light: green wash on the approach and up from the stair
    const gl1=new THREE.PointLight(0x3aa860,.5,6,1.6); gl1.position.set(cx,2.3,Z0-.8); scene.add(gl1);
    const gl2=new THREE.PointLight(0x4ac070,1.5,6,1.4); gl2.position.set(cx,.5,Z0+1.3); scene.add(gl2);
    // colliders keep him on the pavement at the stair head (the loose chain links that hung here read as stray bars, so they are gone)
    addCollider(cx,Z0-.02,2*W+.4,.3,"metroRail"); addCollider(cx-W,(Z0+Z1)/2,.3,Z1-Z0+.3); addCollider(cx+W,(Z0+Z1)/2,.3,Z1-Z0+.3); addCollider(cx,Z1+.15,2*W+.3,.3);
    const trig=box(2.6,2.4,1.8,new THREE.MeshBasicMaterial({visible:false,side:THREE.DoubleSide})); trig.position.set(cx,1.2,Z0-.6); scene.add(trig);
    interact(trig,"The subway",()=>{
      if(!GS.metroOpen){ say("THOMAS","Not tonight. Tonight ends at home."); return; }
      travel("metro",801.4,3.2,-Math.PI/2,()=>{
        say(null,"The platform is empty except for the rain that followed him down — and the shape at the far end of it.",5200);
        setObjective("She is waiting on the platform. <b>Go to her.</b>"); }); },{range:3.4});
  }
  for(const z of[5,13,21])for(const x of[ox+1.4,ox+14.6]){ const L=mkStreetLamp(); at(L,x,0,z,x<ox+4?0:Math.PI); addCollider(x,z,.3,.3); }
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
    const surround=lam(0x697479),rim=lam(0x969d98);
    const outline=[[-.37,.043],[.37,.043]];
    for(let j=0;j<=16;j++)outline.push([.37*Math.cos(j*Math.PI/16),1.99+.37*Math.sin(j*Math.PI/16)]);
    const gm=lam(0x2a5a58,{transparent:true,opacity:.75,emissive:0x0a2422});
    put(scene,profile(outline,.036,lam(0x050708)),ax,0,.53);
    put(scene,profile(outline,.015,gm),ax,0,.569);
    for(const side of [-1,1]){
      put(scene,pad(.103,2.02,.161,surround),ax+side*.414,1.01,.579);
      put(scene,box(.141,.095,.18,rim),ax+side*.414,1.965,.581);
    }
    put(scene,new THREE.Mesh(new THREE.TorusGeometry(.413,.063,7,20,Math.PI),rim),ax,1.99,.58);
    archGlass.push(gm);
  }
  addCollider(ox,.5,3.4,.3,"archwall");
  const ch=mkChair(); at(ch,ox,0,20.2,Math.PI); addCollider(ox,20.4,.5,.4);
  const dl=new THREE.PointLight(0xf0f0f4,.5,14,1.4); dl.position.set(ox,3,12); scene.add(dl);
  put(scene,new THREE.PointLight(0x9cd2cf,1.23,7,1.5),ox-.59,2.72,2.05);
  put(scene,new THREE.PointLight(0xd2d7e3,.94,6,1.5),ox+.9,2.73,6.34);
  dreamBeing=group();
  { // a body laid flat under a sheet, on a thin board: head, chest, hips, legs, feet
    const sheetM=new THREE.MeshLambertMaterial({color:0xb8b0a0}), boardM=new THREE.MeshLambertMaterial({color:0x8a8478});
    const board=box(.56,.04,1.86,boardM); board.position.y=.02; dreamBeing.add(board);
    const part=(r,sx,sy,sz,x,y,z)=>{ const m=new THREE.Mesh(new THREE.SphereGeometry(r,10,8),sheetM); m.scale.set(sx,sy,sz); m.position.set(x,y,z); dreamBeing.add(m); return m; };
    const torso=put(dreamBeing,group(),0,.139,.012);
    dreamBeing.userData.torso=torso;
    oval(torso,sheetM,0,.017,-.72,.112,.119,.137);
    oval(torso,sheetM,0,0,-.592,.079,.074,.119);
    // A continuous shroud over the lap keeps the waist covered as the torso rises.
    oval(dreamBeing,sheetM,0,.147,.275,.217,.106,.369);
    oval(torso,sheetM,0,0,-.376,.224,.125,.327);
    for(const side of [-1,1])rod(torso,[side*.177,0,-.533],[side*.233,-.019,-.071],.053,sheetM);
    part(.19,1.05,.55,1.2,0,.13,.02);
    for(const lx of[-.09,.09]){ const leg=new THREE.Mesh(new THREE.CylinderGeometry(.065,.05,.72,8),sheetM); leg.rotation.x=Math.PI/2; leg.position.set(lx,.11,.48); dreamBeing.add(leg);
      part(.06,1,1.5,.8,lx,.15,.84); }
    const drape=box(.6,.012,1.9,sheetM); drape.position.y=.045; dreamBeing.add(drape); }
  dreamBeing.position.set(ox,1.0,4); dreamBeing.visible=false; scene.add(dreamBeing);
  // the tunnel of tar and brick the narration describes: brick ribs closing in toward the far end, tar hanging from every one
  tarTunnel=group();
  // A low backlight silhouettes the distant figure against the dark brick.
  put(tarTunnel,new THREE.PointLight(0xd8794e,1.82,5.3,1.6),ox,1.45,1.56);
  put(tarTunnel,new THREE.PointLight(0xbe734f,.77,6,1.5),ox+.3,2.04,9.4);
  { const brickM=new THREE.MeshLambertMaterial({map:TEX.brickExt,color:0x7a4430}), tarM=new THREE.MeshBasicMaterial({color:0x050302});
    for(let z=1.2;z<19;z+=1.3){ const f=z/19, hw=.5+1.0*f, top=1.7+1.5*f;
      for(const s of[-1,1]){ const p=box(.34,3.4,.55,brickM); p.position.set(ox+s*(hw+.17),1.7,z); tarTunnel.add(p); }
      const lin=box(3.2,.34,.55,brickM); lin.position.set(ox,top+.17,z); tarTunnel.add(lin);
      for(let k=0;k<3;k++){ const len=.25+Math.random()*1.0; const d=box(.07,len,.07,tarM); d.position.set(ox+(Math.random()*2-1)*hw*.85,top-len/2,z+Math.random()*.5-.25); tarTunnel.add(d); } }
    const pool=new THREE.Mesh(new THREE.PlaneGeometry(1.5,18),tarM); pool.rotation.x=-Math.PI/2; pool.position.set(ox,.03,10); tarTunnel.add(pool); }
  tarTunnel.visible=false; scene.add(tarTunnel);
});
/* The dream plays itself, but [E] moves it on to the next image, so nobody sits through 55 seconds with no input. */
let dreamShotTime=0;
function dreamShot(dt){
  dreamShotTime+=dt;
  const t=dreamShotTime,still=reducedMotion(),beat=dreamIdx;
  const travel=still?.5:easeBeat(t,0,5);
  // The chair is the anchor. Cut closer only while the narrator describes the panes and stretcher.
  const frame=(x,y,z,tx,ty,tz)=>{
    camera.position.set(x,y,z);
    camera.lookAt(tx,ty,tz);
  };
  if(beat<2)frame(100,1.17,19.91-travel*2.1,100,1.47,1);
  else if(beat===2)frame(99.71+travel*.49,1.42,4.28-travel*.58,100,1.27,.59);
  else if(beat===3){
    const drift=easeBeat(t,.2,4.15);
    figure.position.set(99.6+.42*drift,.04,5.89-4.32*drift);
    figure.rotation.y=Math.PI-.32*(1-drift);
    frame(100.68,1.51,8.63-travel*2.04,100,1.16,still?3.1:figure.position.z-.8);
  } else if(beat===4){
    archGlass[1].opacity=.73*(1-easeBeat(t,0,1.3));
    frame(100,1.38,3.29-travel*.36,100,1.27,.57);
  } else if(beat===5){
    dreamBeing.position.z=1.66+4.34*easeBeat(t,0,2.85);
    dreamBeing.userData.torso.rotation.x=1.31*easeBeat(t,2.95,4.45);
    if(still)frame(100.89,1.81,8.05,100,1.39,5.53);
    else frame(101.24,1.81,7.61,100,1.24+.13*easeBeat(t,3,4.5),dreamBeing.position.z);
  } else if(beat===6){
    figure.position.set(100,.025,2.89);
    figure.rotation.set(0,0,0);
    frame(100,1.17,18.92-travel*4.14,100,1.19,2);
  } else if(beat===7){
    frame(99.51+travel*.63,1.57,4.57,100,1.22,.6);
  } else if(beat>=8){
    const lean=beat===8?easeBeat(t,.25,3.3):1;
    figure.position.set(99.31,.04,5.8);
    figure.rotation.set(.197*lean,1.27,0,'YXZ');
    figure.userData.arms[1].rotation.x=-.77*lean;
    frame(99.97,1.57,8.06+travel*.18,99.797,1.275,5.85);
  }
}
let dreamSteps=null, dreamIdx=0, dreamTimer=null, dreamSkipAt=0;
function dreamNext(){
  if(!dreamSteps)return;
  if(dreamTimer!=null){ clearTimeout(dreamTimer); pendingTimers.delete(dreamTimer); dreamTimer=null; }
  const step=dreamSteps[dreamIdx++]; if(!step){ dreamSteps=null; return; }
  speech?.stop(.025); clearCaption();
  dreamShotTime=0; step[1](); dreamSkipAt=performance.now()+700;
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
  dread=0; dreamShotTime=0;
  root.classList?.add("dream-film");
  dreamBeing.visible=false; dreamBeing.userData.torso.rotation.x=0;
  tarTunnel.visible=false;
  for(const m of archGlass){m.color.setHex(0x2a5a58);m.opacity=.75;m.emissive.setHex(0x0a2422);}
  for(const g of gleams)g.material.color.setHex(0xffffff);
  dreamRun([
    [800,()=>say(null,"Two gray walls, facing each other. White light lives in their seams like something breathing.",5200)],
    [5400,()=>say(null,"Arches. Behind each pane of tinted glass: something kept. Something like a dream, pinned.",5200)],
    [5400,()=>{ figure.visible=true; figure.position.set(100,0,9); AU.drone();
      say(null,"A shape drifts down the corridor — long hair moving as if underwater. It stops at an arch. It looks in.",5600); }],
    [6000,()=>{ figure.visible=false; archGlass[1].opacity=.15; AU.creak(); say(null,"The arch opens.",2400); }],
    [2600,()=>{ dreamBeing.visible=true; AU.burst(.5,200,.2,1); dreamBeing.position.z=6;
      say(null,"A being floats out on thin matter, laid flat, as if on a stretcher. Then — it sits up.",5200); }],
    [5400,()=>{ dreamBeing.visible=false; figure.visible=true; dread=1; scene.fog.color.setHex(0x140c08); scene.background.setHex(0x140c08);
      for(const g of gleams){ g.material.color.setHex(0x2a1408); g.material.opacity=.8; } AU.sting(); tarTunnel.visible=true;
      say(null,"Space folds. A tunnel of tar and brick — a throat that yells for escape — the tar reaching, reaching, for a figure on the far side.",6200); }],
    [6600,()=>{ figure.visible=false; tarTunnel.visible=false; scene.fog.color.setHex(0x54565a); scene.background.setHex(0x54565a);
      for(const m of archGlass){ m.color.setHex(0x030304); m.opacity=1; m.emissive.setHex(0x000000); }
      say(null,"Back in the gray room. The arches stand open now — empty. Black voids where the dreams were kept.",5400); }],
    [5800,()=>{ dreamBeing.visible=true; dreamBeing.position.z=6; dreamBeing.userData.torso.rotation.x=1.31;
      figure.visible=true; figure.position.set(100,0,5.2); AU.drone();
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
  setObjective(touchDevice.matches?"Wake up. Tap <b>USE</b> to stand.":"Wake up. <b>Stand.</b>");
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
      if(GS.alley2){ if(!GS.heardEntrances.alleyReturn)say(null,"The rain has thinned. A crescent moon between the fire escapes. Sirens somewhere on the main road, going the other way.",5600); }
      else if(!GS.heardEntrances.alley)say(null,"The alley. Rain doing what rain does to garbage. The Old Restock Door waits at the far end.",4800);
      GS.heardEntrances[GS.alley2?"alleyReturn":"alley"]=true;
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
    // The glass used to sit behind the wall's face, so the frame showed lit wallpaper. Now: a dark back office painted on the
    // wall plane, a sheet of glass in front of it with a sheen and a sliding-pane split, and the frame proud of the wall.
    const office=new THREE.Mesh(new THREE.PlaneGeometry(1.74,1.2),new THREE.MeshBasicMaterial({map:tex((g,s)=>{ g.fillStyle="#07090a"; g.fillRect(0,0,s,s);
        g.fillStyle="#141210"; g.fillRect(s*.06,s*.18,s*.5,s*.44);                                           // key cabinet
        for(let r=0;r<4;r++)for(let c=0;c<7;c++){ g.fillStyle="#0a0908"; g.fillRect(s*.08+c*s*.067,s*.21+r*s*.1,s*.05,s*.07); if(Math.random()<.55){ g.fillStyle="#5a4a2a"; g.fillRect(s*.1+c*s*.067,s*.24+r*s*.1,3,7); } }
        g.fillStyle="#100e0c"; g.fillRect(s*.6,s*.62,s*.36,s*.06); g.fillRect(s*.62,s*.68,s*.04,s*.3); g.fillRect(s*.9,s*.68,s*.04,s*.3);   // back desk
        g.fillStyle="#1a1612"; g.fillRect(s*.7,s*.48,s*.03,s*.14); g.beginPath(); g.moveTo(s*.64,s*.48); g.lineTo(s*.79,s*.48); g.lineTo(s*.75,s*.4); g.lineTo(s*.68,s*.4); g.fill();   // lamp, off
        g.fillStyle="rgba(200,190,160,.18)"; g.fillRect(s*.66,s*.6,s*.12,s*.02); grime(g,s,8,.3); },256),color:0x9a9a9a}));
    office.position.set(ox+9.912,1.72,3); office.rotation.y=-Math.PI/2; scene.add(office);
    const glass=new THREE.Mesh(new THREE.PlaneGeometry(1.74,1.2),new THREE.MeshBasicMaterial({transparent:true,depthWrite:false,map:tex((g,s)=>{ g.clearRect(0,0,s,s);
        const gr=g.createLinearGradient(0,0,s,s); gr.addColorStop(0,"rgba(190,200,190,.0)"); gr.addColorStop(.45,"rgba(190,200,190,.10)"); gr.addColorStop(.52,"rgba(220,226,214,.22)"); gr.addColorStop(.6,"rgba(190,200,190,.04)"); gr.addColorStop(1,"rgba(190,200,190,0)");
        g.fillStyle=gr; g.fillRect(0,0,s,s); g.fillStyle="rgba(210,214,200,.07)"; g.fillRect(0,0,s,s); },128)}));
    glass.position.set(ox+9.895,1.72,3); glass.rotation.y=-Math.PI/2; scene.add(glass);
    for(const gz of[2.1,3.9]){ const jf=box(.08,1.35,.1,M.woodDark); jf.position.set(ox+9.88,1.72,gz); scene.add(jf); }
    { const mid=box(.05,1.2,.04,M.woodDark); mid.position.set(ox+9.885,1.72,3); scene.add(mid);                 // the two sliding panes meet here
      const cut=box(.03,.1,.36,M.woodDark); cut.position.set(ox+9.885,1.14,3.45); scene.add(cut); }           // speaking slot rail
    const hdw=box(.08,.12,1.9,M.woodDark); hdw.position.set(ox+9.88,2.36,3); scene.add(hdw);
    const sillw=box(.1,.06,1.9,M.woodDark); sillw.position.set(ox+9.88,1.1,3); scene.add(sillw);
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
  floorPlane(ox+11,1,22,10,TEX.asphalt,1.4);
  wall("x",ox,ox+22,-3.9,16,0,TEX.brickExt,.45,.2);
  wall("x",ox,ox+22,6,16,0,TEX.brickExt,.45,.2,[[ox+17.3,ox+18.5]]); // restock door gap
  wall("z",-3.9,6,ox+22,16,0,TEX.brickExt,.45,.2);
  wall("z",-3.9,6,ox,8,0,TEX.brickExt,.45,.2,[[2.3,3.7]]); // back-door gap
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
  const deliverySign=routeSign("OLD RESTOCK",1.8,.32,"#f3d29a","#282016");
  deliverySign.position.set(ox+17.0,2.70,4.90); deliverySign.rotation.y=-Math.PI/2;
  put(scene,box(.12,.08,1.95,M.metalDark),ox+17.0,2.90,4.94); scene.add(deliverySign);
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
  const dmp=mkDumpster(); at(dmp,ox+7,0,5.2,Math.PI); addCollider(ox+7,5.2,1.8,1);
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
    for(let seg=0;seg<8;seg++){ const t2=(seg+.5)/8, z1=-3.9+t2*9.9;
      const dip=Math.sin(t2*Math.PI)*sag;
      const c2=box(.03,.03,1.27,new THREE.MeshLambertMaterial({color:0x0c0c0e}));
      c2.position.set(cx,cy-dip,z1); c2.rotation.x=Math.cos(t2*Math.PI)*sag*Math.PI/9.9; scene.add(c2); } }
  // ══ wall furniture: downspouts, AC units, barred window with sickly light ══
  for(const [dx,dz] of[[ox+3.2,-3.66],[ox+15.8,5.76],[ox+20.8,-3.66]]){
    const ds=new THREE.Mesh(new THREE.CylinderGeometry(.07,.07,7.6,7),M.metalDark); ds.position.set(dx,3.8,dz); scene.add(ds);
    const shoe=new THREE.Mesh(new THREE.CylinderGeometry(.07,.09,.5,7),M.metalDark); shoe.position.set(dx,.25,dz+.12); shoe.rotation.x=.6; scene.add(shoe); }
  for(const [ax,az,ry] of[[ox+9.5,-3.78,0],[ox+13.5,5.85,Math.PI],[ox+18.5,-3.78,0]]){
    const ac=box(.8,.55,.42,M.metal); ac.position.set(ax,3.1,az+.2*(ry?-1:1)); scene.add(ac);
    const grill=box(.6,.35,.03,M.metalDark); grill.position.set(ax,3.1,az+(ry?-.42:.42)); scene.add(grill);
    const brk=box(.9,.05,.5,M.metalDark); brk.position.set(ax,2.8,az+.2*(ry?-1:1)); scene.add(brk); }
  { // barred window, south wall — weak sickly green spill (damp SH palette accent)
    const rec=new THREE.Mesh(new THREE.PlaneGeometry(1.1,.9),new THREE.MeshBasicMaterial({color:0x141c12}));
    rec.position.set(ox+10.5,1.9,-3.77); scene.add(rec);
    for(let b2=0;b2<4;b2++){ const bar=box(.04,.9,.04,M.metalDark); bar.position.set(ox+10.1+b2*.27,1.9,-3.73); scene.add(bar); }
    const sill=box(1.2,.07,.14,new THREE.MeshLambertMaterial({map:TEX.concrete})); sill.position.set(ox+10.5,1.42,-3.73); scene.add(sill);
    const wlt=new THREE.PointLight(0x7a9060,.35,4.5,2); wlt.position.set(ox+10.5,1.8,-3.25); scene.add(wlt); }
  // ══ steam grate mid-alley (pulsing translucent plumes) ══
  { const grate=new THREE.Mesh(new THREE.PlaneGeometry(1.0,.7),new THREE.MeshBasicMaterial({color:0x08090b}));
    grate.rotation.x=-Math.PI/2; grate.position.set(ox+13.5,.02,2.4); scene.add(grate);
    for(let gb=0;gb<5;gb++){ const gbar=box(.06,.012,.7,M.metalDark); gbar.position.set(ox+13.15+gb*.18,.03,2.4); scene.add(gbar); }
    const steamTex=tex((g,s)=>{ g.clearRect(0,0,s,s); const r=g.createRadialGradient(s/2,s*.75,6,s/2,s*.45,s*.55);
      r.addColorStop(0,"rgba(170,180,190,.5)"); r.addColorStop(1,"rgba(170,180,190,0)"); g.fillStyle=r; g.fillRect(0,0,s,s); },128);
    for(let sq=0;sq<3;sq++){ const st=new THREE.Mesh(new THREE.PlaneGeometry(.9,1.5),
        new THREE.MeshBasicMaterial({map:steamTex,transparent:true,depthWrite:false,opacity:.28}));
      st.position.set(ox+13.5,.8+sq*.55,2.4); st.rotation.y=sq*1.1; fxSteams.push({mesh:st,zone:ZONE,base:st.position.y}); scene.add(st); } }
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
    po.position.set(px2,py2,-3.78); po.rotation.z=rz; scene.add(po); });
  // ══ chain-link fence partition near the dead end — the neon world beyond, out of reach ══
  { const fenceTex=tex((g,s)=>{ g.clearRect(0,0,s,s); g.strokeStyle="rgba(120,126,134,.8)"; g.lineWidth=2;
      for(let i2=-8;i2<16;i2++){ g.beginPath(); g.moveTo(i2*16,0); g.lineTo(i2*16+s,s); g.stroke();
        g.beginPath(); g.moveTo(i2*16+s,0); g.lineTo(i2*16,s); g.stroke(); } },128);
    fenceTex.wrapS=fenceTex.wrapT=THREE.RepeatWrapping; fenceTex.repeat.set(4,2);
    const fence=new THREE.Mesh(new THREE.PlaneGeometry(9.8,3.2),new THREE.MeshBasicMaterial({map:fenceTex,transparent:true,side:THREE.DoubleSide,depthWrite:false}));
    fence.position.set(ox+20.3,1.6,1.05); fence.rotation.y=Math.PI/2; scene.add(fence);
    for(const fz of[-3.75,-.5,2.7,5.85]){ const fp=new THREE.Mesh(new THREE.CylinderGeometry(.05,.05,3.3,7),M.metalDark); fp.position.set(ox+20.3,1.65,fz); scene.add(fp); }
    const topRail=box(.05,.05,9.8,M.metalDark); topRail.position.set(ox+20.3,3.21,1.05); scene.add(topRail);
    addCollider(ox+20.3,1.05,.25,9.8);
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
  // Camera-facing crescent visible above the alley walls.
  moonSpr=new THREE.Sprite(new THREE.SpriteMaterial({transparent:true,opacity:.95,fog:false,depthWrite:false,map:tex((g,s)=>{
    g.clearRect(0,0,s,s); const gl=g.createRadialGradient(s/2,s/2,10,s/2,s/2,s/2); gl.addColorStop(0,"rgba(220,226,235,.16)"); gl.addColorStop(1,"rgba(220,226,235,0)"); g.fillStyle=gl; g.fillRect(0,0,s,s);
    const cr=document.createElement("canvas"); cr.width=cr.height=s; const c2=cr.getContext("2d");   // crescent cut on its own canvas so the glow behind it stays intact
    c2.fillStyle="#f0ecd8"; c2.beginPath(); c2.arc(s/2,s/2,44,0,7); c2.fill(); c2.globalCompositeOperation="destination-out"; c2.beginPath(); c2.arc(s/2+19,s/2-8,38,0,7); c2.fill();
    g.drawImage(cr,0,0); },128)}));
  moonSpr.scale.setScalar(7); moonSpr.position.set(ox+9,23,1); moonSpr.visible=false; scene.add(moonSpr);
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
    travel("alley",317.9,4.85,Math.PI/2,()=>{ if(GS.alley2){
      if(!GS.heardEntrances.restockReturn)say(null,"The rain has thinned to a hiss. A crescent moon. Sirens on the main road, far off, no business of his.",5400);
      GS.heardEntrances.restockReturn=true;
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
  const no1=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.23,.29),M.paper));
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
    setObjective("Search the boxes. The <b>marks scratched on the walls</b> know which ones — they only show under the <b>torch</b>. <em>(He'll only stomach opening 6.)</em>");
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
  torchClue(terrPhotoMesh.children[1]);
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
      travel("terrace",704.5,9,-Math.PI/2,()=>{
        if(GS.piece3){ setObjective(GS.ending==="B"?"Return to <b>8001</b> and restore the photograph.":"The <b>ledge</b> — their place. Or return to <b>8001</b>."); return; }
        if(!GS.heardEntrances.terrace)say(null,"The roof. Rain in his collar within three steps. The city below is a rumor of light through cloud.",5400);
        GS.heardEntrances.terrace=true;
        setObjective("The <b>music box</b>. Play her song — four chimes, in her order. <em>(The notes know it.)</em>"); });
    } else { AU.rattle(); say(null,"Locked. TERRACE — the key from the boxes."); }
  });
});
/* ════════ ZONE: TERRACE (beats 16–17) ════════ */
let nodes=[], tankWater=null, valves=[], ledgeSpot=null, piece3Mesh=null, note3Mesh=null, musicBox=null;
const LEDGE={x:719.6,z:17.7};
let ledgeLamp;
inZone("terrace",()=>{ const ox=700, W=24, D=18;
  const brick=(w,h,d,tile=.5)=>box(w,h,d,surf(TEX.brickExt,Math.max(w,d),h,tile));
  const stone=lam(0x6a6a62), galv=new THREE.MeshLambertMaterial({map:TEX.metal}), galvD=new THREE.MeshLambertMaterial({map:TEX.metal,color:0x8a9094});
  const add=(m,x,y,z,ry=0)=>{ m.position.set(ox+x,y,z); m.rotation.y=ry; scene.add(m); return m; };
  const lamp=(x,y,z,col,i,dist)=>pl(col,i,dist,ox+x,y,z);

  /* ── deck and parapet ── */
  const deck=floorPlane(ox+W/2,D/2,W,D,TEX.concrete,1.3,0x6a6a70); deck.material=wetMat(deck.material,.5,32);
  for(const [x,z,w,d] of[[W/2,.15,W,.3],[W/2,D-.15,W,.3],[.15,D/2,.3,D],[W-.15,D/2,.3,D]]){
    add(brick(w,1.1,d,.55),x,.55,z); add(box(w+.12,.08,d+.12,stone),x,1.14,z); addCollider(ox+x,z,w+.1,d+.1); }
  for(let x=3;x<W;x+=3)add(box(.09,.006,D-.7,lam(0x191b1d)),x,.006,D/2);                      // felt seams
  for(const [x,z,w,d] of[[8,5,3.2,1.6],[16.5,12.5,2.6,1.4],[21,8.5,2.2,1.8],[4.5,13.2,2.4,1.2]]){ const p=new THREE.Mesh(new THREE.PlaneGeometry(w,d),wetMat(lam(0x0e1218,{transparent:true,opacity:.8}),1,90));
    p.rotation.x=-Math.PI/2; p.position.set(ox+x,.013,z); scene.add(p); }

  // Service pavers lead from the stair hut to the pergola, then on to the valve bank.
  const paver=surf(TEX.concrete,.85,1.25,.8,0xa7a195);
  for(let x=4.45;x<10.5;x+=.92)add(box(.86,.045,1.24,paver),x,.023,9);
  for(let z=2.2;z<7;z+=.92)add(box(1.24,.045,.86,paver),12.5,.023,z);
  /* ── WEST: the stair hut, and a door you can see ── */
  { addOccluder(add(brick(3.2,3.0,3.6),1.9,1.5,9)); add(box(3.6,.14,4.0,M.metalDark),1.9,3.07,9); addCollider(ox+1.9,9,3.2,3.6);
    const td=mkDoor(plateTex("ROOF")); add(td,3.53,0,9.45,Math.PI/2); doorTrim(ox+3.56,0,9,Math.PI/2,lam(0x3a3a36));
    add(box(.5,.06,1.3,stone),3.75,.03,9);                                                    // threshold
    add(box(.06,.5,1.5,lam(0x14181c)),3.56,2.62,9);                                           // transom
    add(routeSign("STAIRS",1.2,.36,"#e6d5ab","#242728"),3.60,2.62,9,Math.PI/2);
    add(box(.2,.14,.3,M.metalDark),3.66,2.95,9); glowPlane(.2,.1,0xf0c070,ox+3.77,2.9,9,Math.PI/2); lamp(4.3,2.6,9,0xe0a858,1.5,9);   // bulkhead lamp over the door
    interact(td,"Back inside",()=>{
      if(GS.ending==="B"&&!GS.piece4){ travel("floor8",1.4,1.1,-Math.PI/2,()=>{
        say(null,"He does not remember the stairs, or the lift. Only the eighth floor arriving, and his own door at the end of it.",5600); }); return; }
      AU.doorHeavy(); travel("floor21",616,4.6,Math.PI); });
    const no2=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.24,.31),M.paper)); add(no2,3.52,1.45,7.9,Math.PI/2);
    add(box(.04,.04,.01,lam(0x8a2a22)),3.525,1.57,7.9,Math.PI/2);                             // the pin
    interact(no2,"A note, taped beside the roof door",()=>{ AU.paper(); collectNote("n_order2"); openNote("n_order2"); });
    // the electric meter on the hut's south face, with her second chime under it
    const meter=group(); put(meter,box(.44,.54,.16,M.metalDark),0,0,0); put(meter,new THREE.Mesh(new THREE.PlaneGeometry(.22,.22),new THREE.MeshBasicMaterial({color:0x2a4a2a})),0,.06,-.085,0,Math.PI,0);
    put(meter,box(.3,.06,.02,lam(0x8a8478)),0,-.16,-.085); add(meter,1.9,1.5,7.1); add(box(.06,1.3,.06,M.metalDark),1.9,.6,7.15);
    interact(meter,"The electric meter",()=>say(null,"The dial creeps. Something in this building is still hungry. Below the meter — a glint."));
    add(box(.2,.12,.26,M.metalDark),1.9,2.5,7.05); lamp(1.9,2.2,6.5,0xb8c8a8,.9,6);
    const mast=add(box(.04,1.8,.04,M.metalDark),3.46,4.0,9.6); mast.rotation.z=.07;
    for(let i=0;i<3;i++){ const bar=add(box(.8-i*.2,.03,.03,M.metalDark),3.46+.05*i,4.3+i*.24,9.6,.3); bar.rotation.z=.07; }
    interact(mast,"A bent television aerial",()=>say(null,"Every aerial on this roof leans toward a broadcast that ended years ago. Nobody has climbed up to correct them."),{range:5}); }

  /* ── SOUTH: chimney stack, valve bank, water tank ── */
  { add(brick(1.5,3.3,1.1),5.9,1.65,.85); add(box(1.7,.12,1.3,stone),5.9,3.36,.85); for(const a of[-.35,.35])add(cylinder(.16,.2,.5,8,lam(0x6a3a2a)),5.9+a,3.66,.85); addCollider(ox+5.9,.85,1.5,1.1); }
  const dotTex=n=>tex((g,s)=>{ g.clearRect(0,0,s,s); g.fillStyle="#e8d8a0"; for(let i=0;i<n;i++){ g.beginPath(); g.arc(s/2+(i-(n-1)/2)*34,s/2,13,0,7); g.fill(); } },128);
  { // a steel board on posts behind the valves: what they are, and a mark over each
    add(box(6.6,1.0,.06,lam(0x23282c)),12.5,1.95,.42); for(const x of[9.4,12.5,15.6])add(box(.08,2.5,.08,M.metalDark),x,1.25,.46);
    const t=add(decal(tex((g,s)=>{ g.clearRect(0,0,s,s); g.fillStyle="#c8b878"; g.font="bold 26px Courier New"; g.textAlign="center"; g.fillText("TANK FILL · OPEN IN ORDER",s/2,s/2+9); },512),5.6,.3),12.5,2.28,.46); t.material.map.repeat.set(1,.12); t.material.map.offset.set(0,.44);
    add(box(.3,.14,.2,M.metalDark),12.5,2.56,.5); glowPlane(.24,.08,0xf0c070,ox+12.5,2.5,.62); lamp(12.5,2.3,1.4,0xd8a860,1.3,8);
    [[10,1],[12.5,2],[15,3]].forEach(([x,n])=>{ const v=mkValve(); at(v,ox+x,0,1.0,0); addCollider(ox+x,1.0,.4,.4);
      add(decal(dotTex(n),.62,.62),x,1.78,.47); v.userData.idx=n; valves.push(v); interact(v,`Valve — ${"•".repeat(n)}`,()=>turnValve(v)); });
    add(box(9.3,.1,.1,M.metal),13.4,.22,.72); for(const x of[9.4,11.2,13.8,16.4])add(box(.08,.22,.08,M.metalDark),x,.11,.72);   // manifold along the parapet...
    add(box(.1,.1,1.9,M.metal),18.0,.22,1.62); add(box(.6,.1,.1,M.metal),18.3,.22,2.5); add(box(.1,1.1,.1,M.metal),18.6,.7,2.5); }   // ...and into the tank
  { const TX=19.6, TZ=2.6, tank=group();
    addOccluder(put(tank,new THREE.Mesh(new THREE.CylinderGeometry(1.2,1.2,1.6,14,1,true),new THREE.MeshLambertMaterial({map:TEX.metal,side:THREE.DoubleSide})),0,2.0,0));
    put(tank,cylinder(1.2,1.2,.06,14,galvD),0,1.2,0); for(const y of[1.3,2.0,2.7])put(tank,new THREE.Mesh(new THREE.TorusGeometry(1.21,.03,5,18),M.metalDark),0,y,0,Math.PI/2);
    for(const [lx,lz] of[[-.85,-.85],[.85,-.85],[-.85,.85],[.85,.85]])put(tank,box(.12,1.2,.12,M.metalDark),lx,.6,lz);
    for(const a of[0,Math.PI/2])put(tank,box(2.4,.06,.06,M.metalDark),0,.5,0,0,a+Math.PI/4,0);
    // Keep the fittings in tank space. World-space copies used to float over the steps.
    const zinc=wetMat(lam(0x818e8e),.29,30);
    const boltGeo=new THREE.SphereGeometry(.025,6,4);
    for(let i=0;i<14;i++){
      const a=i*Math.PI/7;
      for(const y of [1.3,2.7])put(tank,new THREE.Mesh(boltGeo,zinc),Math.sin(a)*1.231,y,Math.cos(a)*1.231);
    }
    put(tank,pad(.693,.203,.046,M.metalDark),0,2.322,1.195);
    propLabel(tank,'RAIN RESERVE',.64,.158,0,2.322,1.221);
    at(tank,ox+TX,0,TZ,0); addCollider(ox+TX,TZ,2.5,2.5);
    const deckHeight=2, deckStart=TX-2.16, tread=.40, stairStart=deckStart-7*tread;
    for(let i=0;i<7;i++){ const top=(i+1)*.25;
      add(box(tread,top,1.2,galv),stairStart+(i+.5)*tread,top/2,TZ); }
    add(box(1.0,deckHeight,1.25,galv),TX-1.66,deckHeight/2,TZ);
    for(const rz of[TZ-.62,TZ+.62]){ add(box(1.08,.05,.05,M.metalDark),TX-1.66,deckHeight+.9,rz); for(const px of[TX-2.1,TX-1.22])add(box(.05,.9,.05,M.metalDark),px,deckHeight+.45,rz); }
    addCollider(ox+TX-1.66,TZ-.68,1.15,.16); addCollider(ox+TX-1.66,TZ+.68,1.15,.16);
    ZONES.terrace.ground=(x,z)=>{ const lx=x-ox;
      if(Math.abs(x-LEDGE.x)<=.6&&z>=D-1.12&&z<D-.39)return z<D-.86?.20:z<D-.62?.40:.60;
      if(z<TZ-.62||z>TZ+.62||lx<stairStart||lx>TX-1.16)return 0;
      return lx>=deckStart?deckHeight:(1+Math.floor((lx-stairStart)/tread))*.25; };
    tankWater=new THREE.Mesh(new THREE.CylinderGeometry(1.14,1.14,.06,14),wetMat(lam(0x1a2c34),.9,70)); add(tankWater,TX,1.35,TZ);
    add(cylinder(.05,.07,3.4,6,M.metalDark),TX+1.9,1.7,TZ+1.9); add(box(.3,.12,.2,M.metalDark),TX+1.75,3.35,TZ+1.75); lamp(TX+1.3,3.0,TZ+1.3,0xb8c8d8,1.2,9);   // a work lamp over the tank
    addCollider(ox+TX+1.9,TZ+1.9,.2,.2);
    const mkN=(x,y,z,ry,idx,label)=>{ const n=mkNode(); n.position.set(ox+x,y,z); n.rotation.y=ry; scene.add(n); n.userData.idx=idx; nodes.push(n); interact(n,label,()=>strikeNode(n)); return n; };
    /* four chimes — her order: meter(2) → wall(1) → water(3) → where they sat(4) */
    mkN(5.9,1.3,1.44,0,1,"A brass chime, set into the chimney wall");
    mkN(1.9,.78,7.14,Math.PI,2,"A brass chime, under the meter");
    const floatingChime=mkN(TX,1.42,TZ,-Math.PI/2,3,"A chime, deep in the tank");
    floatingChime.userData.float=true;
    floatingChime.userData.ix.range=3.1;
    mkN(18.42,1.25,17.5,Math.PI,4,"A brass chime, by the ledge"); }

  /* ── CENTRE: the pergola, the music box, somewhere to sit ── */
  { const CX=12, CZ=8.5, wood=M.woodDark;
    for(const [px,pz] of[[-2.2,-2.2],[2.2,-2.2],[-2.2,2.2],[2.2,2.2]]){ add(box(.14,2.7,.14,wood),CX+px,1.35,CZ+pz); addCollider(ox+CX+px,CZ+pz,.24,.24); }
    for(const pz of[-2.2,2.2])add(box(5.0,.12,.14,wood),CX,2.7,CZ+pz); for(let i=-2;i<=2;i++)add(box(.1,.1,5.0,wood),CX+i*1.05,2.8,CZ);
    let nb=0; for(const pz of[-2.2,0,2.2])for(let i=0;i<9;i++){ const t=i/8, x=CX-2.1+t*4.2, y=2.56-Math.sin(t*Math.PI)*.28, on=(nb++)%4!==2;
      const b=add(new THREE.Mesh(new THREE.SphereGeometry(.05,6,5),new THREE.MeshBasicMaterial({color:on?0xf6c878:0x2a2620})),x,y,CZ+pz); if(nb===6)fxFairyBulb=b;
      if(i<8){
        const nextY=2.56-Math.sin((i+1)*Math.PI/8)*.28;
        rod(scene,[ox+x,y,CZ+pz],[ox+x+.525,nextY,CZ+pz],.008,M.black,5);
      } else {
        for(const side of [-1,1])rod(scene,[ox+CX+side*2.1,2.56,CZ+pz],[ox+CX+side*2.1,2.81,CZ+pz],.008,M.black,5);
      } }
    lamp(CX,2.3,CZ,0xf0b860,1.5,10); lamp(CX-1.6,2.3,CZ+2,0xf0b860,.5,6); lamp(CX+1.6,2.3,CZ-2,0xf0b860,.5,6);
    const tb=mkTable(.8,.8,.66,M.wood); at(tb,ox+CX,0,CZ,0); addCollider(ox+CX,CZ,.8,.8);
    musicBox=mkMusicBox(); add(musicBox,CX,.69,CZ);
    interact(musicBox,"The music box",()=>{
      if(GS.piece3){ say(null,"It has played what it kept. The cylinder rests."); return; }
      say(null,"Four brass chimes, scattered over the roof, wired back to this box. It wants them struck in her order.",6400);
      if(!GS.tankFilled)setObjective("Follow the <b>cables</b> from the music box to four chimes. One is in the <b>dry tank</b>: the three <b>valves</b> fill it."); });
    piece3Mesh=mkPiece(); piece3Mesh.scale.setScalar(1.6); add(piece3Mesh,CX+.3,.72,CZ+.28); piece3Mesh.visible=false;
    const ix3=interact(piece3Mesh,"Take Puzzle Piece #3",()=>{ piece3Mesh.visible=false; ix3.enabled=false; GS.piece3=true; give("piece3","🧩","PIECE #3"); afterPiece3(); }); ix3.enabled=false; piece3Mesh.userData.ix3=ix3;
    note3Mesh=new THREE.Mesh(new THREE.PlaneGeometry(.22,.28),new THREE.MeshLambertMaterial({map:TEX.noteSmall})); note3Mesh.rotation.x=-Math.PI/2; note3Mesh.rotation.z=.5; note3Mesh.position.set(ox+CX-.28,.7,CZ-.22); note3Mesh.visible=false; scene.add(note3Mesh);
    const ixn3=interact(note3Mesh,"A note, hidden under the box",()=>{ AU.paper(); collectNote("n_terrace"); openNote("n_terrace"); }); ixn3.enabled=false; note3Mesh.userData.ixn3=ixn3;
    const bn=mkBench(); at(bn,ox+CX,0,CZ+3.6,Math.PI); addCollider(ox+CX,CZ+3.6,1.9,.6);
    interact(bn,"A bench, facing the city",()=>say(null,"Two dents in the slats, side by side. Rain has not filled them in."));
    for(const [x,z,ry] of[[CX-1.3,CZ-.4,1.9],[CX+1.25,CZ+.5,-1.3]]){ const ch=mkChair(); at(ch,ox+x,0,z,ry); addCollider(ox+x,z,.5,.5); }
    // brass cables on the roof, from the box to each chime
    const cm=new THREE.MeshLambertMaterial({color:0xb09652,emissive:0x30240e}), seg=(x0,z0,x1,z1)=>add(box(Math.abs(x1-x0)+.06,.03,Math.abs(z1-z0)+.06,cm),(x0+x1)/2,.065,(z0+z1)/2), riser=(x,z,h)=>add(box(.05,h,.05,cm),x,h/2,z);
    seg(CX,CZ,CX,6.5); seg(CX,6.5,1.9,6.5); seg(1.9,6.5,1.9,7.0); riser(1.9,7.06,.6);                       // → meter
    seg(5.9,6.5,5.9,1.5); riser(5.9,1.46,1.1);                                                              // → chimney
    seg(CX,CZ,18.4,CZ); seg(18.4,CZ,18.4,3.6); riser(18.4,3.6,1.2);
    rod(scene,[ox+18.4,1.2,3.6],[ox+18.77,1.31,3.44],.027,cm);                                         // → tank
    seg(18.4,CZ,18.4,17.4); riser(18.4,17.45,1.05);                                                         // → ledge
    add(box(.34,.08,.34,M.metalDark),CX,.04,CZ+.5); }

  /* ── NORTH-EAST: the ledge. Nothing stands in front of it. ── */
  { const lx=LEDGE.x-ox, lz=D-.15, st=surf(TEX.concrete,1.8,1,.8,0x9a968c);
    add(box(1.9,.14,1.25,st),lx,1.21,lz+.3);                                                  // a wide flat stone, proud of the wall
    for(const sx of[-1.08,1.08]){ add(brick(.34,1.7,.5),lx+sx,.85,lz); add(box(.44,.08,.6,stone),lx+sx,1.74,lz); }
    for(const [z,top,depth] of[[D-.99,.2,.26],[D-.74,.4,.24],[D-.505,.6,.23]])
      add(box(1.2,top,depth,st),lx,top/2,z);
    add(box(1.2,.05,.7,lam(0x5a2a2a)),lx-.1,1.305,lz+.15,.08);                                                // her blanket
    for(const sx of[-.45,.3])add(cylinder(.04,.035,.09,8,lam(0xb8b0a0)),lx+sx,1.36,lz+.45);                        // two cups
    const crescent=new THREE.Mesh(new THREE.TorusGeometry(.055,.009,5,14,Math.PI*1.65),lam(0xb3a079));
    add(crescent,lx+1.08,1.39,lz-.256,Math.PI);crescent.rotation.z=-.4;
    const lan=group(); put(lan,box(.16,.04,.16,M.metalDark),0,.02,0); const flame=put(lan,box(.11,.18,.11,new THREE.MeshBasicMaterial({color:0x2a2620})),0,.13,0); put(lan,box(.18,.03,.18,M.metalDark),0,.235,0); add(lan,lx+.75,1.28,lz+.1);
    const l=lamp(lx+.4,1.9,lz-.5,0xf0b860,0,8);
    const beam=new THREE.Mesh(new THREE.ConeGeometry(1.7,5.5,12,1,true),new THREE.MeshBasicMaterial({color:0xf0b860,transparent:true,opacity:.055,blending:THREE.AdditiveBlending,depthWrite:false,side:THREE.DoubleSide,fog:false}));
    add(beam,lx,3.4,lz); beam.visible=false; ledgeLamp={l,m:flame,beam};
    ledgeSpot=group(); put(ledgeSpot,box(1.5,.5,.9,new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false})),0,1.4,.1);   // the whole seat is the thing you use
    ledgeSpot.position.set(LEDGE.x,0,lz); ledgeSpot.visible=false; scene.add(ledgeSpot);
    const ixL=interact(ledgeSpot,"The ledge — their spot",()=>ledgeChoice(),{range:3.4}); ixL.enabled=false; ledgeSpot.userData.ix=ixL; }

  /* ── roof plant, kept to the north-west and out of every sight line that matters ── */
  { const acFrame=add(box(2.3,.22,.9,M.metalDark),5.5,.2,15.9);
    for(const ax of[4.9,6.1]){ add(box(.95,.72,.72,galvD),ax,.68,15.9); const f=add(decal(tex((g,s)=>{ g.fillStyle="#3a4044"; g.fillRect(0,0,s,s); g.fillStyle="#262c30"; for(let i=0;i<12;i++)g.fillRect(8,8+i*20,s-16,8);
        g.beginPath(); g.arc(s/2,s/2,s*.3,0,7); g.strokeStyle="#565e64"; g.lineWidth=5; g.stroke(); },128),.8,.6),ax,.7,15.53,Math.PI); f.material.opacity=1; }
    addCollider(ox+5.5,15.9,2.5,1.1);
    interact(acFrame,"The condenser units",()=>say(null,"One fan turns, slow as a second hand. Twenty-one floors of other people's warm rooms, exhaled here."));
    for(const [x,z,on] of[[9.6,15.2,true],[12.0,15.2,false]]){ add(box(1.5,.4,1.1,lam(0x3a3c3e)),x,.2,z); addCollider(ox+x,z,1.5,1.1);
      const gl=new THREE.Mesh(new THREE.PlaneGeometry(1.3,.9),new THREE.MeshBasicMaterial({color:on?0xb89048:0x0c0e12})); gl.rotation.x=-Math.PI/2+.12; gl.position.set(ox+x,.46,z); scene.add(gl); if(on)lamp(x,1.0,z,0xd0a050,.7,5); }
    const stT=tex((g,s)=>{ g.clearRect(0,0,s,s); const rr=g.createRadialGradient(s/2,s*.7,6,s/2,s*.45,s*.55); rr.addColorStop(0,"rgba(180,186,196,.5)"); rr.addColorStop(1,"rgba(180,186,196,0)"); g.fillStyle=rr; g.fillRect(0,0,s,s); },128);
    for(const [x,z] of[[2.2,3.4],[22.4,11]]){ add(cylinder(.22,.26,1.3,8,M.metal),x,.65,z); add(cylinder(.34,.3,.14,8,M.metalDark),x,1.4,z); addCollider(ox+x,z,.6,.6);
      for(let q=0;q<3;q++){ const s2=new THREE.Mesh(new THREE.PlaneGeometry(1.2,1.8),new THREE.MeshBasicMaterial({map:stT,transparent:true,depthWrite:false,opacity:.3})); s2.position.set(ox+x,2.2+q*.7,z); s2.rotation.y=q*1.1; fxSteams.push({mesh:s2,zone:ZONE,base:s2.position.y}); scene.add(s2); } }
    add(cylinder(.05,.08,7,6,M.metalDark),1.2,3.5,1.3); addCollider(ox+1.2,1.3,.3,.3); for(let i=0;i<4;i++)add(box(1.1-i*.2,.04,.04,M.metalDark),1.2,3.6+i*.8,1.3,i*.8);
    const bc=add(new THREE.Mesh(new THREE.SphereGeometry(.12,6,5),new THREE.MeshBasicMaterial({color:0xe03028})),1.2,7.1,1.3); fxBeacons.push(bc);
    const dish=add(new THREE.Mesh(new THREE.SphereGeometry(.5,10,6,0,6.3,0,1.0),lam(0x8a8c88,{side:THREE.DoubleSide})),1.6,1.9,16.8); dish.rotation.set(1.1,0,.6); add(cylinder(.03,.03,1.4,5,M.metalDark),1.6,1.2,16.8); }

  /* ── light: a moon behind cloud, the city's glow over the north parapet, and practicals ── */
  { const moon=new THREE.DirectionalLight(0x7c94c0,.62); moon.position.set(ox+2,14,-6); moon.target.position.set(ox+W/2,0,D/2); scene.add(moon); scene.add(moon.target);
    lamp(W/2,6,D/2,0x566a90,.7,34); lamp(W/2,1.4,D+1.5,0xc88848,.7,12); lamp(-1.5,2.6,5,0x48c8d8,.5,14); }

  /* ── THE CITY ── */

  { const c=document.createElement("canvas"); c.width=c.height=512; const g=c.getContext("2d"); g.fillStyle="#05060a"; g.fillRect(0,0,512,512);      // the streets, far below
    for(let i=0;i<9;i++){ const p=20+i*58+((i*13)%9); g.fillStyle="rgba(120,84,40,.5)"; g.fillRect(p,0,7,512); g.fillRect(0,p,512,7);
      for(let q=0;q<512;q+=13){ g.fillStyle=(q+i)%3?"#f0b050":"#ffe0a0"; g.fillRect(p+2,q,2,2); g.fillRect(q,p+2,2,2); }
      for(let q=0;q<10;q++){ g.fillStyle=q%2?"#ff5040":"#fff6e0"; g.fillRect(p+(q%2?1:5),(q*53+i*31)%512,2,3); g.fillRect((q*47+i*17)%512,p+(q%2?1:5),3,2); } }
    for(let i=0;i<500;i++){ g.fillStyle=["#e8b860","#9cc4dc","#e06a50","#70d090"][i%4]; g.globalAlpha=.25+Math.random()*.6; g.fillRect(Math.random()*512,Math.random()*512,2,2); } g.globalAlpha=1;
    const t=new THREE.CanvasTexture(c); t.magFilter=THREE.NearestFilter; t.wrapS=t.wrapT=THREE.RepeatWrapping; t.repeat.set(2,2);
    const city=new THREE.Mesh(new THREE.PlaneGeometry(560,560),new THREE.MeshBasicMaterial({map:t,fog:false})); city.rotation.x=-Math.PI/2; city.position.set(ox+W/2,-62,D/2); scene.add(city); }
  { // buildings with storeys you can count: window bays in runs, some floors lit end to end, dark service bands, a crown
    let q=4242; const R=()=>{ q=(q*16807)%2147483647; return q/2147483647; };
    const facade=()=>tex((g,s)=>{ g.fillStyle=["#0b0c10","#0e0d0c","#0a0d10"][(R()*3)|0]; g.fillRect(0,0,s,s);
      const cols=6+((R()*4)|0), rows=12, cw=s/cols, rh=s/rows, warm=R()<.75;
      for(let r=0;r<rows;r++){ const floorLit=R()<.12, band=r%6===5;
        for(let c2=0;c2<cols;c2++){ if(band){ g.fillStyle="#050608"; g.fillRect(c2*cw,r*rh+rh*.3,cw,rh*.4); continue; }
          const lit=floorLit?R()<.8:R()<.16; g.fillStyle=lit?(R()<.2?"#9cc0d8":warm?"#e2b25e":"#d8c890"):"#12151a"; g.globalAlpha=lit?.55+R()*.45:1;
          g.fillRect(c2*cw+cw*.18,r*rh+rh*.22,cw*.64,rh*.56); g.globalAlpha=1; } } },128);
    const fT=[facade(),facade(),facade(),facade(),facade()], dark=new THREE.MeshBasicMaterial({color:0x06070a,fog:false}), cx=ox+W/2, cz=D/2;
    const tower=(x,z,w,d,top,h,detail)=>{ const t=fT[(R()*5)|0].clone(); t.needsUpdate=true; t.repeat.set(Math.max(1,Math.round(w/7)),Math.max(1,Math.round(h/30)));
      const m=new THREE.MeshBasicMaterial({map:t,fog:false}), b=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),[m,m,dark,dark,m,m]); b.position.set(x,top-h/2,z); b.rotation.y=R()*.3-.15; scene.add(b);
      if(!detail)return; const k=R();
      if(k<.4){ const tk=cylinder(1.4,1.4,2.4,10,new THREE.MeshBasicMaterial({color:0x14171c,fog:false})); tk.position.set(x+w*.2,top+2.6,z); scene.add(tk); for(const a of[-1,1]){ const lg=box(.14,1.4,.14,dark); lg.position.set(x+w*.2+a,top+.7,z); scene.add(lg); } }
      else if(k<.7){ const crown=box(w*.6,2.2,d*.6,new THREE.MeshBasicMaterial({color:0x0c0e12,fog:false})); crown.position.set(x,top+1.1,z); scene.add(crown);
        const strip=box(w*.6+.05,.3,d*.6+.05,new THREE.MeshBasicMaterial({color:[0xd0a050,0x60c0d0,0xd05868][(R()*3)|0],fog:false})); strip.position.set(x,top+2.1,z); scene.add(strip); }
      else { const an=box(.14,7,.14,dark); an.position.set(x,top+3.5,z); scene.add(an); const bc=new THREE.Mesh(new THREE.SphereGeometry(.28,6,5),new THREE.MeshBasicMaterial({color:0xe03028,fog:false})); bc.position.set(x,top+7.1,z); fxBeacons.push(bc); scene.add(bc); } };
    for(const [r1,r2,tMin,tMax,n,det] of[[20,30,-14,1,9,true],[34,52,-6,12,13,true],[60,95,4,34,16,false]])
      for(let i=0;i<n;i++){ const a=i/n*Math.PI*2+R()*.4, rad=r1+R()*(r2-r1), w=6+R()*8, d=6+R()*7, top=tMin+R()*(tMax-tMin);
        if(Math.abs(Math.sin(a))>.5&&Math.cos(a)>.2&&rad<34&&top>-4)continue;                    // keep the view north-east of the ledge open
        tower(cx+Math.cos(a)*rad,cz+Math.sin(a)*rad,w,d,top,70+top,det); }
    // the hoarding on the next roof west, half its neon gone
    const hb=group(); for(const a of[-3,0,3]){ put(hb,box(.14,6,.14,M.metalDark),a,3,0); put(hb,box(.1,4.6,.1,M.metalDark),a,2.2,-1.2,.5); } put(hb,box(7.4,3,.16,lam(0x101216)),0,5,0);
    const sg=new THREE.Mesh(new THREE.PlaneGeometry(7,2.6),new THREE.MeshBasicMaterial({fog:false,map:tex((c2,s)=>{ c2.fillStyle="#0a0c10"; c2.fillRect(0,0,s,s); c2.font="bold 64px Courier New"; c2.textAlign="center";
      c2.shadowColor="#40c8d8"; c2.shadowBlur=18; c2.fillStyle="#70e0f0"; c2.fillText("MERI",s*.33,s*.55); c2.shadowBlur=0; c2.fillStyle="rgba(40,90,100,.7)"; c2.fillText("DIAN",s*.73,s*.55);
      c2.shadowColor="#e06080"; c2.shadowBlur=12; c2.fillStyle="#f08098"; c2.font="bold 26px Courier New"; c2.fillText("NEVER  CLOSES",s/2,s*.8); },256)}));
    sg.material.map.repeat.set(1,.5); sg.material.map.offset.set(0,.12); put(hb,sg,0,5,.1); hb.position.set(ox-13,-6,4); hb.rotation.y=Math.PI/2+.2; scene.add(hb); }
});

/* ambient FX ticker: steam drift · neon buzz · beacon blink · fairy flicker (cheap, 9 fps) */
setInterval(()=>{ try{
  const t2=performance.now()/1000;
  fxSteams.forEach(({mesh,zone,base},i)=>{
    if(zone!==curZone)return;
    const phase=(t2*.24+i*.36)%1;
    mesh.position.y=base+phase*.65;
    mesh.material.opacity=.22*Math.sin(phase*Math.PI);
    mesh.rotation.y=t2*.12+i;
  });
  if(curZone==="alley"){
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
const ledgeView={pose:null,motion:null};
function moveSceneCamera(poses,duration,done,{start=ledgeView.pose??[camera.position.x,camera.position.y,camera.position.z,player.yaw,player.pitch],street=false}={}){
  const keys=[start,...poses];
  for(let i=1;i<keys.length;i++){
    const previousYaw=keys[i-1][3], difference=keys[i][3]-previousYaw;
    keys[i][3]=previousYaw+Math.atan2(Math.sin(difference),Math.cos(difference));
  }
  uiOpen=street?"street-look":"ledge";
  if(reducedMotion()){
    if(street){
      ledgeView.pose=start;
      later(done,2100);
    } else {
      ledgeView.pose=keys.at(-1);
      done();
    }
    return;
  }
  if(!street)root.classList?.add("cine");
  ledgeView.motion={keys,duration,done,elapsed:0,street};
}
function streetReveal(){
  const eye=player.floorY+CFG.eye;
  const avenue=[player.x,eye,player.z,Math.PI,.07];
  const home=[player.x,eye,player.z,player.yaw,player.pitch];
  fxCars[0].m.position.x=-101;
  fxCars[2].m.position.x=-75;
  fxWalkers[0].m.position.x=-95;
  moveSceneCamera([avenue.slice(),home],3.1,()=>{
    ledgeView.pose=null; uiOpen=null;
  },{start:avenue,street:true});
}
function tickLedgeCamera(dt){
  const motion=ledgeView.motion;
  if(!motion)return;
  const {keys,duration,done}=motion;
  motion.elapsed+=dt;
  // Keep the street visible for one second and use the rest for a single turn.
  const time=motion.street?1+THREE.MathUtils.clamp((motion.elapsed-1)/(duration-1),0,1)
    :Math.min(1,motion.elapsed/duration)*(keys.length-1);
  const i=Math.min(keys.length-2,Math.floor(time));
  const progress=time-i, ease=progress*progress*(3-2*progress);
  ledgeView.pose=keys[i].map((value,j)=>value+(keys[i+1][j]-value)*ease);
  if(time===keys.length-1){
    ledgeView.motion=null;
    root.classList?.remove("cine");
    done();
  }
}
function ledgeChoice(){
  uiOpen="choice"; document.exitPointerLock?.();
  $("choiceText").textContent="Choose what to do at the ledge.";
  $("choiceA").textContent="SIT ON THE LEDGE";
  $("choiceB").textContent="STEP BACK — THERE IS ONE THING LEFT UNDONE";
  $("choiceOverlay").classList.add("show");
  $("choiceA").onclick=()=>{ $("choiceOverlay").classList.remove("show"); ledgeSecond(); };
  $("choiceB").onclick=()=>{ $("choiceOverlay").classList.remove("show"); uiOpen=null; relock(); startEndingB(); };
}
function ledgeSecond(){
  const {x,z}=LEDGE;
  moveSceneCamera([[x,2.05,z-.75,Math.PI,-.12],[x,2.3,z+.15,Math.PI,-.2],[x,1.95,z+.45,Math.PI+.25,-.14]],3.6,showSeatedChoice);
}
function showSeatedChoice(){
  uiOpen="choice";
  $("choiceText").textContent="Ending A ends Thomas’s life and this playthrough. You can still return to the apartment.";
  $("choiceA").textContent="END HIS LIFE — ENDING A";
  $("choiceB").textContent="STAND UP · GO BACK DOWN";
  $("choiceOverlay").classList.add("show");
  $("choiceA").onclick=()=>{ $("choiceOverlay").classList.remove("show"); uiOpen=null; endingA(); };
  $("choiceB").onclick=()=>{
    $("choiceOverlay").classList.remove("show");
    moveSceneCamera([[LEDGE.x,2.2,LEDGE.z-.3,Math.PI,0],[player.x,player.floorY+CFG.eye,player.z,player.yaw,player.pitch]],2,()=>{
      ledgeView.pose=null; uiOpen=null; relock(); startEndingB();
    });
  };
}
function endingA(){
  root.classList?.remove("playing");
  root.classList?.add("finale"); torchOn=false;
  GS.ending="A"; running=false; document.exitPointerLock?.();
  speech?.stop(.12); clearCaption();
  clearTimeout(hintTimer);
  $("hintText").textContent="";
  setLoop("wind",false);
  const f=$("fader");
  // Hold on the skyline, then let the sound carry the rest over black.
  f.style.transition="opacity 3500ms ease-in-out"; later(()=>{ f.style.opacity=1; },540);
  setLoop("siren",true);
  later(()=>{
    ledgeView.pose=null;
    finishGame("THE DROP",
      `<span style="color:#a89a7c">ENDING A of 2</span><br><br>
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
function setSafeOpen(open){
  safeProp.userData.door.rotation.y=open?-1.63:0;
  safeProp.userData.tray.position.z=open?.306:0;
}
const metroObjective="The <b>metro</b>. Down, out the front doors, to the end of the street. <b>Go to her.</b>";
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
  safeProp=mkSafe(); safeProp.position.set(3.75,.086,12.766); safeProp.rotation.y=Math.PI; scene.add(safeProp);
  interact(safeProp,"Eileen's safe — inside the wardrobe",()=>{
    if(GS.safeOpen)return;
    if(GS.safeKey&&inv.has("key_safe")){
      GS.safeOpen=true; AU.key(); AU.creak(); setSafeOpen(true);
      say(null,"The four-part key turns like it was oiled yesterday. Inside: photographs. A dried flower. A ring box. And a letter with his name on it — her exact hand.",6800);
      afterSpeech(()=>{ collectNote("n_letter");
        setObjective(metroObjective);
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
let trainGrp=null, figureBoarded=false, boardDoor=null, metroDoorSlide=0;
let platformTime=0,boardingTime=0,boardingShot=false;
function endBoardingShot(){
  if(!boardingShot)return;
  boardingShot=false;
  root.classList?.remove("cine");
  player.yaw=Math.atan2(player.x-boardDoor.position.x,player.z-boardDoor.position.z);
  player.pitch=-.08;
  keys.KeyE=false;
}
function frameBoarding(){
  // Match the opening train. The player stays on the platform wherever they stopped.
  camera.position.set(813.49,1.43,3.29);
  camera.lookAt(814,1.08,6.69);
}
const metroDoorLeaves=[];
function setMetroDoors(open){
  metroDoorSlide=open;
  metroDoorLeaves.forEach((leaf,i)=>leaf.position.x=(i?1:-1)*(.30+.62*open));
}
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
  const sg=routeSign("HOMEBOUND · LOCAL",3,.38,"#d4d9d5","#16191c");
  sg.position.set(ox+14,2.8,5.8); sg.rotation.y=Math.PI; scene.add(sg);
  for(const x of[ox+12.85,ox+15.15])put(scene,box(.04,.24,.04,M.metalDark),x,3.1,5.8);
  for(const x of[ox+6,ox+14,ox+22]){ const f=mkFluorescent(); f.position.set(x,3.14,3); scene.add(f); }
  trainGrp=new THREE.Group(); scene.add(trainGrp);
  // the same rolling stock as the train he arrived on: painted silver body, blue waistband, clear glass onto a lit interior
  const carMat=new THREE.MeshLambertMaterial({color:0x9ba5a8});
  const winGlass=new THREE.MeshBasicMaterial({color:0x7896a4,transparent:true,opacity:.1,depthWrite:false});
  for(let c=0;c<3;c++){ const cx=c*9-9;
    const car=new THREE.Group();
    const roof=box(8.6,.26,2.2,carMat); roof.position.set(cx,2.44,0); car.add(roof);
    const lower=box(8.6,.52,2.2,carMat); lower.position.set(cx,.34,0); car.add(lower);
    const rear=box(8.6,1.65,.12,carMat); rear.position.set(cx,1.38,.99); car.add(rear);
    const frontTop=box(8.6,.3,.12,carMat); frontTop.position.set(cx,2.1,-1.02); car.add(frontTop);
    trainSide(car,cx-4.3,cx+4.3,[0],.34,.12,.82,-1.02,carMat);
    trainGrp.add(car);
    for(const dx of[-4.03,-2.4,-.8,.8,2.4,4.03]){
      put(car,box(.48,1.04,.12,carMat),cx+dx,1.48,-1.02);
    }
    trainSide(car,cx-4.3,cx+4.3,[0],.36,.12,1.15,-1.02,carMat);
    for(let w=0;w<5;w++){ const wx=cx-3.2+w*1.6;
      if(c===1&&Math.abs(wx)<1.05)continue;
      const win=new THREE.Mesh(new THREE.PlaneGeometry(1.1,.7),winGlass); win.position.set(wx,1.7,-1.12); win.rotation.y=Math.PI; trainGrp.add(win);
      for(const [fy,fh] of[[2.07,.05],[1.33,.05]]){ const fr=box(1.16,fh,.04,M.metalDark); fr.position.set(wx,fy,-1.14); trainGrp.add(fr); }
      for(const fx of[-.565,.565]){ const fr=box(.035,.78,.04,M.metalDark); fr.position.set(wx+fx,1.7,-1.14); trainGrp.add(fr); }
    }
    const floor=box(8.2,.08,1.8,surf(TEX.hallFloor,8.2,1.8,1.0)); floor.position.set(cx,.58,0); trainGrp.add(floor);
    const ceiling=box(8.2,.08,1.8,surf(TEX.metal,8.2,1.8,1.6,0x808a88)); ceiling.position.set(cx,2.42,0); trainGrp.add(ceiling);
    const innerWall=box(8.1,1.65,.08,surf(TEX.metal,8.1,1.65,1.8,0x8c9490)); innerWall.position.set(cx,1.48,.78); trainGrp.add(innerWall);
    for(const sx of[-2.7,0,2.7]){ const seat=pad(1.7,.12,.42,new THREE.MeshLambertMaterial({color:0x4d4540})); seat.position.set(cx+sx,.86,.38); trainGrp.add(seat); }
    const strip=box(6.6,.035,.16,new THREE.MeshBasicMaterial({color:0xf0e8c0})); strip.position.set(cx,2.28,-.25); trainGrp.add(strip);
    const interiorLight=new THREE.PointLight(0xe8dcb0,.6,5,1.6); interiorLight.position.set(cx,1.85,-.15); trainGrp.add(interiorLight);
  }
  // Visible middle-car boarding bay aligned with the gameplay trigger.
  for(const xDoor of[-.58,.58]){ const jamb=box(.12,1.65,.1,M.metalDark); jamb.position.set(xDoor,1.35,-1.02); trainGrp.add(jamb); }
  for(const side of[-1,1]){
    const leaf=group(); leaf.position.set(side*.30,0,-1.10);
    put(leaf,box(.60,.69,.065,carMat),0,.94,0);
    for(const edge of[-.265,.265])put(leaf,box(.07,.65,.065,carMat),edge,1.61,0);
    put(leaf,box(.46,.65,.025,winGlass),0,1.61,0);
    put(leaf,box(.60,.16,.065,carMat),0,2.01,0);
    trainGrp.add(leaf); metroDoorLeaves.push(leaf);
  }
  put(trainGrp,box(1.08,.047,.078,new THREE.MeshBasicMaterial({color:0xffd69b})),0,2.156,-1.167);
  put(trainGrp,new THREE.PointLight(0xffdcb0,.86,3.55,1.6),0,2.02,-.72);
  const doorHeader=box(1.3,.14,.1,M.metalDark); doorHeader.position.set(0,2.2,-1.02); trainGrp.add(doorHeader);
  for(let c=0;c<3;c++){ trainSide(trainGrp,c*9-13.3,c*9-4.7,[0],.18,.06,1.08,-1.1,lam(0x2a4a7a));              // the blue waistband of the line he came in on
    put(trainGrp,box(8.6,.5,.06,lam(0x343c42)),c*9-9,.35,-1.1); }                                     // dark skirt over the underframe
  dressTrain(trainGrp,{cars:[-9,0,9],carLen:8.6,hz:1.1,roofY:2.44,doors:[0],seats:[-11.7,-9,-6.3,-2.7,0,2.7,6.3,9,11.7],seatY:.86,seatZ:.38,blind:"HER TOWN"});
  trainGrp.position.set(ox+42,0,8); fitTrain(trainGrp); trainGrp.userData.arriving=false;
  // The interaction plane covers the opening without obscuring the carriage interior.
  boardDoor=new THREE.Mesh(new THREE.PlaneGeometry(1.14,1.96),new THREE.MeshBasicMaterial({visible:false}));
  put(boardDoor,box(1.04,.028,.13,new THREE.MeshBasicMaterial({color:0xc7a46a})),0,-.86,0);
  boardDoor.position.set(ox+14,1.42,6.8); boardDoor.rotation.y=Math.PI; boardDoor.visible=false; scene.add(boardDoor);
  const ixB=interact(boardDoor,"Board the train",()=>endingB()); ixB.enabled=false; boardDoor.userData.ix=ixB;
});
function metroLogic(dt){
  if(curZone!=="metro")return;
  if(figureBoarded){
    if(!figure.visible)return;
    boardingTime+=dt;
    setMetroDoors(easeBeat(boardingTime,0,1.15));
    const step=easeBeat(boardingTime,1.23,4.15);
    figure.position.set(814,TRAIN_FLOOR*step,5.22+step*2.26);
    figure.rotation.set(0,0,0);
    if(boardingTime>=4.65)endBoardingShot();
    return;
  }
  if(!figure.visible){
    figure.visible=true; figure.position.set(822,0,5.2); figureT=-999;
    platformTime=0;
  }
  if(!trainGrp.userData.arriving){
    if(Math.hypot(player.x-822,player.z-5.2)>=8)return;
    trainGrp.userData.arriving=true; AU.trainArrive();
    say(null,"Wind first — the tunnel exhales. Then light on the rails. The train she has been waiting for, all year.",5200);
  }
  // The middle door comes to rest at 814. She follows the slowing carriage
  // there, facing away from Thomas, before crossing the threshold.
  platformTime+=dt;
  const approach=Math.min(1,platformTime/9.1),walk=easeBeat(platformTime,.6,8.85);
  trainGrp.position.x=814+28*(1-approach)**2;
  figure.position.set(822-8*walk,.027*Math.sin(walk*Math.PI*8)**2,5.2+.02*walk);
  figure.rotation.set(0,-Math.PI/2*(1-easeBeat(platformTime,7.77,9.07)),0);
  if(approach===1&&Math.hypot(player.x-818,player.z-5.22)<8){
    figureBoarded=true; boardingTime=0; boardingShot=true;
    root.classList?.add("cine");
    touchReset();
    AU.doorChime(); AU.doorHiss(); AU.drone();
    say(null,"The doors open. She does not look back — she has never once looked back — she steps aboard, and the long hair settles, like water going still.",6400);
    afterSpeech(()=>{
      endBoardingShot(); figure.visible=false; setMetroDoors(1); setObjective("<b>Board the train.</b>");
      boardDoor.visible=true; boardDoor.userData.ix.enabled=true;
    },4800);
  }
}
/* Thomas, seated and slumped, hands clasped between his knees. Built facing local +z, then turned to face
   the empty seat across the aisle. (x,seatY,z) is the top of the cushion under him. */
function mkThomasSeated(x,seatY,z){ const g=group();
  const coat=new THREE.MeshLambertMaterial({color:0x2b2e33}), coatDk=new THREE.MeshLambertMaterial({color:0x1c1e22}),
    trouser=new THREE.MeshLambertMaterial({color:0x1a1b1e}), skin=new THREE.MeshLambertMaterial({color:0x9a8672}),
    hairM=new THREE.MeshLambertMaterial({color:0x3a3632}), shirt=new THREE.MeshLambertMaterial({color:0x8a8a84});
  oval(g,coat,0,.145,-.015,.228,.154,.163);
  const chest=put(g,cylinder(.238,.185,.486,12,coat),0,.396,.022,.14);
  chest.scale.z=.647;
  oval(g,coat,0,.625,.053,.281,.109,.151);
  put(g,profile([[-.108,.68],[.108,.68],[0,.39]],.018,shirt),0,0,.125,.125);
  put(g,profile([[-.025,.65],[.025,.65],[.012,.605],[.024,.46],[0,.41],[-.024,.46],[-.012,.605]],.012,coatDk),0,0,.144,.125);
  put(g,cylinder(.065,.079,.145,10,skin),0,.742,.088,.22);
  put(g,cylinder(.079,.097,.06,10,shirt),0,.709,.093,.16);
  const head=put(g,group(),.007,.883,.127,.31,-.12,-.07);
  g.userData.head=head;
  oval(head,skin,0,.005,0,.101,.131,.112);
  oval(head,skin,0,-.056,.026,.084,.084,.086);
  const hair=new THREE.SphereGeometry(1,14,8,0,Math.PI*2,0,1.69);
  const cap=put(head,new THREE.Mesh(hair,hairM),0,.014,-.01,-.47,0,.12);
  cap.scale.set(.112,.14,.119);
  oval(head,hairM,-.032,.088,.069,.088,.039,.046).rotation.z=.28;
  oval(head,skin,0,-.024,.108,.016,.033,.022).rotation.x=-.32;
  oval(head,lam(0x563f36),0,-.076,.106,.031,.004,.005);
  for(const side of [-1,1]){
    oval(head,skin,side*.098,-.015,0,.017,.032,.019);
    oval(head,hairM,side*.094,.036,-.011,.014,.061,.046);
    oval(head,hairM,side*.041,.017,.102,.032,.007,.007).rotation.z=-side*.13;
    oval(head,coatDk,side*.041,-.006,.104,.022,.004,.005);
    const lapel=profile([[0,.33],[.12,.53],[.097,.55],[.143,.61],[.096,.694]],.024,coatDk);
    lapel.scale.x=side; put(g,lapel,0,0,.134,.125);
    const collar=profile([[.007,.676],[.079,.713],[.057,.616]],.012,shirt);
    collar.scale.x=side;put(g,collar,0,0,.229);
    const k=side*.128;
    rod(g,[side*.1,.094,.015],[k,.08,.408],.092,trouser,10);
    oval(g,trouser,k,.075,.408,.092,.094,.091);
    rod(g,[k,.084,.41],[k,-.456,.367],.076,trouser,10);
    oval(g,coatDk,k,-.489,.43,.081,.068,.149);
    const shoulder=[side*.218,.614,.053],elbow=[side*.24,.338,.168],wrist=[side*.074,.201,.372];
    oval(g,coat,...shoulder,.091,.099,.103);
    rod(g,shoulder,elbow,.08,coat,10);
    oval(g,coat,...elbow,.079,.081,.079);
    rod(g,elbow,wrist,.066,coat,10);
    rod(g,wrist,[side*.056,.192,.387],.052,shirt);
    oval(g,skin,side*.037,.184+side*.014,.409,.063,.04,.052).rotation.y=side*.3;
    oval(g,skin,side*.024,.213+side*.014,.433,.039,.016,.018);
  }
  g.position.set(x,seatY,z); g.rotation.y=-Math.PI/2; return g; }
let endingCar=null, endingWindows=[], endingFilm=false, endingFilmStart=0, emptySeatAt=null;
function endingShot(film){
  const still=reducedMotion();
  if(emptySeatAt!==null){
    // Match Thomas's eyeline. Keep the empty cushion clear of the subtitle area.
    const hold=still?0:easeBeat(film-emptySeatAt,0,4.5);
    camera.position.set(860.41-.21*hold,1.22,.29-.07*hold);
    camera.lookAt(858.68,.87,.23);
  } else if(film<2.62){
    const close=still?0:easeBeat(film,0,2.62);
    camera.position.set(859.62+.19*close,1.313,.397-.082*close);
    camera.lookAt(861.09,1.195,.2);
  } else {
    const aisle=still?0:easeBeat(film,2.62,6.5);
    camera.position.set(859.91,1.38,3.69-.44*aisle);
    camera.lookAt(860.31,1.083,0);
  }
}
function buildEndingCar(){
  if(endingCar)return;
  inZone("metro",()=>{
    endingCar=new THREE.Group(); scene.add(endingCar);
    const add=(w,h,d,x,y,z,mat)=>{const m=box(w,h,d,mat);m.position.set(x,y,z);endingCar.add(m);return m;};
    const enamel=new THREE.MeshLambertMaterial({color:0x75786f});
    const fabric=new THREE.MeshLambertMaterial({color:0x334e4b});
    const tunnel=tex((g,size)=>{
      g.fillStyle="#495661"; g.fillRect(0,0,size,size);
      for(let x=0;x<size;x+=32){g.fillStyle="#263238";g.fillRect(x,0,4,size);}
      g.fillStyle="#d8bc87"; g.fillRect(38,size*.38,32,5);
      g.fillStyle="#82969c"; g.fillRect(0,size*.7,size,2);
    },128);
    add(3.4,.12,12,860,-.06,0,M.metalDark);
    add(3.4,.12,12,860,2.5,0,enamel);
    for(const side of [-1,1]){
      add(.12,.95,12,860+side*1.7,.47,0,enamel);
      add(.12,.45,12,860+side*1.7,2.27,0,enamel);
      for(let z=-4;z<=4;z+=2){
        add(.53,.38,1.66,860+side*1.3,.2,z,M.metalDark);
        for(const offset of [-.425,.425]){
          put(endingCar,pad(.65,.16,.843,fabric),860+side*1.2,.48,z+offset);
          put(endingCar,pad(.14,.65,.843,fabric),860+side*1.5,.85,z+offset,0,0,-side*.1);
        }
        rod(endingCar,[860+side*.93,.43,z-.92],[860+side*.93,2.44,z-.92],.023,M.metal);
        add(.07,.055,1.74,860+side*1.53,1.184,z,M.metal);
        add(.12,1.2,.13,860+side*1.7,1.5,z-1,enamel);
        const window=add(.08,1.0,1.65,860+side*1.72,1.5,z,new THREE.MeshBasicMaterial({map:tunnel,color:0x8599a4})); endingWindows.push(window);
      }
    }
    for(const side of [-1,1]){
      const x=860+side*.83;
      rod(endingCar,[x,2.313,-5.91],[x,2.313,5.91],.023,M.metal);
      for(let z=-4.5;z<=4.5;z+=1)grabHandle(endingCar,x,2.313,z,Math.PI/2);
      for(const z of [-4,-2,0,2,4]){
        const rim=860+side*1.638;
        add(.055,.054,1.84,rim,2.01,z,M.metalDark);
        add(.055,.031,1.84,rim,1.819,z,M.metal);
        for(const edge of [-.855,.855])add(.052,.858,.055,rim,1.583,z+edge,M.metalDark);
      }
    }
    for(const z of[-5.94,5.94]){
      add(3.4,2.48,.12,860,1.24,z,enamel);
      add(.94,2.14,.15,860,1.07,z,M.metalDark);
      add(.68,.67,.17,860,1.53,z,M.black);
    }
    for(const z of[-3.1,0,3.1]){
      add(.22,.045,2.25,860,2.41,z,new THREE.MeshBasicMaterial({color:0xe6dcb9}));
      for(const side of[-1,1])put(endingCar,cylinder(.025,.025,2.43,8,M.metal),860+side*.83,1.23,z-1);
    }
    const light=new THREE.PointLight(0xe2d5ae,1.3,15,1.2); light.position.set(860,2.2,0);endingCar.add(light);
    const thomas=mkThomasSeated(861.22,.56,.2);
    endingCar.add(thomas);
    endingCar.userData.head=thomas.userData.head;
  });
}
function endingB(){
  root.classList?.remove("playing");
  root.classList?.add("finale"); torchOn=false; emptySeatAt=null;
  running=false; uiOpen=null; GS.ending="B"; document.exitPointerLock?.(); $("menuToggle").style.display="none";
  const f=$("fader"); f.style.transition="opacity 700ms"; f.style.opacity=1;
  AU.trainDepart(); dread=1;
  later(()=>{
    buildEndingCar(); endingCar.visible=true; endingFilm=true; setZone("metro"); endingFilmStart=performance.now();
    endingShot(0);
    f.style.opacity=0; say(null,"Thomas. A seat across from an empty one. The train to her hometown.",4800);
    afterSpeech(secondLine,4400);
  },800);
  function secondLine(){
    emptySeatAt=(performance.now()-endingFilmStart)/1000;
    dread=.12;
    say("THOMAS","If there is time left. Just to sit beside her.",4000);
    afterSpeech(()=>{
      f.style.transition="opacity 1400ms"; f.style.opacity=1;
      later(endRide,1600);
    },3000);
  }
  function endRide(){
    endingFilm=false; endingCar.visible=false; dread=0;
    finishGame("TRANSIT",'<span style="color:#a89a7c">ENDING B of 2</span>');
  }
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
        if(zn==="floor21"){ if(!GS.heardEntrances.floor21)say(null,"The 21st floor is loud with other people's lives: a couple mid-argument, a baby refusing the whole idea of night.",5600);
          GS.heardEntrances.floor21=true;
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
function fullGameTick(dt,t,shotDelta=dt){
  nightlifeTick(dt,t);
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
  if(curZone==="restock"&&GS.boxPhase){
    for(const d of wallIcons){
      const lit=clueBeam(d)>.15;
      if(lit&&!d.userData.revealed){ d.userData.revealed=true; AU.blip(520,.6,"sine",.05,-180); }
      d.material.opacity+=((lit?.95:.06)-d.material.opacity)*Math.min(1,dt*6); }
  }
  if(GS.tankFilled&&tankWater&&tankWater.position.y<2.75){ tankWater.position.y+=dt*.25;
    { const fl3=nodes.find(m=>m.userData.float); if(fl3){ fl3.position.y=tankWater.position.y+.12;
      if(fl3.userData.ix)fl3.userData.ix.prompt="A chime, riding the water"; } }
    const n3=nodes.find(n=>n.userData.float); if(n3)n3.position.y=Math.min(2.9,tankWater.position.y+.12); }
  metroLogic(shotDelta);
  if(tvSlit&&curZone==="floor8")tvSlit.material.opacity=.22+.3*Math.abs(Math.sin(t*7.3)*Math.sin(t*2.1)); // television light under 8002
  if(curZone==="dream1")for(let i=0;i<gleams.length;i++)gleams[i].material.opacity=tarTunnel.visible?.09:reducedMotion()?.42:.32+.23*Math.abs(Math.sin(t*1.4+i));
}
const clueForward=new THREE.Vector3(), clueOffset=new THREE.Vector3();
function clueBeam(mesh){
  if(!torchOn)return 0;
  const offset=mesh.getWorldPosition(clueOffset).sub(camera.position);
  const distance=offset.length();
  const alignment=offset.normalize().dot(clueForward);
  return THREE.MathUtils.smoothstep(alignment,Math.cos(CFG.torch.angle),.987)
    *(1-THREE.MathUtils.smoothstep(distance,4.5,8));
}
function updateClueLighting(dt){
  camera.getWorldDirection(clueForward);
  for(const {mesh,zone} of torchClues){
    if(zone!==curZone)continue;
    const target=isWorldVisible(mesh)?clueBeam(mesh)*.68:0;
    mesh.material.emissiveIntensity+= (target-mesh.material.emissiveIntensity)*Math.min(1,dt*12);
  }
}
/* ════════ credits ════════ */
function finishGame(title,body){
  root.classList?.remove("playing","finale");
  AU.cityStop();
  for(const name of loops.keys())if(name!=="rain")setLoop(name,false);
  $("endTitle").textContent=title;
  $("endBody").innerHTML=body+'<br><br><span style="color:#54606c;font-size:11px">Voices and sound effects synthesised with ElevenLabs (AI-generated).</span>';
  $("endStats").textContent=`JOURNAL ${STORY_PAGES.filter(id=>collected.has(id)).length}/8 · TIME ${Math.round((performance.now()-startTime)/1000)}s`;
  $("menuToggle").style.display="none";
  const e=$("endScreen"), art=title==="THE DROP"?"ending-a.jpg":title==="TRANSIT"?"ending-b.jpg":null;
  if(art)e.style.background=`linear-gradient(rgba(2,3,4,.6),rgba(2,3,4,.86)),url(${BASE}/art/${art}) center/cover #000`;
  e.style.display="flex"; requestAnimationFrame(()=>e.style.opacity=1); running=false;
}
/* Story objects remain in their own zone and are revisitable. */
function placeJournal(zone,x,y,z,id,ry=0){ inZone(zone,()=>{
  const page=torchClue(new THREE.Mesh(new THREE.PlaneGeometry(.27,.34),M.paper));
  page.material.color.setHex(0x8f8874); page.material.side=THREE.DoubleSide;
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

const skyDomes=[], fxPlanes=[], fxCars=[], fxWalkers=[], fxTraffic=[];
const stormLight=new THREE.DirectionalLight(0xc4d2ff,0); stormLight.position.set(.4,1,.2); _sceneAdd(stormLight);
const storm={t:14,flash:0};
let cityHeadlights;
function mkSky(cx,cz,o={}){
  const c=document.createElement("canvas"); c.width=1024; c.height=512; const g=c.getContext("2d");
  const gr=g.createLinearGradient(0,0,0,512); gr.addColorStop(0,"#04050a"); gr.addColorStop(.3,"#0a0c18"); gr.addColorStop(.43,"#1e1a24");
  gr.addColorStop(.47,"#3a2a2a"); gr.addColorStop(.498,"#6a4428"); gr.addColorStop(.52,"#241812"); gr.addColorStop(1,"#040405"); g.fillStyle=gr; g.fillRect(0,0,1024,512);
  // Cloud deck: layered, wide, flat-bottomed billows. Each puff is an ellipse with a dark underside and a lit top
  // (cold from the moon high up, warm from the city near the horizon), in bands that thicken toward the horizon.
  const puff=(x,y,w,h,lit,warm)=>{ for(const dx of[0,-1024,1024]){ g.save(); g.translate(x+dx,y); g.scale(w,h);
      let rg=g.createRadialGradient(0,.25,0,0,0,1); rg.addColorStop(0,"rgba(8,9,16,.55)"); rg.addColorStop(.7,"rgba(10,11,20,.3)"); rg.addColorStop(1,"rgba(10,11,20,0)"); g.fillStyle=rg; g.beginPath(); g.arc(0,0,1,0,7); g.fill();   // shadowed body
      rg=g.createRadialGradient(0,-.45,0,0,-.35,.9); rg.addColorStop(0,warm?`rgba(150,98,66,${lit})`:`rgba(104,112,140,${lit})`); rg.addColorStop(1,"rgba(60,60,80,0)"); g.fillStyle=rg; g.beginPath(); g.arc(0,-.2,.85,0,7); g.fill();   // lit crown
      g.restore(); } };
  for(let band=0;band<7;band++){ const by=40+band*34, n=16+band*5, warm=band>=4;
    for(let k=0;k<n;k++){ const x=Math.random()*1024, w=46+Math.random()*120+band*8, h=11+Math.random()*16+band*2.5;
      puff(x,by+Math.random()*26,w,h,.12+band*.05,warm); if(Math.random()<.6)puff(x+(Math.random()-.5)*70,by+8+Math.random()*18,w*.6,h*.7,.16+band*.04,warm); } }
  for(let i=0;i<26;i++){ const x=Math.random()*1024, y=22+Math.random()*190, w=60+Math.random()*110, h=9+Math.random()*13;                  // breaks in the deck
    for(const dx of[0,-1024,1024]){ g.save(); g.translate(x+dx,y); g.scale(w,h); const rg=g.createRadialGradient(0,0,0,0,0,1); rg.addColorStop(0,"rgba(3,4,9,.7)"); rg.addColorStop(1,"rgba(3,4,9,0)"); g.fillStyle=rg; g.beginPath(); g.arc(0,0,1,0,7); g.fill(); g.restore(); } }
  { const mx=o.moonX??640, my=o.moonY??118;                                                                                      // a thin crescent behind a veil of cloud
    let rg=g.createRadialGradient(mx,my,0,mx,my,120); rg.addColorStop(0,"rgba(196,208,232,.40)"); rg.addColorStop(.35,"rgba(150,164,196,.14)"); rg.addColorStop(1,"rgba(150,164,196,0)");
    g.fillStyle=rg; g.fillRect(mx-120,my-120,240,240);
    const mc=document.createElement("canvas"); mc.width=mc.height=128; const m2=mc.getContext("2d");
    m2.fillStyle="#f0ecd8"; m2.beginPath(); m2.arc(64,64,30,0,7); m2.fill(); m2.globalCompositeOperation="destination-out"; m2.beginPath(); m2.arc(64+17,64-7,27,0,7); m2.fill();
    g.save(); g.translate(mx,my); g.rotate(-.5); g.drawImage(mc,-64,-64); g.restore();
    for(let k=0;k<5;k++)puff(mx-70+Math.random()*140,my-12+Math.random()*34,40+Math.random()*60,7+Math.random()*7,.22,false); }                       // wisps drawn over the moon
  const dome=new THREE.Mesh(new THREE.SphereGeometry(280,32,16),new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(c),side:THREE.BackSide,fog:false,depthWrite:false,color:0xcfcfcf}));
  dome.position.set(cx,0,cz); dome.renderOrder=-10; scene.add(dome); skyDomes.push(dome);
  // far towers, as a ring
  const sc=document.createElement("canvas"); sc.width=1024; sc.height=256; const s=sc.getContext("2d"); let x=0; const tops=[];
  while(x<1024){ const w=12+Math.random()*30, h=256*(.2+Math.random()*Math.random()*.75); s.fillStyle=Math.random()<.5?"#07080d":"#0a0c12"; s.fillRect(x,256-h,w-1,h);
    for(let wy=256-h+5;wy<250;wy+=7)for(let wx=x+2;wx<x+w-4;wx+=5)if(Math.random()<.17){ s.fillStyle=Math.random()<.72?"#e6bc6a":"#9ec6dc"; s.globalAlpha=.5+Math.random()*.5; s.fillRect(wx,wy,2,3); }
    s.globalAlpha=1; if(h>150)tops.push([x+w/2,256-h]); x+=w; }
  const st=new THREE.CanvasTexture(sc); st.magFilter=THREE.NearestFilter; st.wrapS=THREE.RepeatWrapping; st.repeat.set(3,1);
  const R=o.ringR??190, H=o.ringH??90, ring=new THREE.Mesh(new THREE.CylinderGeometry(R,R,H,48,1,true),new THREE.MeshBasicMaterial({map:st,side:THREE.BackSide,transparent:true,alphaTest:.5,fog:false,depthWrite:false}));
  ring.position.set(cx,(o.ringY??0)+H/2,cz); ring.renderOrder=-9; scene.add(ring);
  for(let k=0;k<Math.min(9,tops.length*3);k++){ const [tx,ty]=tops[k%tops.length], u=(tx/1024+(k/tops.length|0))/3, a=u*Math.PI*2;   // aviation beacons on the tallest
    const b=new THREE.Mesh(new THREE.SphereGeometry(1.5,6,5),new THREE.MeshBasicMaterial({color:0xe03028,fog:false}));
    b.position.set(cx+Math.sin(a)*(R-2),(o.ringY??0)+H*(1-ty/256)+1.5,cz+Math.cos(a)*(R-2)); fxBeacons.push(b); scene.add(b); }
  const pl2=new THREE.Mesh(new THREE.SphereGeometry(.9,5,4),new THREE.MeshBasicMaterial({color:0xffffff,fog:false})); scene.add(pl2);     // an aircraft, going somewhere else
  fxPlanes.push({m:pl2,cx,cz,a:Math.random()*6,y:(o.ringY??0)+H+40});
  return dome; }
AU.cityStart=function(){ if(!this.ctx||this._city)return;
  const s=this.ctx.createBufferSource(); s.buffer=this.noiseBuf(4); s.loop=true;
  const lp=this.ctx.createBiquadFilter(); lp.type="lowpass"; lp.frequency.value=170;
  const g=this.ctx.createGain(); g.gain.value=.0001; g.gain.setTargetAtTime(.075,this.ctx.currentTime,2.5); s.connect(lp); lp.connect(g); g.connect(this.amb); s.start();
  const horn=()=>{ if(!this._city||!this.ctx)return; const t=this.ctx.currentTime, f=[392,349,415][(Math.random()*3)|0], hg=this.ctx.createGain(), hf=this.ctx.createBiquadFilter();
    hf.type="lowpass"; hf.frequency.value=700; hg.gain.setValueAtTime(.0001,t); hg.gain.linearRampToValueAtTime(.011,t+.05); hg.gain.setTargetAtTime(.0001,t+.35+Math.random()*.5,.12);
    for(const m of[1,1.26]){ const o=this.ctx.createOscillator(); o.type="square"; o.frequency.value=f*m; o.connect(hf); o.start(t); o.stop(t+1.6); } hf.connect(hg); hg.connect(this.amb); };
  const pass=()=>{ if(!this._city||!this.ctx)return; const t=this.ctx.currentTime, n=this.ctx.createBufferSource(), bp=this.ctx.createBiquadFilter(), pg=this.ctx.createGain();   // a car on wet road, somewhere near
    n.buffer=this.noiseBuf(3); bp.type="bandpass"; bp.frequency.setValueAtTime(500,t); bp.frequency.linearRampToValueAtTime(1500,t+1.2); bp.frequency.linearRampToValueAtTime(420,t+2.6);
    pg.gain.setValueAtTime(.0001,t); pg.gain.linearRampToValueAtTime(.03,t+1.2); pg.gain.linearRampToValueAtTime(.0001,t+2.7); n.connect(bp); bp.connect(pg); pg.connect(this.amb); n.start(t); n.stop(t+2.9); };
  this._cityT=setInterval(()=>{ const r=Math.random(); if(r<.22)horn(); else if(r<.62)pass(); },3600); this._city={s,g}; };
AU.cityStop=function(){ if(this._city){ const T=this._city; T.g.gain.setTargetAtTime(.0001,this.ctx.currentTime,1); clearInterval(this._cityT); T.s.stop(this.ctx.currentTime+2.5); this._city=null; } };
function nightlifeTick(dt,t){
  const out=!!ZONES[curZone].rain&&running;
  try{ if(out&&!AU._city)AU.cityStart(); else if(!out&&AU._city)AU.cityStop(); }catch(e){}
  if(out){ storm.t-=dt; if(storm.t<=0){ storm.t=16+Math.random()*38; storm.flash=1; later(()=>{ if(ZONES[curZone].rain&&running)AU.thunder(); },500+Math.random()*1900); } }
  storm.flash=Math.max(0,storm.flash-dt*2.6); const f=out&&storm.flash>0?storm.flash*(.55+.45*Math.sin(t*70)):0;
  if(cityHeadlights)cityHeadlights.intensity=.5+.5*Math.sin(t*.9);
  stormLight.intensity=f*1.5; for(const d of skyDomes)d.material.color.setScalar(.81+f*1.6);
  for(const d of skyDomes)d.rotation.y+=dt*.006;   // the cloud deck (and the moon in it) drifts
  for(const p of fxPlanes){ p.a+=dt*.018; p.m.position.set(p.cx+Math.sin(p.a)*210,p.y,p.cz+Math.cos(p.a)*210); p.m.visible=Math.sin(t*5.2)>-.3; }
  for(const c of fxCars){ c.m.position.x+=c.v*dt; if(c.v>0&&c.m.position.x>c.x1)c.m.position.x=c.x0-Math.random()*30; if(c.v<0&&c.m.position.x<c.x0)c.m.position.x=c.x1+Math.random()*30; }
  for(const w of fxWalkers){ w.m.position.x+=w.v*dt; if(w.v>0&&w.m.position.x>w.x1)w.m.position.x=w.x0; if(w.v<0&&w.m.position.x<w.x0)w.m.position.x=w.x1; const stride=Math.sin(t*5.4+w.ph);
    w.m.position.y=.14+.028*stride*stride;
    w.m.userData.legs.forEach((leg,i)=>leg.rotation.z=(i?1:-1)*stride*.42); }
  for(const s of fxTraffic){ const ph=((t+s.off)%14); const k=ph<6?0:ph<7.5?1:2; s.lamps.forEach((l,i)=>l.material.color.setHex(i===k?s.on[i]:0x141414)); }
}
/* a car that drives: a sedan with lamps that are actually on */
function mkTrafficCar(col){ const g=mkSedan(col,true);
  if(col===0xc8b040)put(g,box(.55,.14,.26,new THREE.MeshBasicMaterial({color:0xe8c476})),0,1.4,0);
  const beam=new THREE.Mesh(new THREE.PlaneGeometry(7,2.2),new THREE.MeshBasicMaterial({map:headlightTex,color:0xfff0c8,transparent:true,opacity:.21,blending:THREE.AdditiveBlending,depthWrite:false}));
  beam.rotation.x=-Math.PI/2; beam.position.set(5.6,.03,0); g.add(beam); return g; }
/* someone under an umbrella, with somewhere to be */
function mkWalker(){
  const g=group(),dark=lam(0x16171b),coat=lam([0x514338,0x323a44,0x37433c][Math.floor(Math.random()*3)]);
  g.userData.legs=[];
  for(const z of [-.082,.082]){
    const leg=put(g,group(),0,.76,z);
    put(leg,cylinder(.084,.053,.68,7,dark),0,-.34,0);
    oval(leg,M.black,.045,-.697,0,.14,.063,.072);
    g.userData.legs.push(leg);
  }
  put(g,cylinder(.16,.226,.73,9,coat),0,1.025,0);
  oval(g,coat,0,1.34,0,.163,.129,.24);
  oval(g,dark,.026,1.56,0,.118,.164,.115);
  put(g,cylinder(.142,.15,.085,8,dark),0,1.431,0);
  rod(g,[0,1.34,-.19],[.04,.85,-.226],.058,coat);
  rod(g,[0,1.34,.19],[.06,1.08,.216],.064,coat);
  rod(g,[.06,1.08,.216],[.22,1.29,.13],.055,coat);
  rod(g,[.22,1.19,.13],[.22,2.135,.13],.012,M.metal);
  const canopy=new THREE.SphereGeometry(.58,10,4,0,Math.PI*2,0,1.34).toNonIndexed();
  canopy.scale(1,.52,1); canopy.computeVertexNormals();
  const fabric=lam([0x28303d,0x692d32,0x234239][Math.floor(Math.random()*3)],{side:THREE.DoubleSide});
  put(g,new THREE.Mesh(canopy,fabric),.22,1.79,.13,0,0,-.083);
  return g;
}
/* a ground-floor shopfront, built facing +z */
function shopfront(x,z,ry,w,name,col,lit,o={}){ const g=group(); g.position.set(x,0,z); g.rotation.y=ry;
  put(g,box(w,.45,.14,lam(0x1c1e22)),0,.225,.07); put(g,box(w+.2,.6,.26,lam(o.fascia??0x16181c)),0,2.9,.13);
  const wt=tex((c,s)=>{ c.fillStyle=lit?"#"+new THREE.Color(col).multiplyScalar(.55).getHexString():"#06080a"; c.fillRect(0,0,s,s);
    if(lit){ c.fillStyle="rgba(0,0,0,.45)"; for(let i=0;i<7;i++)c.fillRect(8+i*18+Math.random()*6,s*(.35+Math.random()*.25),10+Math.random()*8,s);       // stock, stools, people
      c.fillStyle="rgba(255,240,210,.25)"; c.fillRect(0,0,s,s*.18); } else { c.fillStyle="rgba(60,70,80,.25)"; c.fillRect(s*.1,s*.1,s*.3,s*.6); } grime(c,s,6,.25); },128);
  const dw=.95, gw=w-dw-.5; put(g,new THREE.Mesh(new THREE.PlaneGeometry(gw,2.0),new THREE.MeshBasicMaterial({map:wt})),-(dw+.1)/2,1.5,.075);
  for(const mx of[-(w/2-.1),(w/2-.1),w/2-dw-.3])put(g,box(.1,2.2,.16,lam(0x101214)),mx,1.5,.08);
  put(g,box(dw-.1,2.05,.06,lam(0x16181c)),w/2-dw/2-.15,1.03,.06); put(g,new THREE.Mesh(new THREE.PlaneGeometry(dw-.3,1.2),new THREE.MeshBasicMaterial({color:lit?new THREE.Color(col).multiplyScalar(.4):0x06080a})),w/2-dw/2-.15,1.3,.095);
  const sg=new THREE.Mesh(new THREE.PlaneGeometry(Math.min(w-.4,name.length*.34),.42),new THREE.MeshBasicMaterial({transparent:true,map:tex((c,s)=>{ c.clearRect(0,0,s,s); c.font="bold "+Math.min(54,Math.floor(s*1.5/name.length))+"px Courier New"; c.textAlign="center"; c.textBaseline="middle";
    const cs="#"+new THREE.Color(o.sign??col).getHexString(); if(lit||o.neon){ c.shadowColor=cs; c.shadowBlur=14; } c.fillStyle=lit||o.neon?cs:"rgba(120,126,130,.6)"; c.fillText(name,s/2,s/2); },256)}));
  sg.material.map.repeat.set(1,.3); sg.material.map.offset.set(0,.35); put(g,sg,0,2.9,.27);
  if(o.awning){ put(g,box(w,.05,1.1,lam(o.awning)),0,2.45,.6,.32); }
  if(lit&&(o.power??.95)>0){ const L=new THREE.PointLight(col,o.power??.95,8,1.5); L.position.set(0,1.7,1.6); g.add(L); }
  scene.add(g); return g; }


/* Per-level art pass. All additions keep established travel and puzzle lanes clear. */
const rainRipples=[];
const headlightTex=tex((g,s)=>{
  const light=g.createRadialGradient(s*.12,s/2,0,s*.12,s/2,s*.75);
  light.addColorStop(0,"#fff"); light.addColorStop(1,"#fff0");
  g.fillStyle=light; g.fillRect(0,0,s,s);
},64);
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
  focal(6.6,2.0,11.1,0x9ab0c0,.5,4.2);focal(2.3,2.0,11.1,0xb89a78,.42,4.2);focal(12.6,2.1,5.4,0x8a98a0,.5,5.5);focal(15.9,2.0,8.1,0x8a98a0,.4,4.2);
  // 8001's empty east side: the flyers he printed, stacked and pinned
  { const ft=mkTable(.5,.9,.62); at(ft,8.62,0,5.3,0); addCollider(8.62,5.3,.5,.9); contact(8.62,5.3,.9,1.2);
    const stack=box(.3,.12,.22,M.paper); stack.position.set(8.62,.71,5.15); stack.rotation.y=.2; scene.add(stack);
    const stack2=box(.3,.05,.22,M.paper); stack2.position.set(8.6,.67,5.55); stack2.rotation.y=-.3; scene.add(stack2);
    paperCluster(8.915,1.5,5.3,-Math.PI/2); focal(7.7,2.0,5.3,0x8a9aa8,.5,4.5);
    interact(stack,"A stack of flyers",()=>say("THOMAS","Four hundred of them. Her face looks wrong on every one. Photocopies eat the eyes first.")); }
  for(const x of[2.1,6.5]){
    at(mkFlatWindow(1.5,1.15),x,1.7,THOMAS_REAR-.095,Math.PI);
    focal(x,2,THOMAS_REAR-.65,0x94aec0,.55,5);
  }
  // Thomas's search wall: a year of police visits and handwritten leads.
  const board=box(.83,.64,.025,new THREE.MeshLambertMaterial({color:0x554535}));board.position.set(3.45,1.55,8.415);board.rotation.y=Math.PI;scene.add(board);
  paperCluster(3.45,1.55,8.4,Math.PI);wallSign('MISSING / EILEEN',3.45,1.98,8.42,Math.PI,.76,.11);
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
  contact(tankWater.position.x,tankWater.position.z,3.5,3.2);contact(710,7,1.25,1.2);contact(705,11.2,3,2);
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
/* ── 2 · STREET: a real city street at 11:40 on a wet night — shops, traffic, and nobody he knows ── */
inZone("street",()=>{ const ox=-100, W0=ox-1.49, W1=ox+17.49;
  mkSky(ox+8,14,{ringY:6,ringH:110,moonX:760});
  // upper storeys: nine floors of other people's windows, either side
  const dark=new THREE.MeshBasicMaterial({color:0x0b0d12}), warm=new THREE.MeshBasicMaterial({color:0x9a7a40}), tv=new THREE.MeshBasicMaterial({color:0x44607c}), sillM=lam(0x4a4a46);
  let k=0;
  for(const [wx,ry,nx] of[[W0,Math.PI/2,1],[W1,-Math.PI/2,-1]])for(let r=0;r<8;r++)for(let z=2.2;z<28.5;z+=2.9){ k++;
    const lit=k%7===4?warm:k%11===6?tv:dark;
    const w=new THREE.Mesh(new THREE.PlaneGeometry(1.1,1.35),lit); w.position.set(wx,4.6+r*1.85,z); w.rotation.y=ry; scene.add(w);
    if(r<4){ const sill=box(.12,.07,1.25,sillM); sill.position.set(wx+nx*.03,3.9+r*1.85,z); scene.add(sill);
      const mull=box(.03,1.35,.05,sillM); mull.position.set(wx+nx*.01,4.6+r*1.85,z); scene.add(mull); } }
  for(const [wx,nx] of[[W0,1],[W1,-1]]){ const band=box(.14,.3,31,lam(0x3a3632)); band.position.set(wx+nx*.02,3.55,14); scene.add(band); }   // string course over the shops
  // ground floor: the street's businesses, most of them shut, three of them not
  shopfront(W0, 6.0, Math.PI/2,4.6,"PHARMACY",0x58c890,false,{neon:true,sign:0x58c890});
  shopfront(W0,12.6, Math.PI/2,5.2,"THE ANCHOR",0xd89040,true,{awning:0x3a1c1c,power:1.1});
  shopfront(W0,19.4, Math.PI/2,4.4,"TAILOR",0xb0a080,false);
  shopfront(W0,25.0, Math.PI/2,4.2,"NEWS · TOBACCO",0xb0c0d0,true,{power:.8});
  shopfront(W1, 4.6,-Math.PI/2,4.4,"PAWN",0xc8b050,false,{neon:true,sign:0xc85040});
  shopfront(W1,10.6,-Math.PI/2,5.6,"ALL NIGHT DINER",0xe0b070,true,{awning:0x1c2c3a,power:1.2});
  shopfront(W1,17.2,-Math.PI/2,4.2,"LAUNDRETTE",0x7896a0,false);
  shopfront(W1,23.4,-Math.PI/2,5.0,"HOTEL MERIDIAN",0xd05868,false,{neon:true,sign:0xd05868});
  pl(0xd05868,.7,7,W1-1.2,3.2,23.4); pl(0x58c890,.55,6,W0+1.2,3.2,6.0);                       // the two neons that still work
  { const sg=new THREE.Mesh(new THREE.PlaneGeometry(.7,4.2),new THREE.MeshBasicMaterial({transparent:true,map:tex((c,s)=>{ c.clearRect(0,0,s,s); c.font="bold 40px Courier New"; c.textAlign="center";
      c.shadowColor="#d05868"; c.shadowBlur=12; "HOTEL".split("").forEach((ch,i)=>{ c.fillStyle=i===3?"rgba(90,40,48,.7)":"#f08090"; c.fillText(ch,s/2,38+i*44); }); },256)}));
    sg.position.set(W1-.5,7.4,23.4); scene.add(sg); const sg2=sg.clone(); sg2.rotation.y=Math.PI; scene.add(sg2);
    const arm=box(.5,.06,.06,M.metalDark); arm.position.set(W1-.25,9.4,23.4); scene.add(arm); }
  // the road itself: centre line, a crossing, parked cars, a van, bins, a hydrant's worth of clutter
  for(let z=1;z<26;z+=3){ const d=box(.14,.012,1.5,lam(0x8a8468)); d.position.set(ox+8,.012,z); scene.add(d); }
  for(let i=0;i<7;i++){ const zb=box(1.5,.012,.5,lam(0x9a968a)); zb.position.set(ox+3.2+i*1.75,.012,23.2); scene.add(zb); }
  for(const [x,z,ry,col] of[[ox+13.0,6.2,-Math.PI/2+.02,0x3a2c2a],[ox+13.0,13.4,-Math.PI/2-.03,0x26303a],[ox+3.0,19.0,Math.PI/2,0x303a30]]){
    const car=mkSedan(col);
    at(car,x,0,z,ry); addCollider(x,z,2.0,4.4); }
  { const van=mkVan(); at(van,ox+13.1,0,20.2,-Math.PI/2); addCollider(ox+13.1,20.2,2.1,5.2); }
  for(const [x,z] of[[ox+1.0,8.6],[ox+15.2,14.6],[ox+1.0,22.2]]){ const bin=cylinder(.26,.22,.85,10,lam(0x2a3430)); bin.position.set(x,.43,z); scene.add(bin); addCollider(x,z,.55,.55); }
  for(const z of[7.5,15.5,23]){ for(let i=0;i<6;i++){ const t=i/5; const c=box(3.6,.025,.025,M.black); c.position.set(ox-.2+t*16.4,12.5-Math.sin(t*Math.PI)*1.1,z); c.rotation.z=-Math.cos(t*Math.PI)*.2; scene.add(c); } }
  for(const [dx,dz] of[[W0+.09,9.6],[W1-.09,2.4],[W1-.09,20.2],[W0+.09,22.6]]){ const d=cylinder(.07,.07,19,7,M.metalDark); d.position.set(dx,9.5,dz); scene.add(d); }
  for(const [wx,nx,z] of[[W0,1,15.8],[W1,-1,8.0]]){ for(let lv=0;lv<4;lv++){ const y=5.6+lv*3.7;                                      // fire escapes
      const plat=box(.95,.06,2.6,M.metalDark); plat.position.set(wx+nx*.5,y,z); scene.add(plat);
      const rail=box(.04,.9,2.6,M.metalDark); rail.position.set(wx+nx*.96,y+.45,z); rail.material=M.metalDark; scene.add(rail);
      if(lv<3){ const st=box(.5,.05,3.9,M.metalDark); st.position.set(wx+nx*.5,y+1.85,z); st.rotation.x=(lv%2?1:-1)*1.22; scene.add(st); } } }
  // the island the subway comes up on, and a traffic signal for a street nobody is crossing
  const signal=(x,z,ry,off)=>{ const g=group(); put(g,cylinder(.07,.09,4.2,6,M.metalDark),0,2.1,0); put(g,box(.34,.95,.3,lam(0x101214)),0,3.7,.2);
    const lamps=[0xe03020,0xe0a020,0x30c060].map((c,i)=>put(g,cylinder(.1,.1,.04,10,new THREE.MeshBasicMaterial({color:0x141414})),0,4.0-i*.3,.36,Math.PI/2));
    g.position.set(x,0,z); g.rotation.y=ry; scene.add(g); addCollider(x,z,.3,.3); fxTraffic.push({lamps,on:[0xff4030,0xffb030,0x40e080],off}); };
  signal(ox+.6,28.9,Math.PI,0); signal(ox+15.4,28.9,Math.PI,7);
  // ── THE AVENUE: what the end of the street opens onto ──
  { const road=new THREE.Mesh(new THREE.PlaneGeometry(150,10.4),wetMat(surf(TEX.asphalt,150,10.4,1.6),.45,26)); road.rotation.x=-Math.PI/2; road.position.set(ox+8,.0,34.9); scene.add(road);
    for(let x=ox-60;x<ox+78;x+=4){ const d=box(1.8,.012,.14,lam(0x8a8468)); d.position.set(x,.012,34.9); scene.add(d); }
    const farWalk=box(150,.14,3.2,surf(TEX.concrete,150,3.2,1.2)); farWalk.position.set(ox+8,.07,41.7); scene.add(farWalk);
    for(const [x0,x1] of[[ox-70,ox-1.6],[ox+17.6,ox+86]]){ const nb=box(x1-x0,19,.4,surf(TEX.brickExt,x1-x0,19,.5)); nb.position.set((x0+x1)/2,9.5,29.4); scene.add(nb);      // the corner blocks, seen from behind
      const nw=box(x1-x0,.14,.9,surf(TEX.concrete,x1-x0,.9,1.2)); nw.position.set((x0+x1)/2,.07,29.95); scene.add(nw); }
    // far side: a row of buildings with lit ground floors
    const fac=(seed)=>tex((c,sz)=>{ c.fillStyle="#12100e"; c.fillRect(0,0,sz,sz); let q=seed; const R=()=>{ q=(q*16807)%2147483647; return q/2147483647; };
      for(let rr=0;rr<8;rr++)for(let cc=0;cc<6;cc++){ const v=R(); c.fillStyle=v<.2?(v<.06?"#7a9ab4":"#c89a52"):"#07080b"; c.fillRect(6+cc*21,5+rr*15.5,13,10); } },128);
    const names=[["BAR",0xd06050],["CINEMA",0xe0c060],["NOODLES",0xe08040],["LIQUOR",0x60c0d0],["24H",0x70d090],["ARCADE",0xc060c0],["CAFE",0xe0b070],["TAXI",0xe0d050],["BOOKS",0x90a0b0]];
    let x=ox-52, n=0; while(x<ox+70){ const w=8+((n*37)%7), h=13+((n*53)%11); const t=fac(1000+n*77); t.repeat.set(Math.max(1,w/7),Math.max(1,(h-3.4)/7));
      const up=new THREE.Mesh(new THREE.BoxGeometry(w-.3,h-3.4,6),[lam(0x16130f),lam(0x16130f),lam(0x0a0a0a),lam(0x0a0a0a),lam(0x16130f),new THREE.MeshBasicMaterial({map:t})]);
      up.position.set(x+w/2,3.4+(h-3.4)/2,46.4); scene.add(up);
      const [nm,col]=names[n%names.length]; shopfront(x+w/2,43.4,Math.PI,w-.6,nm,col,n%4!==3,{neon:true,power:0});
      const glow=glowPlane(w-.6,.5,col,x+w/2,.02,42.4,0); glow.rotation.x=-Math.PI/2; glow.material.transparent=true; glow.material.opacity=.1; glow.material.blending=THREE.AdditiveBlending; glow.material.depthWrite=false;
      x+=w; n++; }
    for(const [lx,col] of[[ox-14,0xd06050],[ox+4,0xe0c060],[ox+22,0x70d090],[ox+38,0xc060c0]])pl(col,1.0,16,lx,2.4,40.6);                     // the whole row, as four washes of colour
    for(let x2=ox-44;x2<ox+64;x2+=13){ const L=mkStreetLamp(); L.traverse(o=>{ if(o.isPointLight){ o.intensity=0; o.visible=false; } }); at(L,x2,0,40.4,-Math.PI/2); }
    // traffic, both ways, and a few people who are not him
    for(const [z,v,col,x0] of[[32.4,9.5,0x2a2e36,ox-40],[32.4,8.2,0x3a2622,ox+12],[37.2,-10.5,0x2c342c,ox+30],[37.2,-8.8,0x40403a,ox-20],[32.6,11,0xc8b040,ox+50]]){
      const car=mkTrafficCar(col); car.position.set(x0,0,z); car.rotation.y=v>0?0:Math.PI; scene.add(car); fxCars.push({m:car,v,x0:ox-70,x1:ox+86}); }
    for(const [x0,v,ph] of[[ox-20,1.1,0],[ox+10,-.9,2],[ox+34,1.25,4],[ox-4,-1.05,1]]){ const w=mkWalker(); w.rotation.y=v<0?Math.PI:0; w.position.set(x0,.14,41.2+ph*.25); scene.add(w); fxWalkers.push({m:w,v,x0:ox-50,x1:ox+68,ph}); }
    const hl=pl(0xfff0d0,0,14,ox+8,1.2,33); cityHeadlights=hl;                                           // headlights sweeping the mouth of the street
  }
  pl(0x48c070,.4,7,ox+8,1.6,26.6);                                      // SUBWAY sign washes its own steps
  pl(0xe0b070,.73,6,ox+4,2.4,.9);                                       // the stoop: home, the warmest thing on the street
  for(const x of[ox+6.4,ox+10.4,ox+14.4]){ const wl=glowPlane(.9,1.2,0x8a6c38,x,6.2+((x*3)%3)*1.9,-1.47); }
});

inZone("alley",()=>{ const ox=300, S=-3.9, N=5.9;
  mkSky(ox+11,1,{ringY:8,ringH:110,moonX:300});
  const moon=new THREE.DirectionalLight(0x6a7a98,.34); moon.position.set(ox+8,14,-6); moon.target.position.set(ox+11,0,1); scene.add(moon); scene.add(moon.target);
  // the backs of two buildings: seven storeys of kitchen and bathroom windows, a few of them awake
  const dark=new THREE.MeshBasicMaterial({color:0x0a0c10}), warm=new THREE.MeshBasicMaterial({color:0x94743c}), cold=new THREE.MeshBasicMaterial({color:0x4a6680}), sillM=lam(0x44423e);
  let k=0; for(const [z,ry,nz] of[[S,0,1],[N,Math.PI,-1]])for(let r=0;r<7;r++)for(let x=ox+1.6;x<ox+21;x+=2.45){ k++; if(nz<0&&r===0&&x>ox+16&&x<ox+19.5)continue;
    const m=k%6===2?warm:k%10===7?cold:dark, small=k%3===0;
    const w=new THREE.Mesh(new THREE.PlaneGeometry(small?.6:.95,small?.7:1.2),m); w.position.set(x,4.4+r*1.8,z+nz*.12); w.rotation.y=ry; scene.add(w);
    if(r<3){ const sill=box(small?.7:1.05,.06,.12,sillM); sill.position.set(x,3.75+r*1.8+(small?.25:0),z+nz*.15); scene.add(sill); } }
  pl(0xb08848,.55,7,ox+6.5,4.6,S+1); pl(0x6088a8,.5,7,ox+15.5,6.2,N-1);                      // two of those windows reach the ground
  // south side: the back door of a kitchen that is still working, its extractor, its bins
  { const d=mkDoor(null); d.children[0].material=lam(0x38403c); d.position.set(ox+13.2,0,S+.02); scene.add(d); doorTrim(ox+13.65,0,S,0,M.metalDark);
    interact(d,"A kitchen door, propped shut",()=>say(null,"Heat through the steel. Somebody is frying onions for people who are not him. The door has no handle on this side."));
    const lampB=box(.3,.16,.14,M.metalDark); lampB.position.set(ox+13.65,2.55,S+.1); scene.add(lampB); glowPlane(.22,.1,0xf0c070,ox+13.65,2.5,S+.18); pl(0xe0a050,1.15,8,ox+13.65,2.3,S+.9);
    const fan=box(1.1,.9,.5,M.metal); fan.position.set(ox+15.4,2.7,S+.26); scene.add(fan); const gr=box(.9,.7,.04,M.black); gr.position.set(ox+15.4,2.7,S+.53); scene.add(gr);
    const duct=box(.5,9,.5,M.metal); duct.position.set(ox+15.4,7.6,S+.26); scene.add(duct);
    const stT=tex((g,s)=>{ g.clearRect(0,0,s,s); const rr=g.createRadialGradient(s/2,s*.7,6,s/2,s*.45,s*.55); rr.addColorStop(0,"rgba(190,190,180,.5)"); rr.addColorStop(1,"rgba(190,190,180,0)"); g.fillStyle=rr; g.fillRect(0,0,s,s); },128);
    for(let q=0;q<3;q++){ const st=new THREE.Mesh(new THREE.PlaneGeometry(1.1,1.6),new THREE.MeshBasicMaterial({map:stT,transparent:true,depthWrite:false,opacity:.3})); st.position.set(ox+15.4,3.4+q*.6,S+.9); st.rotation.y=q; fxSteams.push({mesh:st,zone:ZONE,base:st.position.y}); scene.add(st); }
    for(let i=0;i<3;i++){ const bin=mkDumpster(); bin.scale.set(.55,.9,.7); at(bin,ox+9.6+i*1.05,0,S+.5,0); } addCollider(ox+10.65,S+.5,3.3,.8);
    for(let i=0;i<5;i++){ const cr=box(.6,.3,.42,lam(i%2?0x3a5a44:0x6a3a2a)); cr.position.set(ox+16.9+(i%2)*.1,.15+((i/2)|0)*.3,S+.5+(i%2)*.44); scene.add(cr); } addCollider(ox+17,S+.7,.8,1.1);
    { const cage=box(.3,.16,.14,M.metalDark); cage.position.set(ox+5,3.1,S+.1); scene.add(cage); glowPlane(.22,.1,0xe0b060,ox+5,3.06,S+.18); pl(0xd09848,.9,7.5,ox+5,2.8,S+.9); } }
  // a second fire escape, a delivery bike, pallets, a skip of builder's rubble
  for(let lv=0;lv<4;lv++){ const y=3.2+lv*3.3; const plat=box(3.2,.07,1.0,M.metalDark); plat.position.set(ox+3.2,y,S+.55); scene.add(plat);
    const rail=box(3.2,.06,.04,M.metalDark); rail.position.set(ox+3.2,y+.95,S+1.03); scene.add(rail);
    for(const rx of[-1.5,-.5,.5,1.5]){ const p2=box(.04,.95,.04,M.metalDark); p2.position.set(ox+3.2+rx,y+.48,S+1.03); scene.add(p2); }
    if(lv<3){ const st=box(2.9,.06,.6,M.metal); st.position.set(ox+3.2,y+1.65,S+.55); st.rotation.z=(lv%2?-1:1)*.86; scene.add(st); } }
  { const bike=mkBicycle(); at(bike,ox+7.2,0,S+.45,.1); const boxB=box(.5,.4,.4,lam(0x7a2a22)); boxB.position.set(ox+6.75,.95,S+.45); scene.add(boxB); addCollider(ox+7.2,S+.45,1.7,.5); }
  { const skip=group(); const sk=lam(0x3a3c34); put(skip,box(3.0,.9,1.6,sk),0,.6,0); put(skip,box(3.4,.1,1.7,lam(0x2c2e28)),0,1.08,0); put(skip,box(2.8,.3,1.4,lam(0x4a4640)),0,1.05,0,0,0,.05);
    for(let i=0;i<5;i++)put(skip,box(.5+Math.random()*.6,.12,.12,M.woodDark),-.9+i*.45,1.3,(Math.random()-.5)*.8,0,Math.random()*3,.3); at(skip,ox+12.4,0,4.9,0); addCollider(ox+12.4,4.9,3.5,1.8); }
  for(const [x,z,rr] of[[ox+2.4,-2.6,.3],[ox+18.6,2.2,1.2]]){ const pal=box(1.2,.14,1.0,M.woodDark); pal.position.set(x,.07,z); pal.rotation.y=rr; scene.add(pal);
    const pal2=box(1.2,.14,1.0,M.woodDark); pal2.position.set(x+.05,.21,z+.04); pal2.rotation.y=rr+.2; scene.add(pal2); }
  // the lane itself: a centre drain, cobble setts either side of it, standing water that shows the neon
  { const ch=box(21,.012,.4,lam(0x14161a)); ch.position.set(ox+11,.012,1); scene.add(ch);
    for(let x=ox+1;x<ox+21;x+=2.6){ const gt=box(.5,.014,.4,M.black); gt.position.set(x,.016,1); scene.add(gt); }
    for(const [x,z,w,d] of[[ox+8,0,3.4,1.6],[ox+16,2.4,2.8,1.2],[ox+4.6,2.2,2.2,1.0]]){ const pd=new THREE.Mesh(new THREE.PlaneGeometry(w,d),wetMat(lam(0x10141a,{transparent:true,opacity:.75}),1,90)); pd.rotation.x=-Math.PI/2; pd.position.set(x,.014,z); scene.add(pd); } }
  for(let i=0;i<4;i++){ const y=6+i*2.6, x=ox+6+i*3.6; const line=box(.02,.02,9.8,M.black); line.position.set(x,y,1); scene.add(line);                // washing left out in the rain
    for(let j=0;j<4;j++){ const cl=box(.5,.6+((i+j)%3)*.2,.02,lam([0x5a5a54,0x4a3a3a,0x3a444a][(i+j)%3])); cl.position.set(x,y-.35,-2.2+j*1.9); cl.rotation.y=Math.PI/2; scene.add(cl); } }
  pl(0xd85a70,.75,8,ox+19.5,2.2,1.5);                                   // the neon reaches the wet ground
});

inZone('terrace',()=>mkSky(712,9,{ringY:-65,ringH:140,moonX:690}));
for(const zone of ['street','alley','terrace'])inZone(zone,()=>{
  const B=ZONES[zone].bounds,cx=(B[0]+B[1])/2,cz=(B[2]+B[3])/2;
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
/* after all builds: runtime scene.add goes to scene root */
ZONE=null;

paintArt(TEX.wallpaper,"tex-wallpaper.jpg");
paintArt(TEX.wallpaperOld,"tex-wallpaper-old.jpg",true);
paintArt(TEX.woodFloor,"tex-wood-floor.jpg");
paintArt(TEX.planksOld,"tex-planks-old.jpg");
paintArt(TEX.noteSmall,"paper.jpg");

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
function dbgEnsureRunning(){ if(!running&&$("title").style.display!=="none"){ beginGame(); } if(ride.active)finishRide(); }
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
  const elapsed=clock.getDelta(), dt=Math.min(.05,elapsed), t=clock.elapsedTime;
  // Cap physics separately. A slow renderer must not stretch the ride past its voice cues.
  const shotDelta=Math.min(.5,elapsed);
  if(!uiOpen&&ride.active)rideTick(shotDelta);

  if(uiOpen||travelLock||boardingShot||!running)touchReset();
  pollPad(dt);
  /* door open animation */
  if(door8001Open&&d8001.rotation.y> -1.9)d8001.rotation.y-=dt*2.2;
  if(door8007Open&&d8007.rotation.y> -1.9)d8007.rotation.y-=dt*2.2;

  /* wake sequence: seated */
  if(player.seated){
    player.x=seatPos.x; player.z=seatPos.z;
    camera.position.set(seatPos.x,seatPos.y+(reducedMotion()?0:Math.sin(t*1.4)*.008),seatPos.z);
    if(keys.KeyE&&running&&canStand){ keys.KeyE=false; standUp(); }
    else if(keys.KeyE&&running&&dreamCanSkip()){ keys.KeyE=false; dreamNext(); }
  } else if(running&&!boardingShot&&!travelLock&&(!uiOpen||uiOpen==="debug")){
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
    if(len>0){ if(len>1){ mx/=len; mz/=len; }
      let nx=player.x+mx*sp, nz=player.z+mz*sp;
      const doorway=curZone==="arrival"?[911,6,7.5]:curZone==="metro"&&figureBoarded?[814,6.8,7.95]:null;
      if(doorway&&nz>doorway[1]&&nz<doorway[2]&&Math.abs(nx-doorway[0])<.85)
        nx+=(doorway[0]-nx)*Math.min(1,dt*7);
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
  tickLedgeCamera(shotDelta);
  if(ledgeView.pose){
    const [x,y,z,yaw,pitch]=ledgeView.pose;
    camera.position.set(x,y,z); camera.rotation.y=yaw; camera.rotation.x=pitch;
  }

  if(boardingShot)frameBoarding();
  /* torch follows camera */
  torch.position.copy(camera.position);
  const dir=new THREE.Vector3(0,0,-1).applyEuler(camera.rotation);
  torchTarget.position.copy(camera.position).add(dir.multiplyScalar(6));
  if(boardingShot)torch.intensity=0;
  else if(torchOn){ if(DBG.infBatt)battery=100; battery=Math.max(0,battery-CFG.torch.drain*(running&&!uiOpen?dt:0));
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

  if(curZone==="dream1"&&player.seated&&!canStand)dreamShot(uiOpen?0:shotDelta);
  /* dread decay & tie into post + fog */
  if(!DBG.freezeDread)dread=Math.max(0,dread-dt*.05);
  if(DBG.open){ $("dbDread").value=dread; $("dbDreadV").textContent=dread.toFixed(2); }
  dbgHudTick(dt);
  updateClueLighting(dt);
  if(running&&(!uiOpen||uiOpen==="street-look")&&!travelLock)fullGameTick(dt,t,shotDelta);
  if(running&&(!uiOpen||uiOpen==="street-look"))rainRipples.forEach(r=>{const phase=(t*.65+r.userData.phase)%1;r.scale.setScalar(.3+phase*2.5);r.material.opacity=(1-phase)*.16;});
  if(musicBox?.userData.drum&&GS.musicSolved&&!GS.piece3)musicBox.userData.drum.rotation.x+=dt*.8;
  postMat.uniforms.dread.value=dread;
  postMat.uniforms.time.value=t;
  scene.fog.far=baseFogFar-dread*4; // tighten fog as dread rises (per lighting revision)

  /* interaction raycast */
  let hit=null;
  if(running&&!boardingShot&&!uiOpen&&!player.seated&&!travelLock&&!phoneTalking)hit=pickInteract();
  if(hit&&!player.seated){ $("prompt").style.opacity=1; $("promptText").textContent=hit.prompt;
    if(keys.KeyE){ keys.KeyE=false; hit.fn(); } }
  else $("prompt").style.opacity= player.seated&&running&&(canStand||dreamCanSkip())?1:0;
  if(player.seated&&running&&(canStand||dreamCanSkip()))$("promptText").textContent=canStand?"Stand":"Go on";

  if(endingFilm){
    const film=(performance.now()-endingFilmStart)/1000;
    endingShot(film);
    // Thomas lowers his gaze towards his hands before the cut to the aisle.
    const gaze=Math.min(1,Math.max(0,(film-.3)/1.3));
    endingCar.userData.head.rotation.x=.25+.21*gaze*gaze*(3-2*gaze);
    endingWindows[0].material.map.offset.x=reducedMotion()?0:film*.46;
    endingWindows.forEach((w,i)=>{const light=reducedMotion()?.25:Math.pow(Math.max(0,Math.cos(film*2.5-i*.8)),8);w.material.color.setRGB(.035+.22*light,.055+.17*light,.07+.10*light);});
    postMat.uniforms.dread.value=reducedMotion()?0:.22*(1-easeBeat(film,0,2.62));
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
  return { apartmentLayout:2, t:Date.now(), elapsed:performance.now()-startTime,
    zoneLabel:ZONE_LABEL[curZone]||curZone, objective:$("objText")?$("objText").innerHTML:"",
    thumb:thumbnail(),
    GS:JSON.parse(JSON.stringify(GS)), inv:[...inv], invMeta:JSON.parse(JSON.stringify(invMeta)), collected:[...collected],
    player:{x:player.x,z:player.z,yaw:player.yaw,floorY:player.floorY,seated:player.seated}, canStand,
    crateOpened:crates.map(c=>!!c.userData.opened),
    curZone, torchOn, battery, dread,
    doorKnocks:{...doorKnocks}, door8001Open, door8007Open, phoneAnswered, puzzleSolved, figureShown,
    dialed, locked:!!locked, note8004Given:!!note8004Given, figureBoarded:!!figureBoarded };
}

/* rebuild the running-game variables from a saved record, then re-derive every visual */
function applyState(s){
  root.classList?.remove("finale","dream-film","cine");
  platformTime=boardingTime=0; boardingShot=false;
  ledgeView.motion=ledgeView.pose=null;
  if(ride.active){
    ride.active=false; ride.done=true; ride.fx.visible=false; ride.lap.visible=false;
    arrTrain.position.x=911; setArrDoor(1);
    root.classList.remove("cine"); $("cineSkip").classList.remove("on");
  }
  clearTimeline(); travelLock=false; uiOpen=null; endingFilm=false; if(endingCar)endingCar.visible=false;
  arrivalExit.enabled=true;
  recordings.stopAll(); loops.clear(); speech=null; lastLine=""; clearCaption(); hintTimer=null;
  phoneTalking=false; dreamSteps=null; dreamTimer=null;
  $("hintText").textContent="";
  for(const id of ["noteOverlay","dialOverlay","journalOverlay","elevOverlay","choiceOverlay","pauseOverlay"])$(id).classList.remove("show");
  $("title").style.display="none"; $("fader").style.opacity=0; $("endScreen").style.display="none"; $("endScreen").style.background="";
  for(const k in keys)keys[k]=false;
  setZone(s.curZone);
  player.x=s.player.x; player.z=s.player.z; player.yaw=s.player.yaw; player.pitch=0;
  if(!s.apartmentLayout&&!s.player.seated&&curZone==="floor8"&&player.x<9&&player.z>6.6){
    // Carry the saved position along with its room when opening an older slot.
    player.z=player.z<7?6.6+(player.z-6.6)*(THOMAS_DIVIDER-6.6)/.4:
      THOMAS_DIVIDER+(player.z-7)*(THOMAS_REAR-THOMAS_DIVIDER)/2.2;
    [player.x,player.z]=collide(player.x,player.z);
  }
  if(curZone==="street"&&Math.abs(player.x+92)<1.2&&player.z>26.5)player.z=26.1;
  player.floorY=s.player.floorY||0; player.seated=!!s.player.seated; if(player.seated)seatPos={x:s.player.x,y:1.05,z:s.player.z}; canStand=(s.canStand!==false);
  Object.assign(GS,JSON.parse(JSON.stringify(INITIAL_GS)),s.GS);
  crates.forEach((cr,i)=>cr.userData.opened=!!s.crateOpened?.[i]);
  inv.clear(); (s.inv||[]).forEach(id=>inv.add(id)); Object.assign(invMeta,s.invMeta||{}); renderInv();
  collected.clear(); (s.collected||[]).forEach(id=>collected.add(id)); renderJournal();
  torchOn=!!s.torchOn; battery=(s.battery??100); dread=s.dread||0;
  doorKnocks={...s.doorKnocks};
  door8001Open=!!s.door8001Open; door8007Open=!!s.door8007Open; phoneAnswered=!!s.phoneAnswered;
  ringing=false; try{AU.ringStop();}catch(e){}
  puzzleSolved=!!s.puzzleSolved; figureShown=!!s.figureShown; dialed=s.dialed||""; locked=document.pointerLockElement===$("c"); lookReadyAt=performance.now()+180;
  note8004Given=!!s.note8004Given; figureBoarded=!!s.figureBoarded;
  startTime=performance.now()-(s.elapsed||0);
  setObjective(s.objective||"");
  syncPropsToState();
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
  fl.userData.ix.prompt=GS.tankFilled?"A chime, riding the water":"A chime, deep in the tank";
  nodes.forEach(n=>n.children[0].material.emissive.setHex(NODE_ORDER.slice(0,GS.nodeStep).includes(n.userData.idx)?0x6a5a20:0x2a2210));
  GS.piece3=!!(GS.piece3||inv.has("piece3")||GS.safeKey);
  const musicDone=GS.musicSolved||GS.nodeStep>=4||GS.piece3;
  piece3Mesh.visible=!!musicDone&&!GS.piece3; piece3Mesh.userData.ix3.enabled=piece3Mesh.visible;
  note3Mesh.visible=!!musicDone; note3Mesh.userData.ixn3.enabled=!!musicDone;
  ledgeSpot.visible=!!GS.ledgeOn; ledgeSpot.userData.ix.enabled=!!GS.ledgeOn;
  terrPhotoMesh.visible=!GS.photoTaken; terrPhotoMesh.userData.ix.enabled=!GS.photoTaken;
  moonSpr.visible=!!GS.alley2;
  setSafeOpen(GS.safeOpen);
  hangFrame(!!GS.piece4);
  frameDown.children[1].material.map=GS.piece4?TEX.photo:TEX.noteSmall; frameDown.children[1].material.needsUpdate=true;
  figure.visible=false; trainGrp.position.x=figureBoarded?814:842; trainGrp.userData.arriving=figureBoarded;
  setMetroDoors(figureBoarded?1:0); boardDoor.visible=figureBoarded; boardDoor.userData.ix.enabled=figureBoarded;
  if(!phoneAnswered&&curZone==="floor8"){ringing=true; AU.ringStart();}
  // Recover old saves made between a flag change and its delayed reward.
  if(GS.piece4&&!GS.safeKey&&[1,2,3,4].every(n=>inv.has("piece"+n)))assembleKey();
  if(GS.safeOpen){
    if(!GS.metroOpen)setObjective(metroObjective);
    GS.metroOpen=true; collectNote("n_letter");
  }
  if(curZone==="metro"&&figureBoarded)setObjective("<b>Board the train.</b>");
  if(GS.generatorOn&&!GS.boxPhase){GS.generatorOn=false; genProp.userData.lever.rotation.z=0;}
  syncAmbience();
}

/* shared bring-up: fade the title out, unlock the fader, start the clock, lock the pointer */
function enterPlayMode(){
  syncControlLabels();
  root.classList?.add("playing");
  AU.init(); if(AU.ctx&&AU.ctx.resume)AU.ctx.resume(); $("title").style.opacity=0; later(()=>$("title").style.display="none",1400);
  running=true; startTime=performance.now();
  later(()=>{ $("fader").style.opacity=0; },300);
  requestLock();
}

async function doSave(slot){
  if(ride.active||travelLock||GS.chase||curZone==="dream1"||curZone==="dream2"){toast("No saving inside a dream. The autosave from just before it is kept.");return;}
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
  renderCaption();
  postMat.uniforms.brightness.value=SET.brightness; postMat.uniforms.grain.value=SET.grain?1:0;
  if(CFG.RH!==SET.detail){ CFG.RH=SET.detail; onResize(); }
  if(AU.out){ AU.out.gain.value=SET.vol; AU.master.gain.value=SET.volSfx; AU.amb.gain.value=SET.volAmb; AU.voice.gain.value=SET.volVoice; AU.music.gain.value=SET.volMusic; }
  if(AU.dialogue)AU.dialogue.gain.value=Number(SET.dialogue);
  if(AU.narration)AU.narration.gain.value=Number(SET.narration);
  for(const [id,key] of SETTING_INPUTS){ const el=$(id); if(!el)continue; if(typeof SET[key]==="boolean")el.checked=SET[key]; else el.value=SET[key]; }
}
const SETTING_INPUTS=[["brightnessSetting","brightness"],["grainSetting","grain"],["detailSetting","detail"],["volumeSetting","vol"],["voiceVolSetting","volVoice"],["sfxVolSetting","volSfx"],["ambVolSetting","volAmb"],["musicVolSetting","volMusic"],["dialogueSetting","dialogue"],["narrationSetting","narration"]];
for(const [id,key] of SETTING_INPUTS){ const el=$(id); if(!el)continue;
  const read=e=>{ const t=e.target; SET[key]=typeof SET[key]==="boolean"?!!t.checked:typeof SET[key]==="number"?Number(t.value):t.value; applySettings(); saveSettings(); };
  el.oninput=read; el.onchange=read; }
const BIND_LABEL={fwd:"Forward",back:"Back",left:"Left",right:"Right",run:"Run",use:"Interact",torch:"Torch",journal:"Journal",hint:"Hint"};
function renderBinds(){ syncControlLabels(); const L=$("bindList"); if(!L)return;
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
