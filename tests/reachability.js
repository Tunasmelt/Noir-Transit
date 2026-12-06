/* Evaluated inside the engine closure by tests/progression.cjs.
   For every interactable: is there at least one spot the player can stand on (inside the zone,
   outside every active collider, within range, within the pitch limit) from which the reticle
   lands on it without a wall in front? Returns the prompts for which no such spot exists.
   Hidden or disabled story objects are switched on for the duration of their own check. */
(function(){
  scene.updateMatrixWorld(true);
  const keep={zone:curZone,pos:camera.position.clone(),quat:camera.quaternion.clone()};
  const unreachable=[]; const bb=new THREE.Box3(), P=new THREE.Vector3();
  for(const e of interactables){
    const hidden=[]; for(let o=e.mesh;o;o=o.parent)if(!o.visible){ hidden.push(o); o.visible=true; }
    const wasEnabled=e.enabled; e.enabled=true; curZone=e.zone;
    const targets=[]; bb.setFromObject(e.mesh); targets.push(bb.getCenter(new THREE.Vector3()));
    e.mesh.traverse(o=>{ if(o.isMesh&&targets.length<14){ bb.setFromObject(o); targets.push(bb.getCenter(new THREE.Vector3())); } });
    const range=e.range||CFG.interactRange, B=ZONES[e.zone].bounds, ground=ZONES[e.zone].ground;
    let ok=false;
    for(const C of targets){
      for(let r=.45;r<=range&&!ok;r+=.2)for(let a=0;a<32&&!ok;a++){
        const px=C.x+Math.cos(a*Math.PI/16)*r, pz=C.z+Math.sin(a*Math.PI/16)*r;
        if(px<B[0]||px>B[1]||pz<B[2]||pz>B[3])continue;
        const [cx,cz]=collide(px,pz); if(Math.abs(cx-px)>1e-6||Math.abs(cz-pz)>1e-6)continue;
        const eye=((ground&&ground(px,pz))||0)+CFG.eye;
        if(Math.abs(Math.atan2(C.y-eye,r))>1.45)continue;
        camera.position.set(px,eye,pz); camera.lookAt(C); camera.updateMatrixWorld(true);
        if(pickInteract()===e)ok=true;
      }
      if(ok)break;
    }
    if(!ok)unreachable.push(e.prompt+" ["+e.zone+"]");
    e.enabled=wasEnabled; hidden.forEach(o=>o.visible=false);
  }
  curZone=keep.zone; camera.position.copy(keep.pos); camera.quaternion.copy(keep.quat); camera.updateMatrixWorld(true);
  return unreachable;
})()
