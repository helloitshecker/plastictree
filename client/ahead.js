// Schedule contiguous ten-second segments on the Web Audio clock. Scheduling
// ahead lets audio continue during network jitter and background timer throttling.
const segmentMs = 10000;
const targetMs = 60000;

export class ReadAhead {
  #context;
  #gain;
  #key;
  #state;
  #clock;
  #anchor;
  #cursor;
  #timer;
  #request;
  #sources = new Set();
  #format = 'opus';
  #onStart;
  #onEmpty;
  #status;

  constructor(context, destination, key, onStart, onEmpty, status) {
    this.#context = context;
    this.#gain = context.createGain();
    this.#gain.connect(destination);
    this.#key = key;
    this.#onStart = onStart;
    this.#onEmpty = onEmpty;
    this.#status = status;
  }

  get active() { return this.#anchor !== undefined; }

  get bufferedUntil() { return this.active ? this.#cursor : 0; }

  get position() {
    if (!this.#state) return null;
    return Math.round((this.#context.currentTime - (this.#anchor ?? this.#clock)) * 1000 * this.#state.rate);
  }

  update(state) {
    if (this.#state && (state.id !== this.#state.id || state.audioTrack !== this.#state.audioTrack ||
        state.rate !== this.#state.rate || Math.abs(this.position - state.position) > 1500))
      this.reset();
    this.#state = state;
    this.#clock = this.#context.currentTime - state.position / (1000 * state.rate);
    this.#gain.gain.value = state.effectiveVolume;
    if (this.active) this.#report();
    // Small files often finish downloading before we need an extra request.
    if (!this.#timer && !this.#request) this.#later(this.active ? 0 : 1000);
  }

  #later(ms) {
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#fill();
    }, ms);
  }

  #report() {
    const seconds = Math.max(0, Math.floor((this.#cursor - this.position) / 1000));
    this.#status(`${seconds}s ahead`);
  }

  async #segment(start, signal) {
    const {id, audioTrack} = this.#state;
    const url = `/audio/${encodeURIComponent(id)}/${audioTrack}/${start}/`;
    const get = async format => {
      const response = await fetch(url + format, {
        headers: {Authorization: `Bearer ${this.#key}`},
        cache: 'no-store', redirect: 'error', priority: 'high', signal
      });
      if (!response.ok) throw new Error(`Segment HTTP ${response.status}`);
      return response.arrayBuffer();
    };
    if (this.#format === 'opus') {
      try {
        return await this.#context.decodeAudioData(await get('opus'));
      } catch (error) {
        if (signal.aborted || error instanceof TypeError) throw error;
        // Some phones cannot decode Ogg Opus, and some FFmpeg builds omit libopus.
        this.#format = 'pcm';
      }
    }
    const bytes = new DataView(await get('pcm'));
    const buffer = this.#context.createBuffer(2, bytes.byteLength / 4, 48000);
    for (let channel = 0; channel < 2; ++channel) {
      const samples = buffer.getChannelData(channel);
      for (let i = 0; i < samples.length; ++i)
        samples[i] = bytes.getInt16(i * 4 + channel * 2, true) / 32768;
    }
    return buffer;
  }

  async #fill() {
    const state = this.#state;
    if (!state || this.#request || this.#context.state !== 'running') return;
    const start = this.#cursor ?? Math.max(0, this.position);
    if (start >= state.duration || start - this.position >= targetMs) return;
    const request = this.#request = new AbortController();
    try {
      const buffer = await this.#segment(start, request.signal);
      if (request.signal.aborted) return;
      const now = this.#context.currentTime;
      const when = (this.#anchor ?? this.#clock) + start / (1000 * state.rate);
      const offset = Math.max(0, (now - when) * state.rate);
      if (offset >= buffer.duration) throw new Error('Segment arrived too late');
      const source = this.#context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = state.rate;
      source.connect(this.#gain);
      source.onended = () => {
        source.disconnect();
        if (this.#sources.delete(source) && !this.#sources.size) this.reset();
      };
      source.start(Math.max(when, now), offset, Math.min(10, buffer.duration) - offset);
      this.#sources.add(source);
      if (!this.active) {
        this.#anchor = this.#clock;
        this.#onStart(state.id);
      }
      this.#cursor = start + Math.min(segmentMs, Math.round(buffer.duration * 1000));
      this.#report();
      this.#later(0);
    } catch {
      if (!request.signal.aborted) this.#later(3000);
    } finally {
      if (this.#request === request) this.#request = null;
    }
  }

  reset(resumeLive = true) {
    clearTimeout(this.#timer);
    this.#request?.abort();
    this.#request = this.#timer = null;
    for (const source of this.#sources) source.stop();
    this.#sources.clear();
    if (this.active && resumeLive) this.#onEmpty();
    this.#state = this.#anchor = this.#cursor = undefined;
  }
}
