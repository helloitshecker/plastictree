import { ReadAhead } from './ahead.js';
import {downloads} from './downloads.js';

// Start on live PCM, buffer ahead, then use the original file when available.
export class BrowserAudio {
  #context;
  #master;
  #sources = new Set();
  #next = [0, 0];
  #state = {};
  #lastUpdate = 0;
  #send;
  #status;
  #key;
  #file;
  #element;
  #fileGain;
  #ahead;
  #resync = false;
  #cache;

  constructor(send, status = () => {}, cache) {
    this.#send = send;
    this.#status = status;
    this.#cache = cache;
  }

  get enabled() { return this.#context?.state === 'running'; }

  // Decode the incoming file silently while the previous output keeps playing.
  async prepare(ticket, id) {
    if (!this.enabled || id !== this.#state.id) return false;
    if (!id || this.#state.audioTrack > 0 || this.#state.fading) return true;
    this.#release();
    return new Promise(resolve => {
      // Fall back to rolling segments for large or unsupported originals.
      const timer = setTimeout(() => {
        this.#release();
        resolve(this.enabled);
      }, 8000);
      this.#download(id, ticket, () => {
        clearTimeout(timer);
        resolve(this.enabled);
      });
    });
  }

  get playable() { return this.#file?.ready ? this.#file.id : null; }

  get position() {
    if (this.#file?.active) return Math.round(this.#element.currentTime * 1000);
    return this.#ahead?.active ? this.#ahead.position : null;
  }

  // Media time in milliseconds. Originals are complete blobs before canplay.
  bufferedUntil(position) {
    if (this.#file?.ready && this.#file.id === this.#state.id) return this.#state.duration;
    if (this.#ahead?.active) return this.#ahead.bufferedUntil;
    if (!this.#sources.size || this.#state.fading) return 0;
    const queued = Math.max(...this.#next) - this.#context.currentTime;
    return queued > 0 ? position + queued * 1000 * this.#state.rate : 0;
  }

  // Call inside a user gesture, before requesting browser output.
  async unlock() {
    if (!this.#context) {
      this.#context = new AudioContext({latencyHint: 'interactive'});
      this.#master = this.#context.createGain();
      this.#master.connect(this.#context.destination);
      if (this.#send) {
        // Prime one reusable media element during the tap (required by mobile Safari).
        const element = this.#element = new Audio();
        // Media events can still arrive when Android throttles background timers.
        element.ontimeupdate = () => {
          const s = this.#state;
          if (s.offline && s.sleepDeadline && Date.now() >= s.sleepDeadline)
            this.#send('sleepExpired');
        };
        element.preload = 'auto';
        element.playsInline = true;
        // On Android keep full tracks on the native media pipeline. Routing
        // this element through Web Audio would silence it if the context
        // suspends while the phone is locked. PCM and segments still use it.
        if (!/Android/i.test(navigator.userAgent)) {
          this.#fileGain = this.#context.createGain();
          this.#fileGain.gain.value = 0;
          this.#fileGain.connect(this.#master);
          this.#context.createMediaElementSource(element).connect(this.#fileGain);
        }
        const silence = Uint8Array.from(atob('UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA=='), c => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([silence], {type:'audio/wav'}));
        element.src = url;
        element.play().catch(() => {}).finally(() => URL.revokeObjectURL(url));
      }
    }
    await this.#context.resume();
    this.update(this.#state);
  }

  update(state) {
    this.#state = state;
    this.#lastUpdate = performance.now();
    if (!this.#context) return;
    this.#master.gain.value = state.muted ? 0 : 1;
    if (!state.playing) this.flush();
    if ((!this.#key && !state.offline) || !this.#element) return;
    if (this.#file && (this.#file.id !== state.id || this.#file.version !== state.fileVersion)) this.#release();
    if (state.offline) {
      this.#key = undefined;
      this.#ahead?.reset(false);
      this.#clearPCM();
      if (!state.id) return;
      if (!this.#file) this.#download(state.id);
      if (this.#file?.ready) this.#sync();
      return;
    }
    if (!state.id || state.fading) {
      this.#ahead.reset();
      this.#release();
      this.#status('Live');
      return;
    }
    if (state.audioTrack > 0) {
      this.#release();
      if (!this.#ahead.active) this.#status('Live');
    } else if (!this.#file) this.#download(state.id);
    if (this.#file?.ready) this.#sync();
    // AudioBufferSourceNode changes pitch at non-native rates.
    if (state.rate !== 1 && state.pitchCompensation) this.#ahead.reset();
    else if (!this.#file?.ready && state.playing && state.duration > 0 && state.audioTrack >= 0)
      this.#ahead.update(state);
  }

  listen(key) {
    if (!key || !this.#element || this.#key === key) return;
    this.#ahead?.reset(false);
    this.#key = key;
    this.#ahead = new ReadAhead(this.#context, this.#master, key, id => {
      this.#clearPCM();
      this.#send('buffered', id);
    }, () => {
      this.#send('buffered', null);
      this.#status('Live');
    }, this.#status);
    // Account for time spent preparing since the last server progress event.
    const elapsed = this.#state.playing ? (performance.now() - this.#lastUpdate) * this.#state.rate : 0;
    this.update({...this.#state, position: this.#state.position + elapsed});
    if (this.#file?.active) this.#send('buffered', this.#file.id);
  }

  async #download(id, key = this.#key, prepared) {
    const {fileVersion: version, offline} = this.#state;
    const file = this.#file = {id, version, prepared, controller: new AbortController()};
    this.#status('Loading…');
    try {
      let blob = await downloads.audio(id, version).catch(() => null);
      if (this.#file !== file) return;
      file.saved = !!blob;
      if (!blob) {
        if (offline) throw new Error('Missing download');
        const response = await fetch(`/audio/${encodeURIComponent(id)}`, {
          headers: {Authorization: `Bearer ${key}`},
          signal: file.controller.signal, cache: 'no-store', redirect: 'error', priority: 'high'
        });
        if (!response.ok) throw new Error('Track unavailable');
        blob = await response.blob();
        if (!blob.size || (version && blob.size !== Number(version.split(':')[1])))
          throw new Error('Incomplete download');
      }
      if (this.#file !== file) return;
      file.url = URL.createObjectURL(blob);
      const element = this.#element;
      element.onerror = () => this.#fallback(file);
      element.onended = () => {
        if (this.#state.offline && this.#file === file) this.#send('ended');
      };
      element.oncanplay = () => {
        if (this.#file !== file || file.ready) return;
        file.ready = true;
        file.save = () => {
          if (file.saved || !downloads.enabled || !this.#cache) return;
          this.#cache(id, version, blob, Math.round(element.duration * 1000)).then(saved => {
            file.saved = saved;
            if (saved && this.#file === file) this.#status('Saved offline');
          }).catch(() => this.#cacheError(file));
        }
        this.#resync = true;
        if (!this.#key && !offline) return prepared?.();
        this.#sync();
      };
      element.src = file.url;
      element.load();
    } catch {
      this.#fallback(file);
    }
  }

  #cacheError(file) {
    if (this.#file === file) this.#status('Storage unavailable');
  }

  #volume(value) {
    if (this.#fileGain) this.#fileGain.gain.value = value;
    else {
      this.#element.muted = !!this.#state.muted;
      this.#element.volume = Math.max(0, Math.min(1, value));
    }
  }

  // Browser lifecycle wakeups must not seek to a stale server snapshot.
  resumeContext() {
    if (this.#context && !this.enabled) this.#context.resume().catch(() => {});
  }

  #sync() {
    const file = this.#file;
    const element = this.#element;
    const state = this.#state;
    if (state.playing && file.save) {
      file.save();
      file.save = null;
    }
    const elapsed = state.playing && !state.offline ? (performance.now() - this.#lastUpdate) * state.rate : 0;
    const position = Math.min(element.duration, (state.position + elapsed) / 1000);
    if (this.#resync || (!state.offline && Math.abs(element.currentTime - position) > 0.75)) {
      this.#resync = false;
      if (Number.isFinite(position)) element.currentTime = position;
    }
    element.playbackRate = state.rate;
    element.preservesPitch = state.pitchCompensation ?? true;
    if (file.active || !this.#fileGain) this.#volume(state.effectiveVolume);
    if (!state.playing) {
      element.pause();
      this.#status(file.saved ? 'Saved offline' : 'Local');
      return;
    }
    if (!element.paused || file.starting || element.ended) return;
    file.starting = true;
    element.play().then(() => {
      if (this.#file !== file || !this.#state.playing || file.active) return;
      // Do not restart live PCM when handing off from the rolling buffer.
      this.#ahead?.reset(false);
      this.#clearPCM();
      this.#resync = false;
      file.active = true;
      this.#volume(this.#state.effectiveVolume);
      if (!this.#state.offline) this.#send('buffered', file.id);
      this.#status(file.saved ? 'Saved offline' : 'Local');
    }).catch(error => {
      if (error.name !== 'AbortError') this.#fallback(file);
    }).finally(() => { file.starting = false; });
  }

  #fallback(file) {
    if (this.#file !== file) return;
    file.prepared?.();
    if (this.#state.offline) {
      this.#release();
      this.#send('unavailable');
      return;
    }
    if (file.active) this.#send('buffered', null);
    this.#release();
    this.#file = {id: file.id, version: file.version}; // Don't retry an unsupported codec on every state tick.
    if (!this.#ahead.active) this.#status('Live');
  }

  #release() {
    const old = this.#file;
    if (!old) return;
    this.#file = undefined;
    old.prepared?.();
    old.controller?.abort();
    this.#volume(0);
    this.#element.oncanplay = this.#element.onerror = this.#element.onended = null;
    this.#element.pause();
    this.#element.removeAttribute('src');
    this.#element.load();
    if (old.url) URL.revokeObjectURL(old.url);
  }

  // Respond to local controls without waiting for a network round trip.
  preview(cmd, value) {
    if (!this.#file?.ready || (!this.#file.active && cmd !== 'seek')) return;
    const element = this.#element;
    if (cmd === 'seek') element.currentTime = value / 1000;
    if (cmd === 'pause' || cmd === 'stop' || (cmd === 'toggle' && this.#state.playing)) element.pause();
    if (cmd === 'play' || (cmd === 'toggle' && !this.#state.playing)) element.play().catch(() => {});
  }

  enqueue(packet) {
    const context = this.#context;
    if (this.#file?.active || this.#ahead?.active || !context || context.state !== 'running' ||
        !this.#state.playing || packet.byteLength < 10) return;
    const data = new DataView(packet);
    const lane = data.getUint8(0);
    const channels = data.getUint8(1);
    const gain = data.getUint16(2, true) / 65535;
    const rate = data.getUint32(4, true);
    const frames = (packet.byteLength - 8) / (2 * channels);
    if (lane > 1 || !channels || channels > 32 || !Number.isInteger(frames) || rate < 8000 || rate > 96000) return;

    const now = context.currentTime;
    // Rebuffer after a network stall, and bound delay on congested links.
    if (this.#next[lane] > now + 0.65) return;
    if (this.#next[lane] <= now) this.#next[lane] = now + 0.12;
    const buffer = context.createBuffer(channels, frames, rate);
    for (let c = 0; c < channels; c++) {
      const samples = buffer.getChannelData(c);
      for (let i = 0; i < frames; i++)
        samples[i] = data.getInt16(8 + 2 * (i * channels + c), true) * gain / 32768;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.#state.rate;
    source.connect(this.#master);
    this.#sources.add(source);
    source.onended = () => {
      source.disconnect();
      this.#sources.delete(source);
    };
    source.start(this.#next[lane]);
    this.#next[lane] += buffer.duration / source.playbackRate.value;
  }

  flush() {
    this.#resync = true;
    this.#ahead?.reset();
    this.#clearPCM();
  }

  #clearPCM() {
    for (const source of this.#sources) source.stop();
    this.#sources.clear();
    this.#next.fill(0);
  }

  detach() {
    this.#ahead?.reset(false);
    this.#ahead = undefined;
    this.#release();
    this.#key = undefined;
    this.#status('');
    this.flush();
  }

  close() {
    this.detach();
    this.#element = this.#fileGain = undefined;
    this.#context?.close();
    this.#context = this.#master = undefined;
  }
}
