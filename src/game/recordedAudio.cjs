function speakerKey(who) {
  return who ? String(who).split(/\s+[—–-]\s+/)[0].trim().toUpperCase() : "NARRATOR";
}

function plain(text) {
  return String(text)
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ").trim();
}

function lineId(who, text) {
  const key = speakerKey(who) + "|" + plain(text);
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

// `base` prefixes every request (the site's base path); `path` stays the logical /audio/... name used for routing and caching.
function createRecordedAudio(base, win, getContext, getOutput) {
  const downloads = new AbortController();
  const buffers = new Map();
  const active = new Set();

  function load(path) {
    if (!buffers.has(path)) {
      const buffer = win.fetch(base + path, { signal: downloads.signal }).then(response => {
        if (!response.ok) throw new Error("Audio unavailable: " + path);
        return response.arrayBuffer();
      }).then(data => getContext().decodeAudioData(data));
      buffers.set(path, buffer);
      // Effects recur throughout a playthrough. Release dialogue buffers after use.
      const forget = () => buffers.delete(path);
      buffer.then(path.startsWith("/audio/voice/") ? forget : undefined, forget);
    }
    return buffers.get(path);
  }

  function play(path, { volume = 1, loop = false, phone = false, voice, onStart, onEnd, onError } = {}) {
    const ctx = getContext();
    if (!ctx || downloads.signal.aborted) return null;
    const nodes = [];
    let source, gain;
    let settle;
    const finished = new Promise(resolve => { settle = resolve; });
    function end() {
      if (!active.delete(stop)) return false;
      settle();
      return true;
    }
    function disconnect() {
      nodes.forEach(node => node.disconnect());
    }
    function stop(fade = 0) {
      if (!end() || !source) return;
      const time = ctx.currentTime;
      if (fade) gain.gain.setTargetAtTime(0, time, fade / 4);
      source.stop(time + fade);
    }
    active.add(stop);

    Promise.resolve().then(() => active.has(stop) && load(path)).then(buffer => {
      if (!buffer || !active.has(stop)) return;
      source = ctx.createBufferSource();
      gain = ctx.createGain();
      nodes.push(source, gain);
      source.buffer = buffer;
      source.loop = loop;
      if (phone) {
        const highpass = ctx.createBiquadFilter();
        const lowpass = ctx.createBiquadFilter();
        highpass.type = "highpass";
        highpass.frequency.value = 350;
        lowpass.type = "lowpass";
        lowpass.frequency.value = 3000;
        nodes.push(highpass, lowpass);
        source.connect(highpass).connect(lowpass).connect(gain);
      } else source.connect(gain);
      gain.connect(getOutput(path, voice));
      gain.gain.value = loop ? 0 : volume;
      if (loop) gain.gain.setTargetAtTime(volume, ctx.currentTime, .18);
      source.onended = () => {
        disconnect();
        if (end()) onEnd?.();
      };
      source.start();
      onStart?.(buffer.duration);
    }).catch(() => {
      disconnect();
      if (end()) onError?.();
    });
    return { stop, finished };
  }

  function stopAll() {
    active.forEach(stop => stop());
  }

  function dispose() {
    downloads.abort();
    stopAll();
    buffers.clear();
  }

  return { play, stopAll, dispose };
}

module.exports = { createRecordedAudio, lineId, plain, speakerKey };
