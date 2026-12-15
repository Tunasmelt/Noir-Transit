/* Headless simulation of the real engine. WebGL/audio/DOM are adapters, NOT visual QA.
   Requires @napi-rs/canvas (npm install --no-save @napi-rs/canvas). */
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const {createCanvas}=require('@napi-rs/canvas');
const THREE=require('three');
const recordedAudio=require('../src/game/recordedAudio.cjs');
const elements=new Map();
function element(){return {style:{},dataset:{},children:[],classList:{add(){},remove(){},toggle(){}},appendChild(c){this.children.push(c);},addEventListener(){},removeEventListener(){},remove(){},requestPointerLock(){},getContext(){return createCanvas(640,480).getContext('2d');},toDataURL(){return ''}};}
const document={createElement(t){return t==='canvas'?createCanvas(256,256):element();},getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},addEventListener(){},removeEventListener(){},querySelectorAll(){return [];},exitPointerLock(){}};
THREE.WebGLRenderer=class{constructor(){}setPixelRatio(){}setSize(){}setRenderTarget(){}render(){}dispose(){}forceContextLoss(){}};
THREE.TextureLoader=class{load(){return new THREE.Texture();}};
const timers=new Map();let timer=0;
const context={THREE,document,console,innerWidth:1280,innerHeight:720,performance:{now:()=>1000},location:{search:'',reload(){}},URLSearchParams,
 ...recordedAudio,
 setTimeout(fn){timers.set(++timer,fn);return timer;},clearTimeout(id){timers.delete(id);},setInterval(){},clearInterval(){},requestAnimationFrame(){},addEventListener(){},indexedDB:{open(){throw Error('mock unavailable');}}};
