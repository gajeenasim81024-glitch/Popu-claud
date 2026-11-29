# Popu Cloud — free, no card

Popu ka cloud computer. Ye server script se Ghibli prompts banata hai aur ElevenLabs se voice banata hai. Phone wala Popu app isse baat kar sakta hai.

## Ye server kya karta hai

- `GET /` — "Popu cloud chal raha hai"
- `GET /transcript?v=VIDEO_ID` — YouTube video ka transcript direct milega `{title, transcript}` — Popu app isse link paste karte hi script nikal leta hai
- `GET /meta?v=VIDEO_ID` — video ka public metadata milega: title, channel, description, tags, category, views, length, thumbnail — bina paid YouTube API key ke (yt-dlp `--dump-json` wala free tareeka: InnerTube player endpoint, binary ki zaroorat nahi; na mile to oEmbed fallback). Jo field na mile wo `null` milega aur `missing` list me naam hoga — fake value kabhi nahi bhari jati. (Purana naam `/video` bhi chalta hai.)
- `POST /clone` — `{title, description, transcript, tags}` bhejo, Gemini free se CLONE version milega: naya title, nayi description, naya thumbnail prompt, script rewrite, naye tags. Iske liye Render me `GEMINI_API_KEY` env var chahiye (tumhari free Gemini key)
- `POST /prompts` — `{script, character, ratio}` bhejo, har line ka Ghibli prompt milega
- `POST /images` — `{prompts: ["prompt 1", ...], ratio}` bhejo, Gemini (Nano Banana, model `gemini-2.5-flash-image`) se har prompt ki ek image milegi — base64 data URI, ek ke baad ek. Ek baar me 12 images ki limit hai (free quota bachane ke liye). Iske liye Render me `GEMINI_API_KEY` env var chahiye. 429 aaye to matlab free limit khatam — thodi der baad try karo, retry loop nahi hai.
- `POST /chat` — Popu chat ka brain, cloud se: `{message, history: [{user, bot}]}` bhejo, Gemini free se Hinglish jawab milega `{reply}`. Aam baat-cheet ke liye — YouTube link, prompts, images, assemble jaise tool wale kaam app offline hi karta hai (unhe local UI actions chahiye). Iske liye Render me `GEMINI_API_KEY` env var chahiye. Key na ho to saaf 400 "Gemini key cloud me nahi hai" — app phir offline rule-based reply deta hai, fake jawab nahi.
- `POST /agent` — **Popu ka khud ka dimag (agent loop)** — `{message, sessionId?, voiceId?, keys?}` bhejo. Brain (Gemini, model `gemini-3.5-flash-lite`) message padh kar khud faisla karta hai ki kaunsa tool chalana hai, phir tool ka result dekh kar agla faisla leta hai — max 8 steps. Tools: `getTranscript`, `getMeta`, `makeClone`, `makePrompts`, `genImages`, `makeVoice`, `assemblePackage`, `saveNote`, `reply`. Wapas milta hai `{sessionId, reply, done, steps: [{n, action, think, ok, summary}], artifacts: {title, transcriptChars, cloneTitle, prompts, imagesDone, imagesTotal, voiceReady, packageUrl}}` — app isse live dikha sakta hai ("transcript nikal raha hai → clone bana raha hai..."). Memory: har session ki yaad `/tmp/popu-sessions/<sessionId>.json` me save hoti hai (Moni ke rules + notes + last job) — brain ko har baar rules batane ki zaroorat nahi. Keys aur images/voice kabhi disk pe save nahi hote (sirf memory me). Tool fail ho to brain ko bataya jata hai aur user ko saaf wajah milti hai ("transcript nahi mila"); 429/quota aaye to ruk jao, retry loop nahi; 8 steps me kaam adhura rahe to partial result + kya baki hai, saaf bataya jata hai. Iske liye Render me `GEMINI_API_KEY` env var chahiye (bina key ke saaf 400). **App wiring (chat → /agent) v14 me hai.** Live steps ke liye `{stream: true}` bhejo — server har step pe SSE event bhejta hai (`step-start` / `step-done` / `done`), app chat me live dikhata hai (sirf real steps, fake progress kabhi nahi). **Moni ke rules:** link mile to PURA KAAM khud karo (transcript → clone → images → voice → package); koi step fail ho to chhupao mat, skip mat karo, fake result mat do — wajah reply me saaf Hinglish me batao.
- `POST /tts` — `{text, voiceId, apiKey}` bhejo, ElevenLabs se audio (mp3) milega. Key kabhi log ya save nahi hoti.
- `POST /assemble` — **BINA EXPORT**: `{images: [{index, data}], audio: {data}, scriptLines: [...], ratio}` bhejo, ek ZIP project package milega (rendered MP4 NAHI): scene-01.png...scene-NN.png (script order me), voice.mp3, timings.json `{scene, image, startSec, endSec, lineText}`, timings.txt, README.txt (CapCut import steps). 1 line = 1 image, har image apni line ki voice timing pe (audio duration line-length ke hisab se, barabar divide nahi), no captions, no zoom/pan. Wapas: `{packageUrl, timing}`. Audio na ho to saaf 400 "pehle voiceover banao". MP4 export baad me aayega, abhi nahi.
- `GET /download/:id` — project package ZIP download karo (server restart pe link khatam).

