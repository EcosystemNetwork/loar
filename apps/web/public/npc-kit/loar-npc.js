/**
 * LOAR NPC for web games. Talks to your relay (loar-npc-relay.mjs), plays the
 * character's voice, and tells you how open the mouth is each frame.
 *
 *   const npc = new LoarNpc({ relay: 'https://my-game.example/npc', characterId: 'ent_a' });
 *   const { reply, mood, action, suggestions, trust } = await npc.say('Who are you?');
 *
 * In your render loop, after the animation mixer has run:
 *
 *   mouth(npc.level());          // const mouth = mouthOf(model)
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
      const { reply, mood, action = null, suggestions = [], trust = null } = line;
      return { reply, mood, action, suggestions, trust };
    } finally {
      if (turn === this._turn) this.thinking = false;
    }
  }

  /**
   * Hear the player through the microphone and resolve with what they said, or
   * null if nothing was. Uses the browser's own speech recognition (free, not in
   * Firefox; Chrome sends the sound to Google). Call it from a click or key press.
   */
  listen() {
    const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
    if (!Recognition) return Promise.reject(new Error("This browser can't listen"));
    this.unlock();
    this.stop();
    return new Promise((resolve, reject) => {
      const recognition = new Recognition();
      if (this.language && /^[a-z]{2,3}(-|$)/i.test(this.language))
        recognition.lang = this.language;
      let heard = null;
      recognition.onresult = (e) => (heard = e.results[0][0].transcript.trim() || null);
      recognition.onerror = (e) =>
        e.error === 'no-speech' || e.error === 'aborted'
          ? resolve(null)
          : reject(new Error(`The microphone didn't work: ${e.error}`));
      recognition.onend = () => resolve(heard);
      recognition.start();
    });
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
        source.start();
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

  stop() {
    this._turn++;
    this.thinking = false;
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

const MOUTH_MORPH = /^(jawopen|mouthopen|mouth_open|viseme_aa|aa|a)$/i;

/**
 * Finds a way to move a three.js model's mouth: a morph target, else a jaw
 * bone, else a small nod of the head. Returns `(level) => void`. Call it after
 * `mixer.update()`, which resets the bones.
 */
export function mouthOf(model) {
  const morphs = [];
  let jaw = null;
  let head = null;
  model.traverse((o) => {
    for (const [name, index] of Object.entries(o.morphTargetDictionary ?? {})) {
      if (MOUTH_MORPH.test(name)) morphs.push([o, index]);
    }
    if (o.isBone && /jaw/i.test(o.name)) jaw ??= o;
    if (o.isBone && /head(?!.*(end|top))/i.test(o.name)) head ??= o;
  });
  let smooth = 0;
  const bone = jaw ?? head;
  const angle = jaw ? 0.3 : 0.12;
  let turned = 0;
  let left = bone?.rotation.x;
  return (level) => {
    smooth += (level - smooth) * 0.4;
    for (const [mesh, index] of morphs) mesh.morphTargetInfluences[index] = smooth;
    if (morphs.length > 0 || !bone) return;
    // Nothing reset the bone since last frame: take our own turn back first.
    if (bone.rotation.x === left) bone.rotation.x -= turned;
    turned = smooth * angle;
    bone.rotation.x += turned;
    left = bone.rotation.x;
  };
}
