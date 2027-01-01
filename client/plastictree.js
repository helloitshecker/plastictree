// Optional dependency-free browser client. The example UI also demonstrates raw WebSockets.
export class PlasticTree extends EventTarget {
  #socket;
  #token;
  #next = 0;
  #pending = new Map();
  #closed = false;
  #retry;
  #failures = 0;
  #heartbeat;
  #deadline;
  #lastActivity = 0;
  #wake = () => {
    if (this.#closed || document.hidden) return;
    if (!this.#socket || this.#socket.readyState >= WebSocket.CLOSING) {
      if (this.#socket) this.#lost(this.#socket);
      this.#connect();
    } else if (this.ready) {
      // Android can thaw timers before delivering queued socket messages.
      // Give the connection a fresh probe rather than expiring an old one.
      this.#probe();
    }
  };

  #probe() {
    const ws = this.#socket;
    if (!this.ready || this.#closed) return;
    this.#lastActivity = Date.now();
    clearTimeout(this.#deadline);
    this.#deadline = setTimeout(() => {
      // A half-open connection can remain CLOSING indefinitely. Retire it
      // immediately and ignore late callbacks from this generation.
      this.#lost(ws);
    }, document.hidden ? 15000 : 4000);
    this.request('state').catch(() => {});
  }

  #lost(ws) {
    if (ws !== this.#socket) return;
    this.#socket = null;
    clearTimeout(this.#deadline);
    clearInterval(this.#heartbeat);
    ws.onmessage = ws.onclose = null;
    if (ws.readyState < WebSocket.CLOSING) ws.close();
    this.ready = false;
    if (this.#authenticating) this.#token = '';
    this.#authenticating = false;
    for (const {timeout, reject} of this.#pending.values()) {
      clearTimeout(timeout);
      reject(new Error('Disconnected'));
    }
    this.#pending.clear();
    if (!this.#closed) {
      this.#emit('disconnect');
      this.#retry = setTimeout(() => this.#connect(), Math.min(15000, 750 * 2 ** this.#failures++));
    }
  }

  #authenticating = false;
  #local;
  ready = false;
  snapshots = {};

  constructor(token = '') {
    super();
    this.#token = token;
    window.addEventListener('online', this.#wake);
    window.addEventListener('pageshow', this.#wake);
    document.addEventListener('resume', this.#wake);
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
    if (this.#closed || this.#socket) return;
    clearTimeout(this.#retry);
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = this.#socket = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    // Include the opening server response in the handshake deadline.
    this.#deadline = setTimeout(() => this.#lost(ws), 12000);
    ws.onmessage = ({data}) => {
      if (this.#closed || ws !== this.#socket) return;
      clearTimeout(this.#deadline);
      this.#lastActivity = Date.now();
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
        this.#heartbeat = setInterval(() => {
          if (Date.now() - this.#lastActivity >= 20000) this.#probe();
        }, 20000);
        this.#emit('ready', this.snapshots);
      }
      this.#emit(event.type, event);
    };
    ws.onclose = () => this.#lost(ws);
  }

  login(token) {
    this.#token = token;
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      this.#wake();
      return;
    }
    this.#authenticating = true;
    const ws = this.#socket;
    clearTimeout(this.#deadline);
    this.#deadline = setTimeout(() => {
      this.#authenticating = false;
      this.#lost(ws);
    }, 12000);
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
    window.removeEventListener('pageshow', this.#wake);
    document.removeEventListener('resume', this.#wake);
    document.removeEventListener('visibilitychange', this.#wake);
    this.#closed = true;
    clearTimeout(this.#retry);
    if (this.#socket) this.#lost(this.#socket);
  }
}