## Render pe free me kaise lagayein (koi card nahi chahiye)

1. Apna code GitHub pe dalo — ye `popu-cloud` folder ek naya repo banao aur upload karo.
2. [Render.com](https://render.com) pe free account banao — GitHub ya Google se sign in karo, card nahi mangta.
3. Render dashboard me **New +** dabao, phir **Web Service** chuno.
4. Apna `popu-cloud` wala GitHub repo connect karo.
5. Name: `popu-cloud`, Runtime: `Node`, Build Command: `npm install`, Start Command: `node server.js` — ye sab `render.yaml` me pehle se likha hai, Render khud bhar dega.
6. **Environment Variables** me jao, do variable dalo (chat me kisi ko mat bhejo, sirf yahan dalo):
   - Key: `ELEVENLABS_API_KEY` — Value: tumhari ElevenLabs ki API key (voice ke liye)
   - Key: `GEMINI_API_KEY` — Value: tumhari free Gemini key (clone/rewrite + chat brain + images ke liye — Xtreem me jo key use hoti hai wahi). Ye na dalo to clone, chat aur images nahi banenge, baaki sab chalega.
7. **Deploy** dabao. 2–3 minute me link milega, jaise `https://popu-cloud.onrender.com`

Deploy karne ke baad `https://popu-cloud.onrender.com/` kholo — "Popu cloud chal raha hai" dikhna chahiye. Phir wo URL Popu app ke Settings me **Popu Cloud URL** wale box me dalo — tabhi Popu ko direct script, metadata aur clone milega.

## Har endpoint ka test (deploy ke baad, URL apni wali dalo)

```bash
# Server chal raha hai?
curl https://popu-cloud.onrender.com/
# Transcript (script)
curl "https://popu-cloud.onrender.com/transcript?v=Uc1x8gsN9WY"
# Metadata — title, description, tags, views, thumbnail
curl "https://popu-cloud.onrender.com/meta?v=Uc1x8gsN9WY"
# Clone — Gemini se naya title/description/thumbnail prompt/script rewrite
curl -X POST https://popu-cloud.onrender.com/clone \
  -H "Content-Type: application/json" \
  -d '{"title":"Test title","description":"Test description","transcript":"Pehli line. Dusri line.","tags":["test"]}'
# Chat — cloud brain (Gemini free). Key na ho to saaf 400 aayega.
curl -X POST https://popu-cloud.onrender.com/chat \
  -H "Content-Type: application/json" \
  -d '{"message":"Namaste, tum kaun ho?","history":[]}'
# AGENT — Popu ka khud ka dimag (brain + tools loop, max 8 steps).
# Simple sawal — brain seedha reply dega, koi tool nahi:
curl -X POST https://popu-cloud.onrender.com/agent \
  -H "Content-Type: application/json" \
  -d '{"message":"Namaste, tum kaun ho?","sessionId":"moni-1"}'
# YouTube link clone job — brain khud decide karega: transcript -> meta ->
# clone -> reply. Steps list me har step dikhega.
curl -X POST https://popu-cloud.onrender.com/agent \
  -H "Content-Type: application/json" \
  -d '{"message":"https://www.youtube.com/watch?v=Uc1x8gsN9WY iska clone banao","sessionId":"moni-1"}'
# Poora package job — brain transcript/meta/clone/prompts/images/voice/
# package khud chalata hai (voice ke liye voiceId + keys do):
curl -X POST https://popu-cloud.onrender.com/agent \
  -H "Content-Type: application/json" \
  -d '{"message":"https://youtu.be/Uc1x8gsN9WY iska poora video package banao","sessionId":"moni-1","voiceId":"VIRAJ_VOICE_ID","keys":["KEY1","KEY2"]}'
# Ghibli prompts
curl -X POST https://popu-cloud.onrender.com/prompts \
  -H "Content-Type: application/json" \
  -d '{"script":"Ek dukaan par bheed hai.","character":"30 saal ka vendor","ratio":"9:16 vertical"}'
# Images — Gemini (Nano Banana) se, scene order pakka (index 0 = Line 1 = Scene 1)
curl -X POST https://popu-cloud.onrender.com/images \
  -H "Content-Type: application/json" \
  -d '{"prompts":["Ghibli-style animated scene, bright daylight, vendor opening his shop","Ghibli-style animated scene, customers smiling at a biryani shop"],"ratio":"9:16 vertical"}'
# Voice — keys array se rotation (pehli working key chalegi)
curl -X POST https://popu-cloud.onrender.com/tts \
  -H "Content-Type: application/json" \
  -d '{"text":"Namaste, main Popu hoon.","voiceId":"VIRAJ_VOICE_ID","keys":["KEY1","KEY2"]}' \
  --output test-voice.mp3
# Assemble — BINA EXPORT project package ZIP (images + audio + script lines).
# Audio data URI ki jagah apni voice mp3 ka base64 dalo; response me packageUrl
# (ZIP download link) + timing sheet milegi. MP4 render nahi hota.
curl -X POST https://popu-cloud.onrender.com/assemble \
  -H "Content-Type: application/json" \
  -d '{"images":[{"index":0,"data":"data:image/png;base64,...."},{"index":1,"data":"data:image/png;base64,...."}],"audio":{"data":"data:audio/mpeg;base64,...."},"scriptLines":["Pehli line.","Dusri line."],"ratio":"9:16 vertical"}'
```

Agar `clone` ya `chat` me error aaye "Gemini key cloud me nahi hai" to Render ke Environment Variables me `GEMINI_API_KEY` dalo aur redeploy karo. Agar `meta` me kuch fields `null` hon to video restricted hai — `missing` list me naam dikhega, fake value nahi bhari jati.

## Bina export — project package hi deliverable hai

`/assemble` rendered MP4 **nahi** banata — ZIP project package deta hai (scenes + voice.mp3 + timings.json/txt + README). Moni khud CapCut me edit karega (effects, text, music, final cut). Isliye assemble ko ffmpeg ki zaroorat nahi hai. Audio duration ke liye ffprobe ho to exact timing, nahi ho to estimate (timings.json me `durationEstimated: true` saaf likha jayega). MP4 export baad me aayega, abhi nahi.

## Sachhi limits (free plan)

- Render free 15 minute idle ke baad so jaata hai. Pehli request aane par uthne me lagbhag 1 minute lagta hai.
- Free me 750 hours/month milte hain — ek service ke liye kaafi hai.
- Images ab Gemini (`gemini-2.5-flash-image`, Nano Banana) se banengi — fast aur free tier. Scene order pakka hai: prompt index 0 = Line 1 = Scene 1, fail hone par uska slot khaali rehta hai. Flow AI sirf backup hai (uska API nahi hai, slow hai — 2 min/image, 50 credits/day).
- API key kabhi code me mat dalo. Sirf Render ke Environment Variables me dalo.
