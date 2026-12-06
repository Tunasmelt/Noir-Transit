#!/usr/bin/env node
/* Extracts every spoken/narrated line from src/game/createGame.js into
 * public/audio/voice/lines.json. Re-runnable: ids are a hash of speaker + text,
 * so unchanged lines keep their id (and their mp3); changed lines get a new id.
 *
 *   node scripts/extract-dialogue.cjs            write the manifest, print a summary
 *   node scripts/extract-dialogue.cjs --missing  also list the lines that have no mp3 yet
 *   node scripts/extract-dialogue.cjs --list     also write scripts/elevenlabs-generation-list.md
 *   node scripts/extract-dialogue.cjs --orphans  also list mp3 files no line uses any more
 *
 * It reads the engine source only; it never edits it.
 */
const fs = require("fs");
const path = require("path");
const { lineId, plain, speakerKey } = require("../src/game/recordedAudio.cjs");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src", "game", "createGame.js");
const OUT_DIR = path.join(ROOT, "public", "audio", "voice");
const MANIFEST = path.join(OUT_DIR, "lines.json");
const SFX = path.join(__dirname, "sfx-prompts.json");
const LIST = path.join(__dirname, "elevenlabs-generation-list.md");

/* What the voice should actually read aloud. Flat numbers follow Eileen's own
 * "Eight-oh-seven" for 8007; the subtitle text is untouched. */
