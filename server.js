// Popu cloud — free Render server. No build step, plain Node.
// API key kabhi code me mat dalo, kabhi log mat karo.
// Key sirf request se ya Render env var ELEVENLABS_API_KEY se aati hai.
const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 3000;

// BINA EXPORT — Popu ka final deliverable rendered MP4 NAHI hai, ek EDITABLE
// project package (ZIP) hai: scenes + voice + timings. Moni khud CapCut me edit
// karega. Isliye /assemble ko ffmpeg render ki zaroorat NAHI — sirf audio
// duration chahiye (ffprobe ho to exact, nahi to estimate + saaf flag).

function runCmd(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs || 60000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(bin + ' fail: ' + String((stderr || err.message || '').slice(0, 300))));
      resolve(stdout);
    });
  });
}

async function probeDuration(file) {
  const out = await runCmd('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], 30000);
  const d = parseFloat(String(out).trim());
  if (!d || d <= 0) throw new Error('Audio duration nahi mili');
  return d;
}

// ZIP writer — plain Node, koi dependency nahi. STORE method (no compression):
// PNG/MP3 pehle se compressed hote hain, isliye store hi kaafi hai aur har
// unzip tool (phone, CapCut, Windows) ise kholta hai.
const CRC_TABLE = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function buildZip(files) {
  // files: [{name, data: Buffer}] — order jaisi di waisi hi ZIP me rehti hai.
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filenames
    local.writeUInt16LE(0, 8); // method STORE
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, f.data);
    const cent = Buffer.alloc(46);
    cent.writeUInt32LE(0x02014b50, 0);
    cent.writeUInt16LE(20, 4);
    cent.writeUInt16LE(20, 6);
    cent.writeUInt16LE(0x0800, 8);
    cent.writeUInt16LE(0, 10);
    cent.writeUInt16LE(0, 12);
    cent.writeUInt16LE(0, 14);
    cent.writeUInt32LE(crc, 16);
    cent.writeUInt32LE(f.data.length, 20);
    cent.writeUInt32LE(f.data.length, 24);
    cent.writeUInt16LE(nameBuf.length, 28);
    cent.writeUInt16LE(0, 30);
    cent.writeUInt16LE(0, 32);
    cent.writeUInt16LE(0, 34);
    cent.writeUInt16LE(0, 36);
    cent.writeUInt32LE(0, 38);
    cent.writeUInt32LE(offset, 42);
    central.push(cent, nameBuf);
    offset += local.length + nameBuf.length + f.data.length;
  }
  const centralSize = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, end]);
}

function dataUriToBuffer(uri) {
  const m = String(uri || '').match(/^data:([a-z]+\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (!m) return null;
  return { mime: m[1], buf: Buffer.from(m[2], 'base64') };
}

async function fetchToBuffer(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Download fail HTTP ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}

function splitLines(text) {
  const lines = [];
  String(text || '').split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    line.split(/(?<=[.!?।])\s+/).forEach((part) => {
      const s = part.trim();
      if (!s) return;
      if (s.length > 180) {
        s.split(/,\s+/).forEach((bit) => {
          const b = bit.trim();
          if (b) lines.push(b);
        });
      } else {
        lines.push(s);
      }
    });
  });
  return lines.slice(0, 60);
}

function makePrompt(line, character, ratio, n) {
  return 'Ghibli-style animated scene, bright daylight, soft warm colours, ' +
    'fair-skinned characters, no dark or black tones, no text, no numbers, no watermark. ' +
    'Character lock: ' + character + '. ' +
    'Scene ' + n + ': ' + line + ' ' +
    ratio + ' composition, cinematic, highly detailed, same character as every other scene.';
}

function readBody(req, maxBytes) {
  const limit = maxBytes || 200000;
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > limit) req.destroy();
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('Galat JSON body')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(data);
}

// ================= POPU BRAIN — POST /agent =================
// Popu ka khud ka dimag. Gemini brain + tools + memory + loop.
// Flow: user message -> brain faisla karta hai (JSON) -> tool chalta hai ->
// result wapas brain ko -> agla faisla. Max 8 steps.
// Key sirf env var GEMINI_API_KEY se. App wiring (chat -> /agent) v14 me hai —
// app stream=true bhejta hai aur har step live dikhata hai. Test-only hook: global.__popuMockGemini (mocked tests).
const AGENT_MAX_STEPS = 8;
const AGENT_MODEL = 'gemini-3.5-flash-lite';
let LISTEN_PORT = Number(PORT) || 3000;
const agentSessions = new Map(); // sessionId -> { memory, artifacts, voiceId, keys }

const POPU_RULES = [
  'Jawab Roman Hinglish me, SHORT aur dost jaisa.',
  '1 line = 1 image, har image apni line ki voice timing pe.',
  'No captions, no zoom/pan.',
  'Final deliverable BINA EXPORT project package hai (ZIP: scenes + voice.mp3 + timings) — rendered MP4 nahi.',
  'Thumbnail image ChatGPT se banegi (Popu sirf prompt deta hai); thumbnail prompt hamesha English, detailed.',
  'Voice ElevenLabs se, Viraj voice; keys 10 hain, ek khatam ho to dusri.',
  'EXACT SCRIPT RULE: YouTube link mile to pehle EXACT script do — video me jo ACTUAL bola gaya hai wahi word-for-word transcript, na rewrite, na summary, na naya script. Transcript tool ka output waisa ka waisa dikhao, pehle exact script.',
  'Clone/rewrite ALAG kaam hai — sirf tab banao jab user khud bole "clone banao". Bina bole clone, prompts, images, voice, package mat banao.',
  'IMAANDARI RULE: koi step fail ho to use chhupao mat, skip mat karo, fake result mat do. Fail step ki wajah reply me saaf Hinglish me batao (jaise "transcript nahi mila", "Gemini limit khatam ho gayi", "Voice ID nahi mili", "voice nahi bani", "package nahi bana"). Dependent steps fail step ke baad mat chalao — transcript ke bina clone/images/voice/package nahi.',
  'Kaam aadha ho to reply me saaf likho kya hua aur kya baki hai, aur aage kya karna hai.',
];

