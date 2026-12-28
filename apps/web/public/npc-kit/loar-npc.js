/**
 * LOAR NPC for web games. Talks to your relay (loar-npc-relay.mjs), plays the
 * character's voice, and tells you how open the mouth is each frame.
 *
 *   const npc = new LoarNpc({ relay: 'https://my-game.example/npc', characterId: 'ent_a' });
 *   const { reply, mood, action, suggestions, trust } = await npc.say('Who are you?');
 *
 * In your render loop, after the animation mixer has run:
 *
 *   mouth(npc.mouth());          // const mouth = mouthOf(model)
 *
 * No dependencies. Works with three.js, Babylon, PlayCanvas or plain canvas.
 */
export class LoarNpc {
  /**
   * @param {object} options
   * @param {string} options.relay where the relay is mounted
   * @param {string} [options.characterId] default: the relay's first character
   * @param {AudioContext} [options.audioContext] share your game's
   * @param {AudioNode} [options.output] play through this, e.g. a PannerNode at the character
   * @param {boolean} [options.deviceVoice] use the player's device voice when there is no audio; default true
   * @param {string} [options.language] language the character speaks, e.g. 'fr'
   * @param {Record<string, string>} [options.headers] e.g. your player's login token
   */
  constructor({
    relay,
    characterId,
    audioContext,
    output,
    deviceVoice = true,
    language,
    headers = {},
  }) {
    this.relay = relay.replace(/\/+$/, '');
    this.characterId = characterId;
    this.deviceVoice = deviceVoice;
    this.headers = headers;
    this.language = language;
    this.history = [];
    this.thinking = false;
    this._ctx = audioContext ?? null;
    this._output = output ?? null;
    this._turn = 0;
    this._utterance = null;
    this._finish = null;
    this._cancel = null;
    this._noRecognition = false;
  }

  /** Browsers only allow sound after a click or key press: call this from one. */
  unlock() {
    this._ctx ??= new AudioContext();
    if (this._ctx.state === 'suspended') void this._ctx.resume();
  }

