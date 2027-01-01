// Optional dependency-free browser client. The example UI also demonstrates raw WebSockets.
export class PlasticTree extends EventTarget {
  #socket;
  #token;
  #next = 0;
  #pending = new Map();
  #closed = false;
  #retry;
  #failures = 0;
  #wake = () => {
    if (this.#closed || document.hidden || !navigator.onLine) return;
    if (this.#socket.readyState === WebSocket.CLOSED) {
      clearTimeout(this.#retry);
      this.#connect();
    } else if (this.ready) {
      // Mobile browsers can restore a tab with a half-open socket.
      const socket = this.#socket;
      const timer = setTimeout(() => socket.close(), 5000);
      this.request('state').catch(() => {}).finally(() => clearTimeout(timer));
    }
  };
  #authenticating = false;
  #local;
  ready = false;
  snapshots = {};

  constructor(token = '') {
    super();
    this.#token = token;
    window.addEventListener('online', this.#wake);
    document.addEventListener('visibilitychange', this.#wake);
    this.#connect();
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, {detail}));
  }

  get offline() { return !!this.#local; }

  // Hand control to this device until the listener explicitly reconnects.
  useLocal(request) {
    this.#local = request;
    this.close();
    this.ready = false;
    return (type, detail) => {
      this.snapshots[type] = detail;
      this.#emit(type, detail);
    };
  }

  #connect() {
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = this.#socket = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const handshake = setTimeout(() => ws.close(), 10000);
    ws.onopen = () => clearTimeout(handshake);
    ws.onmessage = ({data}) => {
      if (this.#closed) return;
      if (data instanceof ArrayBuffer) {
        this.#emit('pcm', data);
        return;
      }
      const event = JSON.parse(data);
      if (event.type === 'auth') {
        if (this.#token) this.login(this.#token);
        else this.#emit('auth', event);
        return;
      }
      if (event.requestId !== undefined) {
        const pending = this.#pending.get(event.requestId);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.#pending.delete(event.requestId);
        if (event.type === 'error') pending.reject(new Error(event.message));
        else pending.resolve(event);
        return;
      }
      this.#authenticating = false;
      if (['state', 'track', 'queue', 'library', 'output'].includes(event.type))
        this.snapshots[event.type] = event;
      if (!this.ready && event.type === 'state') {
        this.#failures = 0;
        this.ready = true;
        this.#emit('ready', this.snapshots);
      }
      this.#emit(event.type, event);
    };
    ws.onclose = () => {
      clearTimeout(handshake);
      if (ws !== this.#socket) return;
      this.ready = false;
      if (this.#authenticating) this.#token = '';
      this.#authenticating = false;
      for (const {timeout, reject} of this.#pending.values()) {
        clearTimeout(timeout);
        reject(new Error('Disconnected'));
      }
      this.#pending.clear();
      if (!this.#local) this.#emit('disconnect');
      if (!this.#closed) this.#retry = setTimeout(() => this.#connect(), Math.min(15000, 750 * 2 ** this.#failures++));
    };
  }

  login(token) {
    this.#token = token;
    this.#authenticating = true;
    this.#socket.send(JSON.stringify({cmd: 'auth', value: token}));
  }

  request(cmd, value) {
    if (this.#local) return this.#local(cmd, value);
    return new Promise((resolve, reject) => {
      if (!this.ready || this.#socket.readyState !== WebSocket.OPEN)
        throw new Error('Not connected');
      const requestId = ++this.#next;
      this.#socket.send(JSON.stringify({cmd, value, requestId}));
      const timeout = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new Error(`${cmd} timed out`));
      }, 65000);
      this.#pending.set(requestId, {resolve, reject, timeout});
    });
  }

  close() {
    window.removeEventListener('online', this.#wake);
    document.removeEventListener('visibilitychange', this.#wake);
    this.#closed = true;
    clearTimeout(this.#retry);
    this.#socket.close();
  }
}