context.window=context;context.removeEventListener=()=>{};context.cancelAnimationFrame=()=>{};
document.defaultView=context;
const root={ownerDocument:document,querySelector:s=>document.getElementById(s.slice(1)),querySelectorAll:()=>[]};
context.root=root;vm.createContext(context);
let source=fs.readFileSync(require('path').join(__dirname,'../src/game/createGame.js'),'utf8');
source=source.replace(/^import .*recordedAudio\.cjs";\r?\n/m,'').replace('export function createGame','function createGame').replace('return dispose;','return {dispose,run:code=>eval(code)};');
vm.runInContext(source+';globalThis.game=createGame(root,THREE);',context);
function run(code){return context.game.run(code);}
function flush(){for(const [id,fn] of [...timers]){timers.delete(id);fn();}}
run(`Object.keys(AU).forEach(k=>{if(typeof AU[k]==='function')AU[k]=()=>{};}); running=true; player.seated=false;`);
let count=0;
function test(name,fn){fn();console.log('PASS '+name);count++;}
test('runtime audio cues match the recorded asset lists',()=>{
 const {lines}=require('../public/audio/voice/lines.json');
 const {extract}=require('../scripts/extract-dialogue.cjs');
 const {found,warnings}=extract(source);
 assert.deepEqual(warnings,[]);
 const ids=new Set(found.map(({who,text})=>recordedAudio.lineId(who,text)));
 assert.deepEqual([...ids].sort(),Object.keys(lines).sort());
 for(const id of ids)assert.ok(fs.existsSync(require('path').join(__dirname,'../public/audio/voice',id+'.mp3')));
 const {oneShots,loops}=require('../scripts/sfx-prompts.json');
 for(const [map,clips] of [['effectVolumes',oneShots],['loopVolumes',loops]]){
   assert.deepEqual(Array.from(run(`Object.keys(${map}).sort()`)),clips.map(({name})=>name).sort());
   for(const {name} of clips)assert.ok(fs.existsSync(require('path').join(__dirname,'../public/audio/sfx',name+'.mp3')));
 }
});
test('engine builds all 11 zones and 24 crates',()=>assert.equal(run('Object.keys(zoneGroups).length===11&&crates.length===24'),true));
test('widescreen projection retains aspect',()=>assert.equal(run('camera.aspect===1280/720&&CFG.RW===427'),true));
test('portrait keeps short-axis detail and restores landscape resolution on rotation',()=>{
 run('root.clientWidth=390; root.clientHeight=844; onResize()');
 assert.equal(run('rt.width===240&&rt.height===519&&postMat.uniforms.res.value.y===519'),true);
 run('delete root.clientWidth; delete root.clientHeight; onResize()');
 assert.equal(run('rt.width===427&&rt.height===240'),true);
});
test('arrival uses the flat November doorway and the street uses an open sunken shaft',()=>{
 const state=run('({ground:ZONES.arrival.ground?.(921,3.4)||0,exit:interactables.find(e=>e.zone==="arrival"&&e.prompt==="Up to the street").mesh.position.y,rail:colliders.find(c=>c.zone==="street"&&c.tag==="metroRail").minX,cars:fxCars.length,walkers:fxWalkers.length})');
 assert.equal(state.ground,0);
 assert.equal(state.exit,1.1);
 assert.ok(state.rail<-93&&state.rail>-95);
 assert.equal(state.cars,5);
 assert.equal(state.walkers,4);
});
test('roof steps and landing have matching heights',()=>{for(let i=0;i<4;i++)assert.ok(Math.abs(run(`ZONES.floor21.ground(616,${3.45+i*.3})`)-(i+1)*.15)<.001);assert.equal(run('ZONES.floor21.ground(616,5.4)'),.6);});
test('November stoop treads meet the .44m door threshold',()=>{
 for(const [z,height] of [[.2,.44],[.82,.28],[1.18,.14],[1.6,0]])
    assert.equal(run('ZONES.street.ground(-96,'+z+')'),height);
});
test('doors have a number plate on each face',()=>assert.equal(run('d8001.children.filter(c=>c.geometry?.type==="PlaneGeometry").length'),2));
test('no invisible crate blockers before transformation',()=>assert.equal(run('crates.every(c=>!c.userData.collider.on)&&!isWorldVisible(crates[0])'),true));
const initial=run('captureState()');
test('corridor saves resume each door at the correct knock, including older saves',()=>{
 run('knocked("8002"); knocked("8003"); knocked("8003"); globalThis.hallSave=captureState(); knocked("8002"); knocked("8005"); applyState(hallSave)');
 assert.equal(run('knocked("8002")'),2);
 assert.equal(run('knocked("8003")'),3);
 assert.equal(run('knocked("8005")'),1);
 run('delete hallSave.doorKnocks; applyState(hallSave)');
 assert.equal(run('knocked("8003")'),1);
});
test('reloading a station save restores an exit that was already triggered',()=>{
 run('setZone("arrival"); globalThis.stationSave=captureState(); arrivalExit.fn()');
 assert.equal(run('arrivalExit.enabled'),false);
 run('applyState(stationSave)');
 assert.equal(run('curZone==="arrival"&&arrivalExit.enabled&&!travelLock'),true);
 context.initialForExitTest=initial;
 run('applyState(initialForExitTest)');
});
test('8004 can be read and remains zone owned',()=>{
 run(`interactables.find(e=>e.prompt==='Knock on 8004').fn(); interactables.find(e=>e.prompt==='Read the page on 8004').fn();`);
 assert.equal(run('collected.has("n_8004")&&note8004Mesh.parent===zoneGroups.floor8'),true);
});
test('wrong number grants nothing, correct phone code drops both items',()=>{
 run(`dialed='123456789'; $('dialCall').onclick();`);assert.equal(run('puzzleSolved'),false);
 run(`dialed='976345615'; $('dialCall').onclick();`);flush();
 assert.equal(run('piece1.visible&&keyR.visible'),true);
 run('ixPiece.fn();ixKey.fn();');assert.equal(run('GS.elevG&&inv.has("piece1")&&inv.has("key_restock")'),true);
});
test('restock transformation swaps both collision sets',()=>{
 run('endChase()');flush();assert.equal(run('GS.boxPhase&&crates.every(c=>c.userData.collider.on)&&restockBeforeColliders.every(c=>!c.on)'),true);
});
test('all openings count, six-try reset preserves rewards',()=>{
 run(`openCrate(crates[3]); [0,1,2,4,5].forEach(i=>openCrate(crates[i]));`);
 assert.equal(run('GS.boxTries'),6);
 run('openCrate(crates[6]);');assert.equal(run('GS.boxTries===1&&GS.boxFound.key&&inv.has("key_terrace")'),true);
 run('openCrate(crates[10]);openCrate(crates[20]);');
 assert.equal(run('GS.elev21&&GS.boxFound.piece&&collected.has("n_boxes")'),true);
});
test('mid-search save restores exact opened boxes and attempt count',()=>{
 run('globalThis.mid=captureState(); resetBoxAttempt(); applyState(mid);');
 assert.equal(run('GS.boxTries===mid.GS.boxTries&&crates.every((c,i)=>c.userData.opened===mid.crateOpened[i])'),true);
});
test('dry tank cannot progress; wrong valve resets',()=>{
 run('strikeNode(nodes[2]);turnValve(valves[0]);'); assert.equal(run('GS.nodeStep===0&&GS.pipeStep===0&&!GS.tankFilled'),true);
 run('turnValve(valves[1]);turnValve(valves[0]);turnValve(valves[2]);');assert.equal(run('GS.tankFilled'),true);
});
test('music sequence rejects errors then yields one piece',()=>{
 run('strikeNode(nodes[0]);');assert.equal(run('GS.nodeStep'),0);
 run('[1,0,2,3].forEach(i=>strikeNode(nodes[i]));');flush();
 assert.equal(run('piece3Mesh.visible&&note3Mesh.userData.ixn3.enabled'),true);
 run('piece3Mesh.userData.ix3.fn();strikeNode(nodes[1]);');assert.equal(run('GS.piece3&&GS.nodeStep===4&&GS.ledgeOn'),true);
});
test('photo route works without ledge conversation; four pieces form key',()=>{
 run('terrPhotoMesh.userData.ix.fn(); frameDown.userData.ix.fn();');flush();
 assert.equal(run('GS.safeKey&&inv.has("key_safe")&&![1,2,3,4].some(n=>inv.has("piece"+n))'),true);
});
test('safe letter opens metro and ending B completes',()=>{
 run('safeProp.userData.ix.fn();');flush(); assert.equal(run('GS.metroOpen&&collected.has("n_letter")'),true);
 run('endingB()');flush();flush();flush();flush();assert.equal(elements.get('endTitle').textContent,'TRANSIT');
});
test('loading late save cannot resurrect consumed puzzle pieces',()=>{
 run('globalThis.late=captureState();applyState(late);');assert.equal(run('!piece1.visible&&!piece3Mesh.visible'),true);
});
test('loading during the safe narration points to the newly unlocked metro',()=>{
 run('const s=captureState(); s.GS.metroOpen=false; s.objective="Open the safe"; applyState(s)');
 assert.ok(run('GS.metroOpen && curObjective.includes("metro") && showHint().includes("Elevator")'));
});
test('loading early save reverses late-game props and cancels pending callbacks',()=>{
 context.early=initial;run('later(()=>{GS.metroOpen=true;},1000);applyState(early);');flush();
 assert.equal(run('!GS.metroOpen&&!mossSet.visible&&!piece3Mesh.visible&&!boardDoor.visible&&terrPhotoMesh.visible&&!GS.safeOpen'),true);
});
test('boarding save restores usable train and door',()=>{
 run('figureBoarded=true;globalThis.board=captureState();figureBoarded=false;applyState(board);');
 assert.equal(run('boardDoor.visible&&boardDoor.userData.ix.enabled&&trainGrp.position.x===814'),true);
});
test('scripted cues wait for speech and ignore completions after a load',()=>{
 run('globalThis.cues=0; speech={finished:{then(fn){globalThis.finishLine=fn;}}}; afterSpeech(()=>cues++,100);');
 flush();
 assert.equal(run('cues'),0);
 run('finishLine();');
 assert.equal(run('cues'),1);
 run('afterSpeech(()=>cues++,100);');
 flush();
 run('applyState(board); finishLine();');
 assert.equal(run('cues'),1);
});
test('eight story pages are separate from evidence',()=>assert.equal(run('STORY_PAGES.length===8&&new Set(STORY_PAGES).size===8&&!STORY_PAGES.includes("p10")&&!STORY_PAGES.includes("n_letter")'),true));
test('ending A completes as a non-graphic fade',()=>{run('endingA()');flush();assert.equal(elements.get('endTitle').textContent,'THE DROP');});
test('every interactable can be reached from a standable spot with no wall in front',()=>{
 const unreachable=run(fs.readFileSync(require('path').join(__dirname,'reachability.js'),'utf8'));
 assert.deepEqual(unreachable,[]);
});
test('walls block the reticle; the restored frame and 8001 page sit proud of the wall',()=>{
 // from the living room, the front door of 8001 is behind the entry divider
 assert.equal(run(`(()=>{const z=curZone;curZone='floor8';camera.position.set(1.5,1.6,4.2);camera.lookAt(1.5,1.1,2.2);camera.updateMatrixWorld(true);const h=pickInteract();curZone=z;return h&&h.prompt;})()`),null);
 assert.equal(run(`(()=>{hangFrame(true);const z=frameDown.position.z;hangFrame(!!GS.piece4);return z>3.87&&z<3.95&&!photoWall.visible===false;})()`),true);
 assert.equal(run(`(()=>{hangFrame(true);const hidden=!photoWall.visible&&!ixPhotoWall.enabled;hangFrame(!!GS.piece4);return hidden;})()`),true);
});
test('tank wall blocks the floating chime from below and the service deck exposes it',()=>{
 const original=run('captureState()'); context.beforeTank=original;
 run('const s=captureState(); s.curZone="terrace"; s.GS.tankFilled=true; applyState(s); scene.updateMatrixWorld(true)');
 const aim=(x,z)=>run(`camera.position.set(${x},ZONES.terrace.ground(${x},${z})+CFG.eye,${z});camera.lookAt(nodes[2].position);camera.updateMatrixWorld(true);pickInteract()?.prompt`);
 assert.notEqual(aim(719.6,4.5),'A chime, riding the water');
 assert.equal(aim(718,2.6),'A chime, riding the water');
 run('applyState(beforeTank)');
});
test('box search has decoy marks and walkable aisles',()=>{
 assert.equal(run(`interactables.filter(e=>/^Open box — /.test(e.prompt)).length`),8);
 assert.equal(run(`crates.filter(c=>c.userData.reward).length`),3);
 // neighbouring crate colliders always leave more than a player width (.6) between them
 assert.equal(run(`(()=>{let min=9;for(let i=0;i<24;i++){const a=crates[i].userData.collider;if(i%6<5){const b=crates[i+1].userData.collider;min=Math.min(min,b.minX-a.maxX);}if(i<18){const b=crates[i+6].userData.collider;min=Math.min(min,b.minZ-a.maxZ);}}return min>.66;})()`),true);
});
test('chase: the dark catches a player who stops, and the corridor starts over',()=>{
 run('startChase(); player.z=30; chaseTick(1);');assert.equal(run('chaseLost'),false);
 run('for(let i=0;i<14;i++)chaseTick(1);');assert.equal(run('chaseLost'),true);
 flush();flush();
 assert.equal(run('!chaseLost&&player.z===44&&chaseDarkZ===CHASE_DARK_START&&GS.chase'),true);
 // a steady walk (CFG.walk) is faster than the dark
 assert.equal(run('CFG.walk>CHASE_DARK_SPEED'),true);
 run('GS.chase=false;figure.visible=false;');
});
test('dream beats can be stepped through with [E]',()=>{
 run('globalThis.beats=0; dreamRun([[100,()=>beats++],[100,()=>beats++],[100,()=>beats++]]); dreamNext(); dreamNext();');
 assert.equal(run('beats===2&&!!dreamSteps'),true);
 flush();assert.equal(run('beats===3&&dreamSteps===null'),true);
});
test('wall marks start faint and need the torch',()=>assert.equal(run('wallIcons.length===3&&wallIcons.every(d=>d.material.opacity<.1)'),true));
test('speech uses separate audio channels, and hints leave active speech alone',()=>{
 const result=run(`(()=>{
  const original=recordings.play, choices=[];
  let stopped=0;
  recordings.play=(path,options)=>{choices.push([options.voice,options.phone]); return {stop(){stopped++;}};};
  try {
    say(null,"Test narration.");
    say("EILEEN — ON THE LINE","Test dialogue.");
    const hint=showHint();
    return choices.flat().join("|")+"|"+stopped+"|"+($("hintText").textContent===hint);
  } finally { recordings.play=original; speech=null; }
 })()`);
 assert.equal(result,'narration|false|dialogue|true|1|true');
});
test('muting dialogue or narration leaves the other speech channel enabled',()=>{
 assert.equal(run(`(()=>{
  AU.dialogue={gain:{value:1}}; AU.narration={gain:{value:1}};
  try {
    SET.dialogue=false; applySettings();
    const first=[AU.dialogue.gain.value,AU.narration.gain.value];
    SET.dialogue=true; SET.narration=false; applySettings();
    return first.concat(AU.dialogue.gain.value,AU.narration.gain.value).join(",");
  } finally {
    SET.dialogue=SET.narration=true; AU.dialogue=AU.narration=null; applySettings();
  }
 })()`),'0,1,1,0');
});
test('subtitles follow playback, channel settings and interrupted lines',()=>{
 const result=run(`(()=>{
   const original=recordings.play, clips=[];
   recordings.play=(path,options)=>{clips.push(options);return {stop(){}};};
   try {
     say(null,"Caption one."); clips[0].onStart();
     say(null,"Caption one.");
     const first=clips.length===1&&$("speechCaption").textContent==="Caption one.";
     SET.narration=false; applySettings();
     const muted=$("speechCaption").textContent==="";
     say("EILEEN","Caption two."); clips[1].onStart(); clips[0].onEnd();
     const next=$("speechCaption").textContent==="EILEEN — Caption two.";
     clips[1].onEnd(); return first&&muted&&next&&$("speechCaption").textContent==="";
   } finally { recordings.play=original; SET.narration=true; clearCaption(); speech=null; lastLine=""; }
 })()`);
 assert.equal(result,true);
});
test('old bedroom saves resume inside the enlarged room without moving a seated player',()=>{
 const result=run(`(()=>{
   const orig=captureState(), old={...orig,curZone:"floor8",player:{...orig.player,x:2.9,z:8.1,seated:false}};
   delete old.apartmentLayout; applyState(old); const z=player.z;
   const spot=collide(player.x,z);
   old.player.seated=true; old.player.z=5.55; applyState(old);
   const ok=z>THOMAS_DIVIDER&&z<THOMAS_REAR&&spot[0]===2.9&&spot[1]===z&&player.z===5.55;
   applyState(orig);return ok;
 })()`);
 assert.equal(result,true);
});
test('open train doorways are clear at knee height and the last train closes for an earlier save',()=>{
 const values=run(`(()=>{
   function crossesPanel(train,z){
     train.updateMatrixWorld(true);
     const origin=train.localToWorld(new THREE.Vector3(0,.99,z-.2));
     const r=new THREE.Raycaster(origin,new THREE.Vector3(0,0,1),0,.4*train.scale.z);
     return r.intersectObject(train,true).length>0;
   }
   const old=metroDoorSlide;
   setArrDoor(1);setMetroDoors(1);
   const clear=!crossesPanel(arrTrain,-.86)&&!crossesPanel(trainGrp,-1.1);
   setMetroDoors(0); const shut=crossesPanel(trainGrp,-1.1); setMetroDoors(old);
   return clear&&shut;
 })()`);
 assert.equal(values,true);
});
test('rebound keys map to their action and free the old key',()=>{
 assert.equal(run('SET.binds.use="KeyQ"; canonKey("KeyQ")+"|"+canonKey("KeyE")+"|"+canonKey("KeyX")'),'KeyE|null|KeyX');
 run('SET.binds.use="KeyE"');
});
test('hints follow the objective and get plainer each time',()=>{
 run('setObjective("All three pages. <b>Dial the number</b>.")');
 const a=run('showHint()'),b=run('showHint()'),c=run('showHint()');
 assert.ok(a!==b&&b!==c&&/nine seven six/.test(c));
 run('setObjective("Somewhere with no hint written")'); assert.ok(/objective/.test(run('showHint()')));
});
test('hints follow the dropped roof piece and the return route from the safe',()=>{
 for(const [objective,expected] of [
   ['Something dropped from the music box. Take it.',/foot of the music box/],
   ['The subway, at the end of the street. Go to her.',/^Follow the street/],
   ['The front doors. The street. The subway.',/^Leave the lobby/],
   ['She is waiting on the platform. Go to her.',/platform/]
 ]){
   run('setObjective('+JSON.stringify(objective)+')'); assert.match(run('showHint()'),expected);
 }
});
test('box room: six wrong lids black the room out and put him back at the door',()=>{
 run('setZone("restock"); GS.boxPhase=true; GS.boxFound.key=false; GS.boxTries=6; player.z=2; battery=100; boxBlackout();');
 flush();flush();
 assert.equal(run('GS.boxTries===0&&player.z===7&&battery===75&&wallIcons.every(d=>d.material.opacity<.1)'),true);
 run('GS.boxPhase=false;');
});
test('the tar tunnel shows only during its dream beat',()=>{
 run('dream1Sequence(); for(let i=0;i<6;i++)dreamNext();');assert.equal(run('tarTunnel.visible'),true);
 run('dreamNext();');assert.equal(run('tarTunnel.visible'),false);
 run('dreamSteps=null; figure.visible=false;');flush();
});
test('the roof camera returns to the player on Ending B and clears when a save loads',()=>{
 run('setZone("terrace"); running=true; player.seated=false; player.x=719.6; player.z=15.5; player.yaw=Math.PI; player.pitch=0; ledgeChoice(); $("choiceA").onclick();');
 assert.equal(run('uiOpen==="ledge"&&!!ledgeView.motion'),true);
 run('tickLedgeCamera(3.6)');
 assert.equal(run('uiOpen==="choice"&&ledgeView.pose[2]>LEDGE.z&&player.z===15.5'),true);
 run('$("choiceB").onclick(); tickLedgeCamera(2)');
 assert.equal(run('GS.ending==="B"&&!ledgeView.pose&&uiOpen===null&&player.z===15.5'),true);
 run('const beforeLedge=captureState(); ledgeChoice(); $("choiceA").onclick(); applyState(beforeLedge)');
 assert.equal(run('!ledgeView.motion&&!ledgeView.pose&&uiOpen===null&&player.z===15.5'),true);
});
test('the street reveal looks out at the avenue before returning control facing Haldane',()=>{
 run('setZone("street"); player.x=-92; player.z=25.2; player.yaw=.15; player.pitch=0; streetReveal(); tickLedgeCamera(1)');
 assert.equal(run('uiOpen==="street-look"&&Math.cos(ledgeView.pose[3])<-.99'),true);
 run('tickLedgeCamera(2.1)');
 assert.equal(run('!uiOpen&&!ledgeView.pose&&player.yaw===.15&&player.z===25.2'),true);
});
test('a puzzle note responds to the torch within the beam and falls dark when it moves away',()=>{
 run('setZone("floor8"); camera.position.set(21.9,1.35,6.4); camera.rotation.set(0,-Math.PI/2,0); torchOn=false; updateClueLighting(1)');
 assert.equal(run('fnote.material.emissiveIntensity===0'),true);
 run('torchOn=true; updateClueLighting(1)');
 assert.ok(run('fnote.material.emissiveIntensity>.6'));
 run('camera.rotation.y=Math.PI/2; updateClueLighting(1); torchOn=false');
 assert.equal(run('fnote.material.emissiveIntensity===0'),true);
});
test('dream shots animate the stretcher and reset on replay',()=>{
 run('setZone("dream1"); dream1Sequence(); for(let i=0;i<5;i++)dreamNext();dreamShot(1)');
 assert.equal(run('dreamBeing.visible&&dreamBeing.position.z<5&&dreamBeing.userData.torso.rotation.x===0'),true);
 run('dreamShot(4)');
 assert.equal(run('dreamBeing.position.z===6&&dreamBeing.userData.torso.rotation.x>1'),true);
 run('dreamNext();dreamShot(1)');
 assert.equal(run('!dreamBeing.visible&&tarTunnel.visible'),true);
 run('clearTimeline();dream1Sequence()');
 assert.equal(run('!tarTunnel.visible&&!dreamBeing.visible&&archGlass.every(m=>m.opacity===.75)'),true);
 run('clearTimeline();dreamSteps=null');
});
test('the platform figure waits for the moving door and crosses it before boarding unlocks',()=>{
 run('setZone("metro");player.x=819;player.z=5;figureBoarded=false;trainGrp.userData.arriving=false;trainGrp.position.x=842;boardDoor.visible=false;setMetroDoors(0);metroLogic(4.5)');
 assert.equal(run('trainGrp.position.x>814&&figure.position.x>814&&figure.position.x<822&&!figureBoarded'),true);
 run('metroLogic(4.7);metroLogic(.75)');
 assert.equal(run('boardingShot&&!boardDoor.visible'),true);
 assert.equal(run('figureBoarded&&trainGrp.position.x===814&&figure.position.x===814&&figure.position.z<6.8&&metroDoorSlide<1'),true);
 run('metroLogic(3.5)');
 assert.equal(run('figure.position.z>6.8&&metroDoorSlide===1&&!boardDoor.visible'),true);
 flush();
 assert.equal(run('!figure.visible&&boardDoor.visible&&boardDoor.userData.ix.enabled'),true);
 assert.equal(run('!boardingShot&&player.x===819&&player.z===5'),true);
 assert.ok(run('new THREE.Vector2(-Math.sin(player.yaw),-Math.cos(player.yaw)).dot(new THREE.Vector2(boardDoor.position.x-player.x,boardDoor.position.z-player.z).normalize())>.999'));
});
test('the final camera reverses from Thomas to the empty seat',()=>{
 run('emptySeatAt=null;endingShot(1)');
 assert.ok(run('camera.getWorldDirection(new THREE.Vector3()).x>.9'));
 run('emptySeatAt=5;endingShot(6)');
 assert.ok(run('camera.getWorldDirection(new THREE.Vector3()).x<-.9'));
});
test('React unmount releases timers, render resources and listeners',()=>{
 assert.equal(run('disposed'),false);
 context.game.dispose();
 assert.equal(run('disposed'),true);
 assert.equal(timers.size,0);
 context.game.dispose(); // idempotent cleanup
});
test('engine can mount again in the same document',()=>{
 vm.runInContext('globalThis.game=createGame(root,THREE);',context);
 assert.equal(run('crates.length===24&&!disposed&&!GS.safeOpen'),true);
 context.game.dispose();
});
console.log(`${count} checks passed. Rendering, movement feel and browser storage are not covered.`);