  /** Name, model and animation URLs of the character. */
  async load() {
    const query = this.characterId ? `?id=${encodeURIComponent(this.characterId)}` : '';
    const res = await fetch(`${this.relay}/character${query}`, { headers: this.headers });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'No character');
    return res.json();
  }

  /**
   * Say something to the character. Resolves with the reply as its voice
   * starts, or null if `stop` or a newer line came first.
   */
  say(message) {
    return this._talk(message);
  }

  /** Have the character speak first, when the player walks up. Same answer as `say`. */
  greet() {
    return this._talk(null);
  }

  async _talk(message) {
    this.unlock();
    this.stop();
    const turn = this._turn;
    this.thinking = true;
    try {
      const res = await fetch(`${this.relay}/talk`, {
        method: 'POST',
        headers: { ...this.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: this.characterId,
          ...(message === null ? { greet: true } : { message }),
          history: this.history,
          language: this.language,
          timings: true,
        }),
      });
      const line = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(line.error ?? 'No answer');
      if (turn !== this._turn) return null;
      this.history = [
        ...this.history,
        ...(message === null ? [] : [{ who: 'visitor', text: message }]),
        { who: 'character', text: line.reply },
      ].slice(-20);
      await this._speak(line, turn);
      const { reply, mood, action = null, suggestions = [], trust = null, quest = null } = line;
      return { reply, mood, action, suggestions, trust, quest };
    } finally {
      if (turn === this._turn) this.thinking = false;
    }
  }

  /**
   * Hear the player through the microphone and resolve with what they said, or
   * null if nothing was. Call it from a click or key press. It ends by itself
   * when they stop talking; `doneListening()` ends it sooner.
   *
   * Uses the browser's own speech recognition where that works (free; Chrome
   * sends the sound to Google). Elsewhere, as in Firefox and Brave, or with a
   * chosen microphone, it records and has your relay write it down.
   *
   * @param {object} [options]
   * @param {string} [options.deviceId] a microphone from `microphones()`; default: the system's
   */
  async listen({ deviceId } = {}) {
    this.unlock();
    this.stop();
    const turn = this._turn;
    const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
    // Brave has it but blocks the service behind it.
    if (Recognition && !deviceId && !this._noRecognition && !('brave' in navigator)) {
      const { text, error } = await this._recognize(Recognition);
      if (turn !== this._turn) return null;
      if (!error) return text;
      if (error !== 'network' && error !== 'service-not-allowed') {
        throw new Error(`The microphone didn't work: ${error}`);
      }
      this._noRecognition = true;
    }
    return this._record(deviceId, turn);
  }

  /** The player finished talking. */
  doneListening() {
    this._finish?.();
  }

  /** `[{ deviceId, label }]`. Browsers hide them until the player has allowed the microphone once. */
  async microphones() {
    const devices = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
    return devices
      .filter((d) => d.kind === 'audioinput' && d.label)
      .filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')
      .map(({ deviceId, label }) => ({ deviceId, label }));
  }

  _recognize(Recognition) {
    return new Promise((resolve) => {
      const recognition = new Recognition();
      if (this.language && /^[a-z]{2,3}(-|$)/i.test(this.language))
        recognition.lang = this.language;
      let text = null;
      let error = null;
      recognition.onresult = (e) => (text = e.results[0][0].transcript.trim() || null);
      recognition.onerror = (e) => {
        if (e.error !== 'no-speech' && e.error !== 'aborted') error = e.error;
      };
      recognition.onend = () => {
        this._finish = this._cancel = null;
        resolve({ text, error });
      };
      this._finish = () => recognition.stop();
      this._cancel = () => recognition.abort();
      recognition.start();
    });
  }

  async _record(deviceId, turn) {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error("This browser can't listen");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // `ideal`: if it was unplugged, the default is used instead.
        deviceId: deviceId ? { ideal: deviceId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const release = () => stream.getTracks().forEach((t) => t.stop());
    if (turn !== this._turn) {
      release();
      return null;
    }
    let blob;
    let stopWatching = () => {};
    try {
      const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const recorder = new MediaRecorder(stream, {
        mimeType: types.find((t) => MediaRecorder.isTypeSupported(t)),
        audioBitsPerSecond: 48_000,
      });
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise((resolve) => (recorder.onstop = resolve));
      const finish = () => {
        if (recorder.state !== 'inactive') recorder.stop();
      };
      this._finish = this._cancel = finish;
      stream.getAudioTracks().forEach((t) => (t.onended = finish));
      recorder.start();
      stopWatching = this._whenQuiet(stream, finish);
      await stopped;
      blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
    } finally {
      stopWatching();
      release();
      if (turn === this._turn) this._finish = this._cancel = null;
    }
    if (turn !== this._turn || blob.size === 0) return null;

    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('The recording could not be read'));
      reader.readAsDataURL(blob);
    });
    const res = await fetch(`${this.relay}/hear`, {
      method: 'POST',
      headers: { ...this.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: url.split(',').pop(), mimeType: blob.type.split(';')[0] }),
    });
    const heard = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(heard.error ?? 'The relay could not listen');
    return turn === this._turn ? heard.text || null : null;
  }

  /** Calls `done` about a second after they stop talking, and after 45 seconds in any case. */
  _whenQuiet(stream, done) {
    const startedAt = performance.now();
    let source = null;
    let analyser = null;
    try {
      analyser = this._ctx.createAnalyser();
      analyser.fftSize = 1024;
      source = this._ctx.createMediaStreamSource(stream);
      source.connect(analyser);
    } catch {
      // Firefox can't measure a microphone with another sample rate. The player
      // then ends it with `doneListening`, or the time limit does.
      source = null;
    }
    const samples = new Float32Array(1024);
    let loudness = 0;
    let loudFor = 0;
    let loudSince = 0;
    let quietSince = null;
    const timer = setInterval(() => {
      const now = performance.now();
      if (now - startedAt > 45_000) return done();
      if (!source) return;
      analyser.getFloatTimeDomainData(samples);
      const level = Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
      loudness = Math.max(loudness * 0.99, loudness * 0.7 + level * 0.3);
      // Against how loud they talk, so it works with faint and hissing microphones.
      if (level > Math.max(0.005, loudness * 0.2)) {
        if (loudFor === 0) loudSince = now;
        loudFor += 50;
        quietSince = null;
      } else {
        quietSince ??= now;
        if (loudFor < 150) loudFor = 0;
        else if (now - quietSince > 1100) {
          // Faint, short and there before anyone could start talking: hiss, until the browser's noise filter settled.
          if (loudSince - startedAt < 150 && loudFor < 1200 && loudness < 0.05) loudFor = 0;
          else done();
        }
      }
    }, 50);
    return () => {
      clearInterval(timer);
      source?.disconnect();
    };
  }

  async _speak({ reply, audio }, turn) {
    if (audio) {
      try {
        const bytes = Uint8Array.from(atob(audio.base64), (c) => c.charCodeAt(0));
        const buffer = await this._ctx.decodeAudioData(bytes.buffer);
        if (turn !== this._turn) return;
        const source = this._ctx.createBufferSource();
        source.buffer = buffer;
        this._analyser = this._ctx.createAnalyser();
        this._analyser.fftSize = 1024;
        this._samples = new Float32Array(1024);
        source.connect(this._analyser).connect(this._output ?? this._ctx.destination);
        source.onended = () => {
          if (this._source === source) this._source = null;
        };
        this._source = source;
        this._cues = mouthCues(audio.timings);
        source.start();
        this._startedAt = this._ctx.currentTime;
        return;
      } catch (err) {
        console.warn('[loar-npc] audio could not be played:', err);
      }
    }
    if (this.deviceVoice && 'speechSynthesis' in globalThis) {
      const utterance = new SpeechSynthesisUtterance(reply);
      if (this.language && /^[a-z]{2,3}(-|$)/i.test(this.language)) utterance.lang = this.language;
      utterance.onend = utterance.onerror = () => {
        if (this._utterance === utterance) this._utterance = null;
      };
      this._utterance = utterance;
      speechSynthesis.speak(utterance);
    }
  }

  get speaking() {
    return !!this._source || !!this._utterance;
  }

  /** How open the mouth is now, 0 to 1. Call it once per frame. */
  level() {
    if (this._source) {
      this._analyser.getFloatTimeDomainData(this._samples);
      let sum = 0;
      for (const s of this._samples) sum += s * s;
      return Math.min(1, Math.sqrt(sum / this._samples.length) * 5);
    }
    // The device voice can't be measured, so make a talking rhythm.
    if (this._utterance) return 0.3 + 0.3 * Math.sin(performance.now() / 70);
    return 0;
  }

  /**
   * The shape of the mouth now, for `mouthOf`: weights of the usual face
   * morphs (`jawOpen`, `mouthPucker`, `mouthStretch`, `mouthRollLower`,
   * `mouthUpperUp`). The lips follow the words when the voice says when each is
   * spoken (ElevenLabs, Cartesia), and only the loudness otherwise.
   */
  mouth() {
    const level = this.level();
    if (!this._source || !this._cues) return { jawOpen: level };
    // The player hears it a little after it is played.
    const heard = this._ctx.currentTime - this._startedAt - (this._ctx.outputLatency || 0);
    return mouthAt(this._cues, heard, level);
  }

  stop() {
    this._turn++;
    this.thinking = false;
    this._cancel?.();
    this._finish = this._cancel = null;
    const source = this._source;
    this._source = null;
    source?.stop();
    if (this._utterance) speechSynthesis.cancel();
    this._utterance = null;
  }

  /** Forget the conversation. */
  reset() {
    this.stop();
    this.history = [];
  }
}

