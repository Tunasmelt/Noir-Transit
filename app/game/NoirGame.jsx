"use client";
import { useEffect, useRef, useState } from "react";
import { GAME_MARKUP } from "../../src/game/markup";

export default function NoirGame() {
  const rootRef=useRef(null);
  const [status,setStatus]=useState("loading");
  const [error,setError]=useState("");
  useEffect(()=>{
    let cancelled=false;
    let cleanup;
    const root=rootRef.current;
    // React owns this boundary; the engine owns only its descendants.
    root.innerHTML=GAME_MARKUP;
    Promise.all([import("three"),import("../../src/game/createGame")]).then(([THREE,{createGame}])=>{
      if(cancelled)return;
      cleanup=createGame(root,THREE,{base:process.env.NEXT_PUBLIC_BASE_PATH||""});
      setStatus("ready");
    }).catch(err=>{
      if(cancelled)return;
      console.error("NOIR failed to start",err);
      setError(err.message||"Unable to initialize the game.");
      setStatus("error");
    });
    return ()=>{cancelled=true;cleanup?.();root.replaceChildren();};
  },[]);
  return <>
    <main ref={rootRef} className="game-root" aria-label="NOIR Transit game" />
    {status!=="ready"&&<section className="boot-status" role={status==="error"?"alert":"status"}>
      <h1>NOIR — TRANSIT</h1>
      <p>{status==="error"?"The game could not start.":"Preparing the last train…"}</p>
      {status==="error"&&<><p>{error}</p><p>Use a browser with WebGL and hardware acceleration enabled.</p><button onClick={()=>location.reload()}>Try again</button></>}
    </section>}
  </>;
}