const DIGIT = ["oh", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
function spoken(text) {
  return text
    .replace(/\b800(\d)\b/g, (_, d, at, all) =>
      (at === 0 || /[.!?]\s+$/.test(all.slice(0, at)) ? "Eight" : "eight") + "-oh-" + DIGIT[+d])
    .replace(/—\s*$/, "…");
}

/* ---- a small JS scanner: enough to walk call arguments and array literals ---- */
// Reads a string literal starting at src[i] (a quote). Returns {value,end} or null.
function readString(src, i) {
  const q = src[i];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  let j = i + 1, out = "";
  while (j < src.length && src[j] !== q) {
    if (src[j] === "\\") {
      const c = src[j + 1];
      out += c === "n" ? "\n" : c === "t" ? "\t" : c;
      j += 2;
    } else out += src[j++];
  }
  return { value: out, end: j + 1 };
}
// From an opening bracket at src[i], returns the index just past its match.
function matchBracket(src, i) {
  const open = src[i], close = { "(": ")", "[": "]", "{": "}" }[open];
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '"' || c === "'" || c === "`") { j = readString(src, j).end - 1; continue; }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return j + 1;
  }
  return src.length;
}
// Splits "a, b, c" at top-level commas.
function splitTop(s) {
  const parts = []; let depth = 0, start = 0;
  for (let j = 0; j < s.length; j++) {
    const c = s[j];
    if (c === '"' || c === "'" || c === "`") { j = readString(s, j).end - 1; continue; }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) { parts.push(s.slice(start, j)); start = j + 1; }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim());
}
// Every string literal inside an expression (covers ternaries and inline arrays).
function stringsIn(expr) {
  const out = [];
  for (let j = 0; j < expr.length; j++) {
    const c = expr[j];
    if (c === '"' || c === "'" || c === "`") {
      const r = readString(expr, j);
      // a string being compared against (id==="G" ? ... : ...) is a condition, not a line
      const compared = /[=!]==?\s*$/.test(expr.slice(0, j)) || /^\s*[=!]==?/.test(expr.slice(r.end));
      if (!compared) out.push(r.value);
      j = r.end - 1;
    }
  }
  return out;
}
// The speaker argument: a string literal, null, or something we cannot resolve.
function literalSpeaker(expr) {
  if (expr === "null") return { ok: true, who: null };
  const r = /^["'`]/.test(expr) ? readString(expr, 0) : null;
  return r && r.end === expr.length ? { ok: true, who: r.value } : { ok: false };
}
// The nearest `const|let|var NAME = [ ... ]` before position `before`.
// `inner` narrows it to arrays whose first element matches (e.g. another "[" for pairs).
function arrayDeclBefore(src, name, before, inner) {
  const re = new RegExp("\\b(?:const|let|var)\\s+" + name + "\\s*=\\s*(\\[)" + (inner ? "(?=" + inner + ")" : ""), "g");
  let m, last = null;
  while ((m = re.exec(src)) && m.index < before) last = m;
  if (!last) return null;
  const open = last.index + last[0].length - 1;
  return src.slice(open + 1, matchBracket(src, open) - 1);
}

function extract(src) {
  const found = [], warnings = [];
  const lineOf = (i) => src.slice(0, i).split("\n").length;
  const add = (who, text, at) => { if (plain(text)) found.push({ who, text, line: lineOf(at) }); };
  const call = /(?<![\w$.])(say|tell)\s*\(/g;
  let m;
  while ((m = call.exec(src))) {
    const before = src.slice(Math.max(0, m.index - 12), m.index);
    if (/function\s+$/.test(before)) continue; // the definition of say()
    const open = m.index + m[0].length - 1;
    const args = splitTop(src.slice(open + 1, matchBracket(src, open) - 1));
    if (args.length < 2) continue;
    const [whoExpr, textExpr] = args;
    const sp = literalSpeaker(whoExpr);
    const texts = stringsIn(textExpr);
    if (texts.length) {
      if (!sp.ok) { warnings.push(`line ${lineOf(m.index)}: speaker is not a literal (${whoExpr})`); continue; }
      texts.forEach((t) => add(sp.who, t, m.index));
      continue;
    }
    // Indirect: say(l[0],l[1]) over an array of [who,text] pairs, or say(null,l[i]) over strings.
    const ref = /^([A-Za-z_$][\w$]*)\s*\[/.exec(textExpr);
    let body = ref && arrayDeclBefore(src, ref[1], m.index);
    // lines.forEach((l)=>say(l[0],l[1])): `l` is a loop variable, so take the nearest array of pairs.
    if (ref && !body && whoExpr.startsWith(ref[1] + "[")) body = arrayDeclBefore(src, "[A-Za-z_$][\\w$]*", m.index, "\\s*\\[");
    if (!body) {
      // say(who,text) inside a wrapper such as tell(): its callers are picked up on their own.
      if (!/^[A-Za-z_$][\w$]*$/.test(textExpr)) warnings.push(`line ${lineOf(m.index)}: could not resolve ${m[1]}(${whoExpr},${textExpr})`);
      continue;
    }
    for (const el of splitTop(body)) {
      if (el.startsWith("[")) {
        const pair = splitTop(el.slice(1, matchBracket(el, 0) - 1));
        const psp = literalSpeaker(pair[0]);
        const pt = stringsIn(pair[1] || "");
        if (psp.ok && pt.length) add(psp.who, pt[0], m.index);
        else warnings.push(`line ${lineOf(m.index)}: unreadable pair ${el}`);
      } else {
        if (!sp.ok) { warnings.push(`line ${lineOf(m.index)}: speaker is not a literal (${whoExpr})`); break; }
        stringsIn(el).forEach((t) => add(sp.who, t, m.index));
      }
    }
  }
  return { found, warnings };
}

/* The human-readable checklist: every voice line and sound effect, what to paste
 * into ElevenLabs and the exact file name to save the download as. */
const VOICES = {
  NARRATOR: "Quiet, close, unhurried male narrator; low and dry, noir without the gravel. Third person, never theatrical.",
  THOMAS: "Tired man in his fifties; flat, worn, slightly hoarse. Speaks to himself, almost under his breath.",
  EILEEN: "Soft, calm woman in her forties; gentle and a little distant. Generate clean: the telephone effect is added in the engine.",
};
function generationList(lines, found) {
  const sfx = JSON.parse(fs.readFileSync(SFX, "utf8"));
  const order = {}; // first appearance in the source, so the list follows the game roughly in order
  found.forEach((f, i) => { const id = lineId(f.who, f.text); if (!(id in order)) order[id] = i; });
  const ids = Object.keys(lines).sort((a, b) => order[a] - order[b]);
  const cell = (s) => String(s).replace(/\|/g, "\\|");
  const out = [];
  out.push("# NOIR — Transit: ElevenLabs generation list", "");
  out.push("Generated by `node scripts/extract-dialogue.cjs --list`. Re-run it after dialogue changes; do not edit by hand.", "");
  const total = ids.reduce((n, id) => n + (lines[id].spoken || lines[id].text).length, 0);
  out.push(`- **Voice lines:** ${ids.length} (${total} characters) → save into \`public/audio/voice/\``);
  out.push(`- **Sound effects:** ${sfx.oneShots.length} one-shots and ${sfx.loops.length} loops → save into \`public/audio/sfx/\``);
  out.push("- **File names matter.** The game finds each clip by its file name, so save every download under the exact name in the first column. MP3.", "");

  out.push("## Part 1: voice lines (Text to Speech)", "");
  out.push("Pick one voice per speaker and keep it for every line of that speaker. Paste the text exactly as written; where a flat number is spelled out (\"eight-oh-one\"), that is deliberate.", "");
  for (const sp of ["NARRATOR", "THOMAS", "EILEEN", ...new Set(ids.map((id) => lines[id].speaker))].filter((s, i, a) => a.indexOf(s) === i)) {
    const mine = ids.filter((id) => lines[id].speaker === sp);
    if (!mine.length) continue;
    const chars = mine.reduce((n, id) => n + (lines[id].spoken || lines[id].text).length, 0);
    out.push(`### ${sp[0] + sp.slice(1).toLowerCase()}: ${mine.length} lines, ${chars} characters`, "");
    if (VOICES[sp]) out.push(`Voice: ${VOICES[sp]}`, "");
    out.push("| # | Save as | Text to paste |", "|---|---|---|");
    mine.forEach((id, i) => out.push(`| ${i + 1} | \`${lines[id].file}\` | ${cell(lines[id].spoken || lines[id].text)} |`));
    out.push("");
  }

  out.push("## Part 2: sound effects (Sound Effects)", "");
  out.push("Set the duration shown. For loops, switch **Loop** on so the clip repeats without a seam. No music and no voices unless the prompt asks for them.", "");
  const table = (title, rows) => {
    out.push(`### ${title}`, "", "| # | Save as | Seconds | Used for | Prompt to paste |", "|---|---|---|---|---|");
    rows.forEach((r, i) => out.push(`| ${i + 1} | \`${r.name}.mp3\` | ${r.seconds} | ${cell(r.where)} | ${cell(r.prompt)} |`));
    out.push("");
  };
  table(`One-shots: ${sfx.oneShots.length}`, sfx.oneShots);
  table(`Loops: ${sfx.loops.length}`, sfx.loops);
  out.push("### Left procedural (nothing to generate)", "");
  sfx.keepProcedural.forEach((k) => out.push(`- \`${k.name}\`: ${k.why}`));
  out.push("");
  return out.join("\n");
}

function main() {
  const src = fs.readFileSync(SRC, "utf8");
  const { found, warnings } = extract(src);
  const lines = {};
  for (const f of found) {
    const id = lineId(f.who, f.text);
    const text = plain(f.text);
    const key = speakerKey(f.who);
    if (lines[id]) {
      if (lines[id].text !== text || lines[id].speaker !== key) throw new Error(`hash collision on ${id}`);
      continue; // the same line said in two places shares one file
    }
    const entry = { speaker: key, text, file: id + ".mp3" };
    const sp = spoken(text);
    if (sp !== text) entry.spoken = sp; // read this aloud instead of `text`
    lines[id] = entry;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ids = Object.keys(lines);
  const manifest = {
    version: 1,
    hash: "FNV-1a 32-bit, 8 hex digits, of speaker + '|' + text (HTML tags stripped, whitespace collapsed)",
    speakers: [...new Set(ids.map((id) => lines[id].speaker))],
    lines,
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");

  const has = (id) => fs.existsSync(path.join(OUT_DIR, lines[id].file));
  const missing = ids.filter((id) => !has(id));
  const chars = (list) => list.reduce((n, id) => n + (lines[id].spoken || lines[id].text).length, 0);
  console.log(`${ids.length} lines, ${chars(ids)} characters -> ${path.relative(ROOT, MANIFEST)}`);
  for (const s of manifest.speakers) {
    const mine = ids.filter((id) => lines[id].speaker === s);
    console.log(`  ${s.padEnd(9)} ${String(mine.length).padStart(3)} lines  ${String(chars(mine)).padStart(6)} chars`);
  }
  console.log(`${ids.length - missing.length} have audio, ${missing.length} missing (${chars(missing)} characters to generate)`);
  warnings.forEach((w) => console.warn("warning: " + w));

  if (process.argv.includes("--missing"))
    for (const id of missing) console.log(`${id}\t${lines[id].speaker}\t${lines[id].spoken || lines[id].text}`);
  if (process.argv.includes("--list")) {
    fs.writeFileSync(LIST, generationList(lines, found));
    console.log(`generation list -> ${path.relative(ROOT, LIST)}`);
  }
  if (process.argv.includes("--orphans")) {
    const orphans = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith(".mp3") && !lines[f.slice(0, -4)]);
    console.log(orphans.length ? `orphaned files:\n  ${orphans.join("\n  ")}` : "no orphaned files");
  }
}

if (require.main === module) main();
module.exports = { speakerKey, plain, lineId, spoken, extract };