const SHAPES = {
  closed: { jawOpen: 0 },
  teeth: { jawOpen: 0.2, mouthStretch: 0.5, mouthUpperUp: 0.3 },
  half: { jawOpen: 0.42, mouthStretch: 0.3, mouthUpperUp: 0.25 },
  open: { jawOpen: 0.8, mouthUpperUp: 0.3 },
  round: { jawOpen: 0.45, mouthPucker: 0.5 },
  pucker: { jawOpen: 0.25, mouthPucker: 1 },
  bite: { jawOpen: 0.14, mouthRollLower: 0.9, mouthUpperUp: 0.7 },
};
/** Spelling to mouth shape, longest first, with how long each lasts next to the others. */
const SPELLING = [
  [/^(sh|ch|qu|wh)/, 'pucker', 1],
  [/^(oo|ou|ow|ew)/, 'pucker', 2],
  [/^(ee|ea|ie|ei|ey)/, 'teeth', 2],
  [/^(oa|aw|au|or)/, 'round', 2],
  [/^(ai|ay)/, 'half', 2],
  [/^(ph)/, 'bite', 1],
  [/^(th|ck|ng|gh)/, 'teeth', 1],
  [/^[mbp]/, 'closed', 1],
  [/^[fv]/, 'bite', 1],
  [/^[wuj]/, 'pucker', 1.2],
  [/^[or]/, 'round', 1.4],
  [/^a/, 'open', 1.8],
  [/^e/, 'half', 1.4],
  [/^[iy]/, 'teeth', 1.4],
  [/^[a-z]/, 'teeth', 0.9],
  // Digits and other scripts: open and close, without a guess at the sound.
  [/^[\p{L}\p{N}]/u, 'half', 1.4],
];