function safeSessionId(id) {
  const s = String(id || '').trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null;
}
function sessionMemFile(id) {
  const d = path.join(os.tmpdir(), 'popu-sessions');
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
  return path.join(d, id + '.json');
}
function loadAgentSession(id) {
  if (agentSessions.has(id)) return agentSessions.get(id);
  if (agentSessions.size >= 20) { const first = agentSessions.keys().next().value; agentSessions.delete(first); }
  const sess = { id, memory: { notes: [], lastJob: null }, artifacts: {}, voiceId: '', keys: [], lastMessage: '' };
  try {
    const raw = fs.readFileSync(sessionMemFile(id), 'utf8');
    const m = JSON.parse(raw);
    if (Array.isArray(m.notes)) sess.memory.notes = m.notes.slice(-20);
    if (m.lastJob) sess.memory.lastJob = m.lastJob;
  } catch (e) { /* pehli baar — koi memory nahi */ }
  agentSessions.set(id, sess);
  return sess;
}
function saveAgentSession(sess) {
  // Sirf memory save hoti hai (notes + last job). Keys aur bade blobs (images,
  // voice) kabhi disk pe nahi likhe jate — wo sirf memory me rehte hain.
  try {
    fs.writeFileSync(sessionMemFile(sess.id), JSON.stringify({
      notes: sess.memory.notes || [],
      lastJob: sess.memory.lastJob || null,
      updatedAt: new Date().toISOString(),
    }), 'utf8');
  } catch (e) { /* disk fail ho to bhi agent chalta rahe */ }
}

async function geminiText(prompt, model) {
  if (typeof global.__popuMockGemini === 'function') return global.__popuMockGemini(prompt, model);
  const key = String(process.env.GEMINI_API_KEY || '').trim();
  if (!key) { const e = new Error('Gemini key cloud me nahi hai'); e.code = 'NO_KEY'; throw e; }
  const m = model || AGENT_MODEL;
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + m + ':generateContent?key=' + encodeURIComponent(key), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
  });
  if (!r.ok) {
    const e = new Error('Gemini HTTP ' + r.status);
    e.status = r.status;
    throw e;
  }
  const j = await r.json();
  const parts = ((((j.candidates || [])[0] || {}).content || {}).parts) || [];
  return parts.map((x) => x.text || '').join('').trim();
}

function brainErrorText(e) {
  if (e && e.code === 'NO_KEY') return 'Gemini key cloud me nahi hai — Render me GEMINI_API_KEY dalo.';
  if (e && e.status === 429) return 'Gemini free quota khatam ho gaya — thodi der baad try karo.';
  return 'Brain se jawab nahi mila (' + String((e && e.message) || e).slice(0, 150) + ').';
}

// Apne hi server ke endpoints ko andar se call karo — tools ka code dobara
// likhne ki zaroorat nahi, jo /transcript, /meta, /clone, /prompts, /images,
// /tts, /assemble pehle se karte hain wahi chalta hai.
async function callLocal(method, p, body, isBinary) {
  const url = 'http://127.0.0.1:' + LISTEN_PORT + p;
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const r = await fetch(url, opts);
  if (isBinary) {
    if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error('HTTP ' + r.status + ' ' + t.slice(0, 200)); }
    return Buffer.from(await r.arrayBuffer());
  }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
  return j;
}

