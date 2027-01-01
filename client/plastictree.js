// Optional dependency-free browser client. The example UI also demonstrates raw WebSockets.
export class PlasticTree extends EventTarget {
  #socket;
  #token;
  #next = 0;
  #pending = new Map();
  #closed = false;
  #retry;
  #authenticating = false;
  ready = false;
  snapshots = {};

  constructor(token = '') {
    super();
    this.#token = token;
    this.#connect();
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, {detail}));
  }

  #connect() {
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = this.#socket = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = ({data}) => {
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
        this.ready = true;
        this.#emit('ready', this.snapshots);
      }
      this.#emit(event.type, event);
    };
    ws.onclose = () => {
      this.ready = false;
      if (this.#authenticating) this.#token = '';
      this.#authenticating = false;
      for (const {timeout, reject} of this.#pending.values()) {
        clearTimeout(timeout);
        reject(new Error('Disconnected'));
      }
      this.#pending.clear();
      this.#emit('disconnect');
      if (!this.#closed) this.#retry = setTimeout(() => this.#connect(), 1500);
    };
  }

  login(token) {
    this.#token = token;
    this.#authenticating = true;
    this.#socket.send(JSON.stringify({cmd: 'auth', value: token}));
  }

  request(cmd, value) {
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
    this.#closed = true;
    clearTimeout(this.#retry);
    this.#socket.close();
  }
}