/**
 * `[start, end, shape]` for each sound, from `[{ word, start, end }]`. The
 * voice only says when a word starts and ends, so its letters share that time.
 * Null when there are no timings.
 */
export function mouthCues(timings) {
  if (!Array.isArray(timings) || timings.length === 0) return null;
  const cues = [];
  for (const { word, start, end } of timings) {
    // Accents don't change the lips much: é is an e.
    let rest = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const sounds = [];
    while (rest) {
      const found = SPELLING.find(([pattern]) => pattern.test(rest));
      if (found) sounds.push(found);
      rest = rest.slice(found ? rest.match(found[0])[0].length : 1);
    }
    const total = sounds.reduce((sum, [, , length]) => sum + length, 0);
    let at = start;
    for (const [, shape, length] of sounds) {
      const until = at + ((end - start) * length) / total;
      cues.push([at, until, shape]);
      at = until;
    }
  }
  return cues.length > 0 ? cues : null;
}

/** Morph weights at `time` seconds. Each sound blends into the next, a little ahead of the voice, as real lips are. */
export function mouthAt(cues, time, level = 0.5) {
  const now = time + 0.04;
  const reach = 0.045;
  const out = { jawOpen: 0 };
  let shut = 0;
  for (const [start, end, shape] of cues) {
    const overlap = Math.min(end, now + reach) - Math.max(start, now - reach);
    if (overlap <= 0) continue;
    // Lips really meet for m, b and p, however short.
    if (shape === 'closed') {
      const away = Math.max(0, start - now, now - end);
      shut = Math.max(shut, 1 - away / reach);
    }
    for (const [name, weight] of Object.entries(SHAPES[shape])) {
      out[name] = (out[name] ?? 0) + (weight * overlap) / (reach * 2);
    }
  }
  out.jawOpen *= 0.65 + 0.45 * level;
  for (const name in out) out[name] *= 1 - shut;
  return out;
}

const MOUTH_MORPH = /^(jawopen|mouthopen|mouth_open|viseme_aa|aa|a)$/i;
const LIP_MORPH =
  /^(mouthPucker|mouthStretch|mouthRollLower|mouthUpperUp)(?:_?(?:Left|Right|L|R))?$/i;

/**
 * Finds a way to move a three.js model's mouth: a morph target, else a jaw
 * bone, else a small nod of the head. Returns a function that takes
 * `npc.mouth()`, or just `npc.level()`. Call it after `mixer.update()`, which
 * resets the bones. Lip shapes need morphs with the usual names, such as
 * `mouthPucker`; a model with only an opening mouth still opens and closes in time.
 */
export function mouthOf(model) {
  const morphs = [];
  const lips = [];
  let jaw = null;
  let head = null;
  model.traverse((o) => {
    for (const [name, index] of Object.entries(o.morphTargetDictionary ?? {})) {
      if (MOUTH_MORPH.test(name)) morphs.push([o, index]);
      const lip = LIP_MORPH.exec(name)?.[1];
      if (lip) lips.push([o, index, lip[0].toLowerCase() + lip.slice(1), 0]);
    }
    if (o.isBone && /jaw/i.test(o.name)) jaw ??= o;
    if (o.isBone && /head(?!.*(end|top))/i.test(o.name)) head ??= o;
  });
  let smooth = 0;
  const bone = jaw ?? head;
  const angle = jaw ? 0.3 : 0.12;
  let turned = 0;
  let left = bone?.rotation.x;
  return (mouth) => {
    const shape = typeof mouth === 'number' ? { jawOpen: mouth } : mouth;
    // Timed lips are smooth already; loudness jumps about.
    const speed = Object.keys(shape).length > 1 ? 0.7 : 0.4;
    smooth += (shape.jawOpen - smooth) * speed;
    for (const lip of lips) {
      lip[3] += ((shape[lip[2]] ?? 0) - lip[3]) * speed;
      lip[0].morphTargetInfluences[lip[1]] = lip[3];
    }
    for (const [mesh, index] of morphs) mesh.morphTargetInfluences[index] = smooth;
    if (morphs.length > 0 || !bone) return;
    // Nothing reset the bone since last frame: take our own turn back first.
    if (bone.rotation.x === left) bone.rotation.x -= turned;
    turned = smooth * angle;
    bone.rotation.x += turned;
    left = bone.rotation.x;
  };
}