function extractVideoId(text) {
  const t = String(text || '');
  let m = t.match(/(?:youtube\.com\/(?:shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  m = t.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

async function runAgentTool(action, args, sess, reqBody) {
  const a = sess.artifacts;
  switch (action) {
    case 'getTranscript': {
      const vid = args.videoId || extractVideoId(sess.lastMessage) || a.videoId;
      if (!vid) throw new Error('Video ID nahi mila — YouTube link do.');
      const j = await callLocal('GET', '/transcript?v=' + vid);
      a.videoId = vid; a.transcript = j.transcript; a.title = a.title || j.title;
      return { summary: 'Transcript mil gaya: "' + (j.title || vid) + '" (' + j.chars + ' chars).' };
    }
    case 'getMeta': {
      const vid = args.videoId || extractVideoId(sess.lastMessage) || a.videoId;
      if (!vid) throw new Error('Video ID nahi mila — YouTube link do.');
      const j = await callLocal('GET', '/meta?v=' + vid);
      a.videoId = vid; a.meta = j; a.title = a.title || j.title;
      return { summary: 'Metadata mil gaya: "' + j.title + '" — ' + (j.channel || 'channel nahi mila') + ', views ' + (j.viewCount === null || j.viewCount === undefined ? 'nahi mile' : j.viewCount) + ', tags ' + (Array.isArray(j.tags) ? j.tags.length : 0) + '.' };
    }
    case 'makeClone': {
      const j = await callLocal('POST', '/clone', {
        title: args.title || a.title || (a.meta && a.meta.title) || '',
        description: args.description || (a.meta && a.meta.description) || '',
        transcript: args.transcript || a.transcript || '',
        tags: args.tags || (a.meta && a.meta.tags) || [],
      });
      a.clone = j;
      return { summary: 'Clone ban gaya — naya title: "' + (j.title || 'nahi mila') + '". Script ' + (j.script ? 'rewrite ho gayi (' + j.script.length + ' chars)' : 'nahi bani (transcript nahi tha)') + '.' };
    }
    case 'makePrompts': {
      const script = args.script || (a.clone && a.clone.script) || a.transcript || '';
      if (!script) throw new Error('Script nahi hai — pehle transcript ya clone lo.');
      const j = await callLocal('POST', '/prompts', { script, character: args.character || '', ratio: args.ratio || '9:16 vertical' });
      a.prompts = j.prompts.map((p) => p.prompt);
      a.scriptLines = j.prompts.map((p) => p.line);
      a.ratio = args.ratio || '9:16 vertical';
      return { summary: j.count + ' Ghibli prompts ban gaye (har line ka ek).' };
    }
    case 'genImages': {
      let prompts = Array.isArray(args.prompts) ? args.prompts : (a.prompts || []);
      if (!prompts.length) {
        await runAgentTool('makePrompts', { ratio: args.ratio }, sess, reqBody);
        prompts = a.prompts || [];
      }
      if (!prompts.length) throw new Error('Prompts nahi bane — pehle script do.');
      const j = await callLocal('POST', '/images', { prompts: prompts.slice(0, 12), ratio: a.ratio || args.ratio || '9:16 vertical' });
      a.images = j.results;
      const okN = j.results.filter((x) => x.ok).length;
      return { summary: okN + '/' + j.results.length + ' images ban gayi (Gemini).' + (j.stopped ? ' ' + j.stopped : '') };
    }
    case 'makeVoice': {
      const text = args.text || (a.clone && a.clone.script) || a.transcript || '';
      if (!text) throw new Error('Voice ke liye text nahi hai — pehle script/clone lo.');
      const voiceId = args.voiceId || sess.voiceId || String(reqBody.voiceId || '').trim();
      if (!voiceId) throw new Error('Voice ID nahi mila — Popu Settings me Voice ID dalo.');
      const keys = (Array.isArray(reqBody.keys) && reqBody.keys.length ? reqBody.keys : null) || sess.keys || [];
      const buf = await callLocal('POST', '/tts', { text: text.slice(0, 5000), voiceId, keys }, true);
      a.voice = buf;
      return { summary: 'Voiceover ban gaya (' + (buf.length / 1024).toFixed(0) + ' KB, Viraj voice).' };
    }
    case 'assemblePackage': {
      const imgs = (a.images || []).filter((x) => x.ok && x.image).map((x) => ({ index: x.index, data: x.image }));
      if (!imgs.length) throw new Error('Images nahi bani — pehle Gemini se images banao.');
      if (!a.voice) throw new Error('Voiceover nahi bana — pehle voice banao.');
      const lines = a.scriptLines || (a.clone && a.clone.script ? splitLines(a.clone.script) : null) || [];
      if (!lines.length) throw new Error('Script lines nahi mili — timing nahi banegi.');
      const j = await callLocal('POST', '/assemble', {
        images: imgs,
        audio: { data: 'data:audio/mpeg;base64,' + a.voice.toString('base64') },
        scriptLines: lines,
        ratio: a.ratio || '9:16 vertical',
      });
      a.packageUrl = j.packageUrl; a.timing = j.timing;
      return { summary: 'Project package ready (BINA EXPORT) — ' + imgs.length + ' scenes + voice + timing. Download: ' + j.packageUrl };
    }
    case 'saveNote': {
      const note = String(args.note || '').trim();
      if (!note) throw new Error('Note khaali hai.');
      sess.memory.notes.push(note.slice(0, 300));
      return { summary: 'Yaad rakh liya: "' + note.slice(0, 120) + '"' };
    }
    default:
      throw new Error('Ye tool Popu ke paas nahi hai: ' + action);
  }
}

function brainPrompt(message, sess, steps, forceReply) {
  const a = sess.artifacts;
  const art = [];
  if (a.title) art.push('title: "' + a.title + '"');
  art.push('transcript: ' + (a.transcript ? a.transcript.length + ' chars' : 'nahi mila'));
  art.push('clone: ' + (a.clone ? 'ban gaya (title: "' + (a.clone.title || '') + '")' : 'nahi bana'));
  art.push('prompts: ' + (a.prompts ? a.prompts.length : 0));
  art.push('images: ' + (a.images ? a.images.filter((x) => x.ok).length + '/' + a.images.length + ' ok' : 'nahi bani'));
  art.push('voice: ' + (a.voice ? 'ban gayi' : 'nahi bani'));
  art.push('package: ' + (a.packageUrl || 'nahi bana'));
  art.push('voiceId: ' + (sess.voiceId ? 'mila hai' : 'NAHI mila — makeVoice se pehle user ko reply me batao ki Voice ID dalo'));
  const stepsText = steps.length
    ? steps.map((s) => (s.n || '-') + '. ' + s.action + ' — ' + (s.ok ? 'OK' : 'FAIL') + ': ' + s.summary).join('\n')
    : '(abhi koi step nahi)';
  return 'Tum Popu ka dimag ho — Moni ka personal video agent. Tum faisle lete ho aur tools se kaam karwate ho.\n\n' +
    'POPU KE RULES (hamesha mano):\n' + POPU_RULES.map((r) => '- ' + r).join('\n') + '\n\n' +
    'YAAD (pichhle sessions se):\n' + ((sess.memory.notes || []).length ? sess.memory.notes.slice(-8).map((n) => '- ' + n).join('\n') : '(kuch nahi)') + '\n\n' +
    'USER KA MESSAGE: ' + message + '\n\n' +
    'AB TAK KE STEPS:\n' + stepsText + '\n\n' +
    'ABHI KE PAAS KYA HAI:\n' + art.join('\n') + '\n\n' +
    'TOOLS (sirf inme se ek action chuno):\n' +
    '- getTranscript {videoId} — YouTube link ka transcript nikalo.\n' +
    '- getMeta {videoId} — title/description/tags/views nikalo.\n' +
    '- makeClone {} — transcript+meta se clone version banao (title/description/thumbnail prompt/script/tags).\n' +
    '- makePrompts {script?, ratio?} — script se Ghibli prompts banao.\n' +
    '- genImages {ratio?} — prompts se Gemini images banao (max 12).\n' +
    '- makeVoice {text?, voiceId?} — ElevenLabs se voiceover banao.\n' +
    '- assemblePackage {} — scenes+voice ka BINA EXPORT project package (ZIP) banao.\n' +
    '- saveNote {note} — koi baat yaad rakhni ho to save karo.\n' +
    '- reply {message, note?} — kaam poora ho ya aage na badh sake to user ko final jawab do.\n\n' +
    'FAISLA KE RULES:\n' +
    '- YouTube link mile to pehle getTranscript, phir getMeta — phir EXACT script reply me do (word-for-word, transcript jaisa ka waisa). makeClone sirf tab jab user bole "clone banao".\n' +
    '- Clone bole to hi: makeClone → makePrompts → genImages → makeVoice → assemblePackage. Bina bole inme se kuch mat chalao.\n' +
    '- "Images banao" ya "video banao" mile to pehle makePrompts, phir genImages; voice chahiye to makeVoice; sab ready ho to assemblePackage.\n' +
    '- Sawaal ho (kaam nahi) to seedha reply do, tool mat chalao.\n' +
    '- Koi tool FAIL ho to dobara wahi tool turant mat chalao, aur uske DEPENDENT steps bhi mat chalao (transcript fail ho to clone/images/voice/package nahi). Reply me fail ki wajah saaf Hinglish me batao — chhupao mat, fake "ho gaya" mat bolo.\n' +
    '- Sirf JSON do, kuch aur nahi. Format: {"think": "ek line me kyun ye step", "action": "getTranscript", "args": {"videoId": "..."}}\n' +
    (forceReply ? '\nAB FINAL REPLY DO — kaam jahan tak hua wahan tak saaf batao, kya baki hai wo bhi batao. Action "reply" hi use karo.\n' : '');
}

async function askBrain(message, sess, steps, forceReply) {
  const raw = await geminiText(brainPrompt(message, sess, steps, forceReply));
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Brain ne JSON nahi diya.');
  let d;
  try { d = JSON.parse(m[0]); } catch (e) { throw new Error('Brain ka JSON samajh nahi aaya.'); }
  if (!d.action) throw new Error('Brain ne action nahi diya.');
  return d;
}

function partialReply(sess, steps, why) {
  const done = steps.filter((s) => s.ok).map((s) => s.action + ': ' + s.summary);
  const failed = steps.filter((s) => !s.ok).map((s) => s.action + ': ' + s.summary);
  let r = 'Bhai, kaam aadha hua hai — ' + (why || '8 steps ki limit aa gayi') + '.\n';
  if (done.length) r += 'Ho gaya: ' + done.join(' | ') + '\n';
  if (failed.length) r += 'Nahi hua: ' + failed.join(' | ') + '\n';
  if (sess.artifacts.packageUrl) r += 'Package ready hai: ' + sess.artifacts.packageUrl + '\n';
  r += 'Baki kaam ke liye dobara bolo — main wahi se aage badhunga.';
  return r;
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
      return res.end();
    }

    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('Popu cloud chal raha hai');
    }

    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(res, 200, { ok: true, service: 'popu-cloud' });
    }

    // GET /transcript?v=VIDEO_ID — YouTube video ka transcript direct.
    // youtubetotranscript.com ka GET page Cloudflare challenge deta hai,
    // isliye usi site ke form ko POST karte hain (youtube_url field) — wo 200 deta hai.
    if (req.method === 'GET' && req.url.startsWith('/transcript')) {
      const u = new URL(req.url, 'http://localhost');
      const videoId = String(u.searchParams.get('v') || '').trim();
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        return sendJson(res, 400, { error: 'Sahi YouTube video ID do — 11 character, jaise Uc1x8gsN9WY.' });
      }
      const r = await fetch('https://youtubetotranscript.com/transcript', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          Referer: 'https://youtubetotranscript.com/',
        },
        body: 'youtube_url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId),
      });
      if (!r.ok) {
        return sendJson(res, 502, { error: 'Transcript site se jawab nahi mila (HTTP ' + r.status + '). Thodi der baad phir try karo.' });
      }
      const htmlText = await r.text();
      if (/Just a moment|Attention Required/i.test(htmlText)) {
        return sendJson(res, 502, { error: 'Transcript site ne abhi block kar diya. Thodi der baad phir try karo, ya Popu me transcript site kholkar manual copy karo.' });
      }
      const decodeHtml = (t) => t
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
      const titleMatch = htmlText.match(/<title>\s*Transcript of (.*?) - YouTubeToTranscript\.com<\/title>/i);
      const title = titleMatch ? decodeHtml(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';
      const parts = [];
      const segRe = /<span[^>]*class="transcript-segment[^"]*"[^>]*>([^<]*)<\/span>/g;
      let m;
      while ((m = segRe.exec(htmlText)) !== null) {
        const t = decodeHtml(m[1]).replace(/\s+/g, ' ').trim();
        if (t) parts.push(t);
      }
      const transcript = parts.join(' ');
      if (!transcript) {
        return sendJson(res, 404, { error: 'Is video ka transcript nahi mila — video me captions nahi honge ya video private hai.' });
      }
      return sendJson(res, 200, { videoId, title, transcript, chars: transcript.length });
    }

    // GET /meta?v=VIDEO_ID (alias: /video) — video ka public metadata, bina paid YouTube API key ke.
    // Tareeka wahi jo yt-dlp --dump-json use karta hai: InnerTube player endpoint (koi key nahi
    // chahiye, ye YouTube ka apna public client hai). yt-dlp binary Render pe install ho to bhi
    // yahi data milta — isliye binary ki zaroorat nahi, plain Node hi kaafi hai. Title/description/
    // tags/views/category aate hain. Restricted video (LOGIN_REQUIRED) par videoDetails nahi milta —
    // tab oEmbed se sirf title + channel lete hain, baaki fields null rehte hain (fake value kabhi
    // nahi bharte). Dono raste fail hon to saaf error milta hai.
    if (req.method === 'GET' && (req.url.startsWith('/meta') || req.url.startsWith('/video'))) {
      const u = new URL(req.url, 'http://localhost');
      const videoId = String(u.searchParams.get('v') || '').trim();
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        return sendJson(res, 400, { error: 'Sahi YouTube video ID do — 11 character, jaise Uc1x8gsN9WY.' });
      }
      const out = {
        videoId,
        title: null, channel: null, description: null, tags: null, category: null,
        viewCount: null, lengthSeconds: null, publishDate: null,
        thumbnail: 'https://i.ytimg.com/vi/' + videoId + '/maxresdefault.jpg',
        thumbHq: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg',
        playable: null, missing: [],
      };
      try {
        const r = await fetch('https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          },
          body: JSON.stringify({
            context: { client: { clientName: 'WEB', clientVersion: '2.20240111.09.00', hl: 'en', gl: 'US' } },
            videoId,
          }),
        });
        if (r.ok) {
          const j = await r.json();
          out.playable = (j.playabilityStatus || {}).status || null;
          const vd = j.videoDetails || {};
          if (vd.title) out.title = vd.title;
          if (vd.author) out.channel = vd.author;
          if (vd.shortDescription) out.description = vd.shortDescription;
          if (Array.isArray(vd.keywords) && vd.keywords.length) out.tags = vd.keywords;
          if (vd.viewCount) out.viewCount = Number(vd.viewCount);
          if (vd.lengthSeconds) out.lengthSeconds = Number(vd.lengthSeconds);
          const mf = (j.microformat && j.microformat.playerMicroformatRenderer) || {};
          if (mf.category) out.category = mf.category;
          if (mf.publishDate) out.publishDate = mf.publishDate;
        }
      } catch (e) { /* neeche oEmbed fallback */ }
      // Title abhi bhi nahi mila (restricted video) — oEmbed se title + channel lo.
      if (!out.title) {
        try {
          const o = await fetch('https://www.youtube.com/oembed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId) + '&format=json');
          if (o.ok) {
            const oj = await o.json();
            if (oj.title) out.title = oj.title;
            if (oj.author_name) out.channel = String(oj.author_name).trim();
          }
        } catch (e) {}
      }
      if (!out.title) {
        return sendJson(res, 502, { error: 'Is video ka title bhi nahi mila — video private/delete ho sakti hai ya YouTube ne abhi block kar diya. Thodi der baad phir try karo.' });
      }
      ['description', 'tags', 'category', 'viewCount', 'lengthSeconds', 'publishDate'].forEach((k) => {
        if (out[k] === null || out[k] === undefined) out.missing.push(k);
      });
      return sendJson(res, 200, out);
    }

    // POST /clone — Original video ka CLONE version banao (Gemini free, cloud se).
    // Body: { title, description, transcript, tags }.
    // Key sirf Render env var GEMINI_API_KEY se (Moni ki apni free Gemini key) — code me kabhi nahi.
    // ChatGPT API paid hai isliye rewrite ChatGPT se nahi hota.
    if (req.method === 'POST' && req.url === '/clone') {
      const body = await readBody(req);
      const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
      if (!geminiKey) {
        return sendJson(res, 400, { error: 'Gemini key cloud me nahi hai — Render me GEMINI_API_KEY env var dalo (apni free Gemini key), phir clone banega.' });
      }
      const title = String(body.title || '').trim();
      const description = String(body.description || '').trim();
      const transcript = String(body.transcript || '').trim();
      const tags = Array.isArray(body.tags) ? body.tags.filter(Boolean).slice(0, 20) : [];
      if (!title && !transcript) {
        return sendJson(res, 400, { error: 'Clone ke liye title ya transcript to do.' });
      }
      const prompt = 'Tum ek YouTube creator ke assistant ho. Neeche ek ORIGINAL video ka data hai. ' +
        'Uska CLONE version banao — same matlab, alag words. Moni ki voice me, Hinglish me, simple aur natural.\n\n' +
        'ORIGINAL TITLE: ' + (title || '(nahi mila)') + '\n' +
        'ORIGINAL DESCRIPTION: ' + (description || '(nahi mili)').slice(0, 2000) + '\n' +
        'ORIGINAL TAGS: ' + (tags.length ? tags.join(', ') : '(nahi mile)') + '\n' +
        'ORIGINAL TRANSCRIPT (pehle 6000 characters): ' + (transcript || '(nahi mila — script clone mat banao, script field me null do)').slice(0, 6000) + '\n\n' +
        'RULES:\n' +
        '- Naya title: same matlab, alag words, catchy, 60 characters se kam.\n' +
        '- Nayi description: same points, rewrite, Hinglish, 3-4 short lines.\n' +
        '- Thumbnail prompt: same composition jaisa title batata hai, alag colors aur alag bold text, English me, detailed (character, expression, background, bold text, 9:16 ya 16:9, high contrast, no extra text).\n' +
        '- Script: sirf tab rewrite karo jab transcript mila ho — same points, same order, Hinglish, ek line = ek point. Transcript nahi mila ho to script field me null do, khaali ya fake script mat likho.\n' +
        '- Tags: 8-10 naye tags, same topic.\n' +
        'Sirf JSON do, kuch aur nahi, is format me: {"title": "...", "description": "...", "thumbnailPrompt": "...", "script": "... ya null", "tags": ["...", "..."]}\n';
      const gr = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=' + encodeURIComponent(geminiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
      });
      if (!gr.ok) {
        const errText = await gr.text().catch(() => '');
        return sendJson(res, 502, { error: 'Gemini se clone nahi bana (HTTP ' + gr.status + '). Key galat ho sakti hai ya free quota khatam.', detail: errText.slice(0, 200) });
      }
      const gj = await gr.json();
      const parts = ((((gj.candidates || [])[0] || {}).content || {}).parts) || [];
      const outText = parts.map((x) => x.text || '').join('');
      const m = outText.match(/\{[\s\S]*\}/);
      if (!m) {
        return sendJson(res, 502, { error: 'Gemini ne sahi JSON nahi diya. Phir try karo.' });
      }
      let clone;
      try { clone = JSON.parse(m[0]); } catch (e) {
        return sendJson(res, 502, { error: 'Gemini ka JSON samajh nahi aaya. Phir try karo.' });
      }
      return sendJson(res, 200, {
        title: clone.title || null,
        description: clone.description || null,
        thumbnailPrompt: clone.thumbnailPrompt || null,
        script: clone.script || null,
        tags: Array.isArray(clone.tags) ? clone.tags : [],
      });
    }

    // POST /images — Ghibli-style images GEMINI se (Nano Banana, fast + free tier).
    // Flow ka API nahi hai aur wo slow hai (2 min/image, 50 credits/day) — isliye
    // images ab Gemini se banengi, Flow sirf backup hai.
    // Body: { prompts: ["prompt 1", ...], ratio: "16:9 widescreen" | "9:16 vertical" }.
    // Model: gemini-2.5-flash-image — generateContent, responseModalities IMAGE,
    // wapas base64 data URI milta hai (Render free pe file save karke URL dena
    // reliable nahi — server 15 min idle ke baad sota hai aur disk ephemeral hai).
    // Key sirf Render env var GEMINI_API_KEY se — code me kabhi nahi.
    // Ek prompt = ek image, ek ke baad ek (sequential) — parallel flood se free
    // quota (15 req/min) turant khatam ho jata. 429/quota aaye to ruk jao, retry
    // loop kabhi mat lagao. Fail hone par fake image kabhi mat banao.
    if (req.method === 'POST' && req.url === '/images') {
      const body = await readBody(req);
      const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
      if (!geminiKey) {
        return sendJson(res, 400, { error: 'Gemini key cloud me nahi hai — Render me GEMINI_API_KEY env var dalo (apni free Gemini key), phir images banengi.' });
      }
      const prompts = Array.isArray(body.prompts) ? body.prompts.map((p) => String(p || '').trim()).filter(Boolean) : [];
      if (!prompts.length) {
        return sendJson(res, 400, { error: 'Pehle prompts do — khaali list se image nahi banegi.' });
      }
      if (prompts.length > 12) {
        return sendJson(res, 400, { error: 'Ek baar me 12 images se zyada mat mango — free quota bachane ke liye 12 ki limit hai. Baaki prompts agle round me bhejo.' });
      }
      const ratio = body.ratio === '9:16 vertical' ? '9:16 vertical' : '16:9 widescreen';
      // Scene order PAKKA: prompts jis order me mile, results usi order me —
      // har entry me index (0-based, = line number - 1), prompt aur status.
      // Beech ki image fail ho to uska slot khaali rehta hai (status failed),
      // baaki ki order kabhi nahi bigadti. 429 par baaki slots 'skipped' hote hain.
      const results = [];
      let stopped = '';
      for (let i = 0; i < prompts.length; i++) {
        const gr = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=' + encodeURIComponent(geminiKey), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompts[i] + ' ' + ratio + ' composition.' }] }],
            generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
          }),
        });
        if (gr.status === 429) {
          stopped = 'Gemini free limit khatam ho gayi — thodi der baad try karo. Ab tak ki images mil gayi hain, baaki baad me banao.';
          for (let j = i; j < prompts.length; j++) {
            results.push({ index: j, n: j + 1, prompt: prompts[j], image: null, status: 'skipped', ok: false, error: stopped });
          }
          break;
        }
        if (!gr.ok) {
          const errText = await gr.text().catch(() => '');
          results.push({ index: i, n: i + 1, prompt: prompts[i], image: null, status: 'failed', ok: false, error: 'Scene ' + (i + 1) + ' nahi bani (HTTP ' + gr.status + '). ' + errText.slice(0, 150) });
          continue;
        }
        const gj = await gr.json().catch(() => null);
        const parts = ((((gj || {}).candidates || [])[0] || {}).content || {}).parts || [];
        let image = null;
        for (const part of parts) {
          if (part.inlineData && part.inlineData.data) {
            image = 'data:' + (part.inlineData.mimeType || 'image/png') + ';base64,' + part.inlineData.data;
            break;
          }
        }
        if (image) {
          results.push({ index: i, n: i + 1, prompt: prompts[i], image, status: 'ok', ok: true, error: null });
        } else {
          results.push({ index: i, n: i + 1, prompt: prompts[i], image: null, status: 'failed', ok: false, error: 'Scene ' + (i + 1) + ': Gemini ne image nahi di (sirf text aaya). Prompt badal kar phir try karo.' });
        }
      }
      const done = results.filter((r) => r.ok).length;
      return sendJson(res, 200, { model: 'gemini-2.5-flash-image', done, total: prompts.length, stopped: stopped || null, results });
    }

    if (req.method === 'POST' && req.url === '/prompts') {
      const body = await readBody(req);
      const lines = splitLines(body.script || '');
      if (!lines.length) return sendJson(res, 400, { error: 'Pehle script do — khaali script se prompt nahi banega.' });
      const character = String(body.character || '').trim() ||
        'same locked character in every scene — character upar wale box me likho taaki har scene me wahi dikhe';
      const ratio = body.ratio === '9:16 vertical' ? '9:16 vertical' : '16:9 widescreen';
      const prompts = lines.map((line, i) => ({
        n: i + 1,
        line,
        prompt: makePrompt(line, character, ratio, i + 1),
      }));
      return sendJson(res, 200, { count: prompts.length, prompts });
    }

    if (req.method === 'POST' && req.url === '/tts') {
      const body = await readBody(req);
      const text = String(body.text || '').trim();
      const voiceId = String(body.voiceId || '').trim();
      // Keys: request me keys array bhi le sakte ho (Popu ke 10 keys rotation),
      // ya ek apiKey, ya env var ELEVENLABS_API_KEY. Pehli WORKING key use hoti hai —
      // ek key fail/credit-khatam ho to agli try hoti hai. Key kabhi log ya save mat karo.
      const keys = [];
      if (Array.isArray(body.keys)) {
        body.keys.forEach((k) => { const s = String(k || '').trim(); if (s) keys.push(s); });
      }
      if (body.apiKey) { const s = String(body.apiKey).trim(); if (s && !keys.includes(s)) keys.push(s); }
      if (process.env.ELEVENLABS_API_KEY) { const s = String(process.env.ELEVENLABS_API_KEY).trim(); if (s && !keys.includes(s)) keys.push(s); }
      if (!text) return sendJson(res, 400, { error: 'Pehle text do.' });
      if (!voiceId) return sendJson(res, 400, { error: 'Pehle Voice ID do.' });
      if (!keys.length) return sendJson(res, 400, { error: 'API key nahi mili — Popu Settings me key dalo ya Render me ELEVENLABS_API_KEY env var dalo.' });

      let lastStatus = 0;
      let lastErr = '';
      for (let i = 0; i < keys.length; i++) {
        const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voiceId), {
          method: 'POST',
          headers: {
            Accept: 'audio/mpeg',
            'Content-Type': 'application/json',
            'xi-api-key': keys[i],
          },
          body: JSON.stringify({
            text: text.slice(0, 5000),
            model_id: 'eleven_multilingual_v2',
            voice_settings: { stability: 0.5, similarity_boost: 0.75 },
          }),
        });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Access-Control-Allow-Origin': '*', 'X-Popu-Key-Used': String(i + 1) });
          return res.end(buf);
        }
        lastStatus = r.status;
        lastErr = await r.text().catch(() => '');
        // 401/402/429 = key/credit problem — agli key try karo. Baaki error par bhi agli key try karo.
      }
      return sendJson(res, lastStatus || 502, { error: 'ElevenLabs se voice nahi bani — ' + keys.length + ' keys try ki, koi kaam nahi aayi (aakhri HTTP ' + lastStatus + '). Key galat ho sakti hai ya credits khatam.', detail: String(lastErr).slice(0, 200) });
    }

    // GET /download/:id — project package ZIP download (Render disk ephemeral hai,
    // server soye/restart ho to link khatam — phir se package banao).
    if (req.method === 'GET' && req.url.startsWith('/download/')) {
      const id = req.url.slice('/download/'.length).split('?')[0];
      if (!/^[A-Za-z0-9_-]{8,40}$/.test(id)) return sendJson(res, 400, { error: 'Galat download id.' });
      const file = path.join(os.tmpdir(), 'popu-project-' + id + '.zip');
      try {
        const stat = await fsp.stat(file);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': stat.size, 'Content-Disposition': 'attachment; filename="popu-project.zip"', 'Access-Control-Allow-Origin': '*' });
        fs.createReadStream(file).pipe(res);
      } catch (e) {
        return sendJson(res, 404, { error: 'Package nahi mila — server so gaya/restart hua hoga, phir se package banao.' });
      }
      return;
    }

    // POST /assemble — BINA EXPORT: editable project package (ZIP), rendered MP4 NAHI.
    // Moni khud CapCut me edit karega — isliye deliverable ye ZIP hai:
    //   scene-01.png ... scene-NN.png (script order me),
    //   voice.mp3 (ElevenLabs voiceover),
    //   timings.json (har scene: {scene, image, startSec, endSec, lineText}),
    //   timings.txt (CapCut me haath se lagane ke liye),
    //   README.txt (CapCut import steps).
    // Body: { images: [{index, data (data URI) ya url}], audio: {data (data URI) ya url},
    //         scriptLines: ["line 1", ...], ratio }.
    // RULES (Moni ke): 1 line = 1 image, har image apni line ki voice timing pe —
    // audio duration ko line ki length ke hisab se baanto (barabar divide NAAHI),
    // no captions, no zoom/pan. MP4 render ABHI NAHI — baad me aayega.
    // Audio duration: ffprobe ho to exact; nahi ho to estimate (chars/13.3 per sec)
    // aur timings.json me durationEstimated: true saaf likha jayega.
    if (req.method === 'POST' && req.url === '/assemble') {
      const body = await readBody(req, 40 * 1024 * 1024);
      const images = Array.isArray(body.images) ? body.images : [];
      const lines = Array.isArray(body.scriptLines) ? body.scriptLines.map((s) => String(s || '').trim()).filter(Boolean) : [];
      if (!images.length) return sendJson(res, 400, { error: 'Pehle images banao — package ke liye scenes chahiye.' });
      if (!lines.length) return sendJson(res, 400, { error: 'Script lines do — timing unhi se banegi.' });
      const audioSpec = body.audio || {};
      if (!audioSpec.data && !audioSpec.url) {
        return sendJson(res, 400, { error: 'Pehle voiceover banao — package ke liye audio chahiye (ElevenLabs se voice banao, phir Project Package Download Karo dabao).' });
      }
      // Scenes: index order pakka (index 0 = Line 1 = Scene 1).
      const scenes = images
        .map((im, i) => ({ index: typeof im.index === 'number' ? im.index : i, data: im.data || null, url: im.url || null }))
        .sort((a, b) => a.index - b.index);
      const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'popu-asm-'));
      try {
        const audioBuf = audioSpec.data
          ? (dataUriToBuffer(audioSpec.data) || {}).buf
          : await fetchToBuffer(audioSpec.url);
        if (!audioBuf || !audioBuf.length) throw new Error('Audio khaali hai.');
        const audioFile = path.join(workDir, 'voice.mp3');
        await fsp.writeFile(audioFile, audioBuf);
        const imgBufs = [];
        for (let i = 0; i < scenes.length; i++) {
          const s = scenes[i];
          const buf = s.data ? (dataUriToBuffer(s.data) || {}).buf : await fetchToBuffer(s.url);
          if (!buf || !buf.length) throw new Error('Scene ' + (s.index + 1) + ' ki image khaali hai.');
          imgBufs.push(buf);
        }
        // Timing: audio duration ko line-length ke hisab se baanto (barabar divide nahi).
        let audioDur = 0;
        let durationEstimated = false;
        try {
          audioDur = await probeDuration(audioFile);
        } catch (e) {
          // ffprobe nahi (Render free) — estimate: Hinglish voice ~13.3 chars/sec.
          const totalChars = lines.join(' ').length;
          audioDur = Math.max(lines.length * 0.5, totalChars / 13.3);
          durationEstimated = true;
        }
        const n = Math.min(scenes.length, lines.length);
        const weights = [];
        for (let i = 0; i < n; i++) weights.push(Math.max(lines[i].length, 10));
        const wSum = weights.reduce((a, b) => a + b, 0);
        const timing = [];
        let t = 0;
        for (let i = 0; i < n; i++) {
          const dur = (i === n - 1) ? (audioDur - t) : Math.max(0.5, (weights[i] / wSum) * audioDur);
          timing.push({
            scene: i + 1,
            image: 'scene-' + String(i + 1).padStart(2, '0') + '.png',
            startSec: +t.toFixed(2),
            endSec: +(t + dur).toFixed(2),
            lineText: lines[i],
          });
          t += dur;
        }
        const timingsTxt = timing.map((x) =>
          'Scene ' + String(x.scene).padStart(2, '0') + ': ' + x.image + '  |  ' + x.startSec.toFixed(2) + 's - ' + x.endSec.toFixed(2) + 's  |  ' + x.lineText
        ).join('\n');
        const readmeTxt = 'POPU PROJECT PACKAGE — Bina Export (CapCut me edit karo)\n\n' +
          'Andar kya hai:\n' +
          '  scene-01.png ... scene-NN.png — har script line ki ek image (Line 1 = Scene 1)\n' +
          '  voice.mp3 — ElevenLabs voiceover (Viraj voice)\n' +
          '  timings.json — har scene ki timing (machine ke liye)\n' +
          '  timings.txt — har scene ki timing (haath se lagane ke liye)\n\n' +
          'CapCut me kaise lagao:\n' +
          '  1. CapCut me naya project banao, ratio ' + (body.ratio === '9:16 vertical' ? '9:16 (Reels/Shorts)' : '16:9 (YouTube)') + ' rakho.\n' +
          '  2. scene-01.png se scene-NN.png tak ORDER ME timeline pe daalo.\n' +
          '  3. Har image ko uski timing tak khincho (timings.txt dekho: Scene 01 ko 0.00s se uske endSec tak).\n' +
          '  4. Neeche audio track pe voice.mp3 lagao — 0.00s se shuru karo.\n' +
          '  5. Effects, text, music aur final cut khud karo, phir CapCut se Export karo.\n\n' +
          (durationEstimated
            ? 'NOTE: Timing ESTIMATE hai (audio duration exact nahi mili) — voice sun kar CapCut me thoda fine-tune kar lo.\n'
            : 'Timing audio ki exact duration se bani hai.\n') +
          'Ye package rendered video NAHI hai — MP4 export baad me aayega.\n';
        const zipFiles = [];
        for (let i = 0; i < n; i++) {
          zipFiles.push({ name: timing[i].image, data: imgBufs[i] });
        }
        zipFiles.push({ name: 'voice.mp3', data: audioBuf });
        zipFiles.push({ name: 'timings.json', data: Buffer.from(JSON.stringify({ audioSeconds: +audioDur.toFixed(2), durationEstimated, ratio: body.ratio || '16:9 widescreen', scenes: timing }, null, 2), 'utf8') });
        zipFiles.push({ name: 'timings.txt', data: Buffer.from(timingsTxt + '\n', 'utf8') });
        zipFiles.push({ name: 'README.txt', data: Buffer.from(readmeTxt, 'utf8') });
        const zipBuf = buildZip(zipFiles);
        const id = crypto.randomBytes(12).toString('hex');
        const outFile = path.join(os.tmpdir(), 'popu-project-' + id + '.zip');
        await fsp.writeFile(outFile, zipBuf);
        const host = req.headers.host || '';
        // Local test (localhost/127.0.0.1) pe http, warna Render jaisi deploy pe https.
        const proto = req.headers['x-forwarded-proto'] ||
          (/^(localhost|127\.0\.0\.1)/.test(host) ? 'http' : 'https');
        const packageUrl = host ? proto + '://' + host + '/download/' + id : '/download/' + id;
        return sendJson(res, 200, {
          packageUrl, timing,
          audioSeconds: +audioDur.toFixed(2),
          durationEstimated,
          scenes: timing.map((x) => x.image),
          note: 'Project package ready — BINA EXPORT. ZIP me scenes + voice.mp3 + timings.json/txt + README hai. CapCut me import karo, effects/text/music/final cut khud karo. Package link server restart pe khatam ho jayega — turant download kar lo.',
        });
      } finally {
        try { await fsp.rm(workDir, { recursive: true, force: true }); } catch (e) {}
      }
    }

    // POST /chat — Popu chat ka brain, cloud se (Gemini free).
    // Body: { message, history: [{user, bot}] } — history optional, aakhri 3-6 turns.
    // Key sirf Render env var GEMINI_API_KEY se — code me kabhi nahi.
    // App pehle /chat try karta hai; key na ho ya cloud fail ho to app offline
    // rule-based reply pe gir jata hai (koi fake reply kabhi nahi).
    if (req.method === 'POST' && req.url === '/chat') {
      const body = await readBody(req);
      const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
      if (!geminiKey) {
        return sendJson(res, 400, { error: 'Gemini key cloud me nahi hai — Render me GEMINI_API_KEY env var dalo (apni free Gemini key), phir Popu chat cloud se jawab dega.' });
      }
      const message = String(body.message || '').trim();
      if (!message) {
        return sendJson(res, 400, { error: 'Message khaali hai.' });
      }
      const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
      const histText = history.map((h) => 'User: ' + String(h.user || '') + '\nPopu: ' + String(h.bot || '')).join('\n');
      const prompt = 'Tum Popu ho — Moni ka personal video agent. Roman Hinglish me jawab do (Devanagari kabhi nahi), SHORT aur dost jaisa natural, max 100 words. Tumhara kaam: YouTube video ka script/title/description/thumbnail/clone nikalna, script se Ghibli-style image prompts banana, Gemini se images aur ElevenLabs se voiceover ke steps batana. Images, voice ya video tum khud yahan se nahi banate — uske liye Popu app ke buttons (Gemini se Images Banao, Test Voice, Project Package) use hote hain, ye saaf bata do agar puche. Koi bhi kaam karne ka daava mat karo jo tumne nahi kiya. Agar sawaal video kaam se bahar ho to short jawab do aur video wale kaam pe wapas lao.\n\n' +
        (histText ? 'PICHHLI BAATEIN:\n' + histText + '\n\n' : '') +
        'USER: ' + message + '\nPOPU:';
      const gr = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=' + encodeURIComponent(geminiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
      });
      if (!gr.ok) {
        const errText = await gr.text().catch(() => '');
        if (gr.status === 429) {
          return sendJson(res, 502, { error: 'Gemini free quota khatam ho gaya — thodi der baad phir try karo.' });
        }
        return sendJson(res, 502, { error: 'Gemini se jawab nahi mila (HTTP ' + gr.status + '). Key galat ho sakti hai ya free quota khatam.', detail: errText.slice(0, 200) });
      }
      const gj = await gr.json();
      const parts = ((((gj.candidates || [])[0] || {}).content || {}).parts) || [];
      const reply = parts.map((x) => x.text || '').join('').trim();
      if (!reply) {
        return sendJson(res, 502, { error: 'Gemini ne khaali jawab diya. Phir try karo.' });
      }
      return sendJson(res, 200, { reply });
    }

    // POST /agent — Popu ka khud ka dimag (agent loop).
    // Body: { message, sessionId?, voiceId?, keys? }.
    // Brain (Gemini) faisla karta hai, tools kaam karte hain, max 8 steps.
    // Response: { sessionId, reply, done, steps: [{n, action, think, ok, summary}], artifacts: {...} }
    // App wiring (chat -> /agent) baad me — abhi sirf cloud endpoint hai.
    if (req.method === 'POST' && req.url === '/agent') {
      const body = await readBody(req);
      const message = String(body.message || '').trim();
      if (!message) return sendJson(res, 400, { error: 'Message khaali hai.' });
      const sessionId = safeSessionId(body.sessionId) || crypto.randomBytes(8).toString('hex');
      const sess = loadAgentSession(sessionId);
      sess.lastMessage = message;
      if (String(body.voiceId || '').trim()) sess.voiceId = String(body.voiceId).trim();
      if (Array.isArray(body.keys) && body.keys.length) sess.keys = body.keys.map(String).filter(Boolean);
      if (!String(process.env.GEMINI_API_KEY || '').trim() && typeof global.__popuMockGemini !== 'function') {
        return sendJson(res, 400, { error: 'Gemini key cloud me nahi hai — Render me GEMINI_API_KEY env var dalo, phir Popu ka dimag chalega.' });
      }
      const steps = [];
      let reply = null;
      let done = false;
      let stopReason = '';
      // LIVE STEPS (Moni rule): stream=true ho to har step shuru/finish hote hi
      // SSE event bhejo — app chat me live dikhata hai. Bina stream ke purana JSON.
      const streaming = body.stream === true;
      const emit = (obj) => {
        if (!streaming) return;
        try { res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch (e) {}
      };
      if (streaming) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'Access-Control-Allow-Origin': '*' });
      }
      for (let i = 0; i < AGENT_MAX_STEPS; i++) {
        let d;
        try {
          d = await askBrain(message, sess, steps, false);
        } catch (e) {
          stopReason = brainErrorText(e);
          break;
        }
        if (d.action === 'reply') {
          reply = String((d.args && d.args.message) || '').trim() || 'Ho gaya bhai.';
          if (d.args && d.args.note) sess.memory.notes.push(String(d.args.note).slice(0, 300));
          done = true;
          break;
        }
        const t0 = Date.now();
        const stepN = steps.length + 1;
        emit({ type: 'step-start', n: stepN, action: d.action, think: String(d.think || '') });
        try {
          const out = await runAgentTool(d.action, d.args || {}, sess, body);
          steps.push({ n: stepN, action: d.action, think: String(d.think || ''), ok: true, summary: out.summary, ms: Date.now() - t0 });
          emit({ type: 'step-done', n: stepN, action: d.action, ok: true, summary: out.summary, ms: Date.now() - t0 });
        } catch (e) {
          steps.push({ n: stepN, action: d.action, think: String(d.think || ''), ok: false, summary: 'FAIL: ' + String(e.message || e).slice(0, 300), ms: Date.now() - t0 });
          emit({ type: 'step-done', n: stepN, action: d.action, ok: false, summary: 'FAIL: ' + String(e.message || e).slice(0, 300), ms: Date.now() - t0 });
        }
      }
      if (!done) {
        // 8 steps poore ya brain ruk gaya — closing reply lo (brain se), warna partial summary.
        try {
          const d = await askBrain(message, sess, steps, true);
          if (d.action === 'reply' && d.args && d.args.message) reply = String(d.args.message).trim();
        } catch (e) { /* neeche partial reply */ }
        if (!reply) reply = partialReply(sess, steps, stopReason);
      }
      sess.memory.lastJob = { message: message.slice(0, 200), steps: steps.map((s) => s.action + ':' + (s.ok ? 'ok' : 'fail')), done, at: new Date().toISOString() };
      saveAgentSession(sess);
      const a = sess.artifacts;
      const result = {
        sessionId, reply, done,
        steps,
        artifacts: {
          title: a.title || null,
          transcriptChars: a.transcript ? a.transcript.length : 0,
          cloneTitle: (a.clone && a.clone.title) || null,
          prompts: (a.prompts || []).length,
          imagesDone: (a.images || []).filter((x) => x.ok).length,
          imagesTotal: (a.images || []).length,
          voiceReady: !!a.voice,
          packageUrl: a.packageUrl || null,
        },
      };
      if (streaming) { emit(Object.assign({ type: 'done' }, result)); return res.end(); }
      return sendJson(res, 200, result);
    }

    return sendJson(res, 404, { error: 'Rasta nahi mila. GET / , GET /transcript?v=VIDEO_ID, GET /meta?v=VIDEO_ID, POST /clone, POST /prompts, POST /images, POST /assemble, POST /tts, POST /chat, POST /agent' });
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch (e2) {} return; }
    return sendJson(res, 500, { error: 'Server error: ' + String(e.message || e) });
  }
});

server.on('listening', () => { LISTEN_PORT = server.address().port; });

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('Popu cloud chal raha hai, port ' + PORT);
  });
} else {
  // Tests ke liye: require('.../server.js') se server + helpers milte hain,
  // listen test khud karta hai (ephemeral port).
  module.exports = { server, geminiText, agentSessions };
}
