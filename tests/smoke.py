"""Run with python tests/smoke.py path/to/plastictreed (requires websocket-client)."""

import json
import os
import pathlib
import secrets
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

import websocket


def send(client, cmd, value=None):
    client.send(json.dumps({"cmd": cmd, "value": value}))


def receive(client, kind, predicate=lambda _: True):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        event = json.loads(client.recv())
        if event["type"] == "error":
            raise AssertionError(event)
        if event["type"] == kind and predicate(event):
            return event
    raise TimeoutError(kind)


def connect(port, token):
    client = websocket.create_connection(f"ws://127.0.0.1:{port}/ws", timeout=8)
    receive(client, "auth")
    send(client, "auth", token)
    return client


def request(client, cmd, value=None):
    key = secrets.token_hex(4)
    client.send(json.dumps({"cmd": cmd, "value": value, "requestId": key}))
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        frame = client.recv()
        if cmd == "buffered" and isinstance(frame, bytes):
            continue  # already in flight before the handoff
        event = json.loads(frame)
        if event.get("requestId") == key:
            assert event["type"] != "error", event
            return event
    raise TimeoutError(cmd)


def audio_packet(client):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        frame = client.recv()
        if isinstance(frame, bytes):
            lane, channels, gain, rate = struct.unpack_from("<BBHI", frame)
            assert lane in (0, 1) and channels == 2 and rate == 48000
            assert 16383 <= gain <= 16384 and len(frame) > 8
            assert any(frame[8:]), "Unexpected silence in streamed test tone"
            return
    raise TimeoutError("browser audio")


def download(port, track, key, status=200):
    url = f"http://127.0.0.1:{port}/audio/{track}"
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + key})
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            assert response.status == status
            assert "no-store" in response.headers["Cache-Control"]
            return response.read()
    except urllib.error.HTTPError as error:
        assert error.code == status, error.code


def discord_test(root, client):
    def packet(stream):
        opcode, size = struct.unpack("<II", stream.read(8))
        return opcode, json.loads(stream.read(size))

    def send_packet(stream, opcode, data):
        payload = json.dumps(data).encode()
        stream.write(struct.pack("<II", opcode, len(payload)) + payload)
        stream.flush()

    with socket.socket(socket.AF_UNIX) as listener:
        listener.settimeout(5)
        listener.bind(str(root / "discord-ipc-0"))
        listener.listen()
        app = "123456789012345678"
        request(client, "integrations", {"action": "discord", "appId": app, "enabled": True})
        conn, _ = listener.accept()
        conn.settimeout(5)
        with conn, conn.makefile("rwb") as stream:
            assert packet(stream) == (0, {"v": 1, "client_id": app})
            send_packet(stream, 1, {"evt": "READY"})
            send_packet(stream, 3, {"ping": 42})
            assert packet(stream) == (4, {"ping": 42})
            request(client, "play")
            opcode, event = packet(stream)
            assert opcode == 1 and event["cmd"] == "SET_ACTIVITY"
            activity = event["args"]["activity"]
            assert activity["type"] == 2 and activity["state"] == "Test" and activity["details"] == "one"
            request(client, "pause")
            assert packet(stream)[1]["args"]["activity"] is None
            request(client, "integrations", {"action": "discord", "enabled": False})
            request(client, "stop")


def test(root):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    token = secrets.token_urlsafe()
    config = root / "config.json"
    config.write_text(json.dumps({
        "music": [str(root)], "dataDir": str(root), "port": port,
        "volume": 0, "desktop": os.name == "nt", "token": token
    }))
    ffmpeg = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i"]
    subprocess.run(ffmpeg + ["sine=frequency=440", "-t", "30", "-metadata", "artist=Test",
                             root / "one.flac"], check=True)
    subprocess.run(ffmpeg + ["anullsrc", "-t", "20", root / "two.wav"], check=True)
    subprocess.run(ffmpeg + ["color=blue", "-frames:v", "1", root / "cover.jpg"], check=True)
    (root / "one.lrc").write_text("[00:02.00]two\n[00:00.1][00:01.1]one\n")
    env = os.environ.copy()
    env.pop("PLASTICTREE_TOKEN", None)
    if sys.platform.startswith("linux"):
        env["XDG_RUNTIME_DIR"] = str(root)
    if os.name == "nt":
        # Fixture generation can use FFmpeg on PATH. The daemon must find
        # its own packaged helpers when launched from a different directory.
        env["PATH"] = os.path.join(os.environ["SystemRoot"], "System32")
    server = subprocess.Popen([sys.argv[1], config], env=env)
    try:
        for _ in range(100):
            if server.poll() is not None:
                raise RuntimeError("Server exited during startup")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2) as page:
                    assert b"Plastic Tree" in page.read()
                break
            except OSError:
                time.sleep(0.05)
        bad = connect(port, "incorrect")
        try:
            assert not bad.recv(), "Unauthenticated client received private data"
        except (websocket.WebSocketConnectionClosedException, ConnectionResetError):
            pass
        first = connect(port, token)
        library = receive(first, "library", lambda e: e["tracks"])
        one, two = library["tracks"]
        assert one["title"] == "one"
        info = receive(first, "track", lambda e: e["art"])
        assert info["artist"] == "Test" and info["audio"][0]["codec_name"] == "flac"
        send(first, "art")
        assert receive(first, "art")["jpeg"].startswith("/9j/")
        a, b = one["id"], two["id"]
        integrations = request(first, "integrations")
        assert not integrations["discord"] and not integrations["scrobbling"]
        if sys.platform.startswith("linux"):
            discord_test(root, first)
        assert request(first, "groups", {"by":"artist","text":"Test"})["items"][0]["name"] == "Test"
        assert request(first, "search", {"artist":"Test"})["items"][0]["duration"] == 30000
        assert request(first, "inspect", b)["audio"][0]["codec_name"] == "pcm_s16le"
        assert request(first, "art", {"id": b, "size":128})["jpeg"].startswith("/9j/")
        assert len(request(first, "waveform", {"id":a,"bins":80})["peaks"]) == 80
        assert [line["position"] for line in request(first, "lyrics", a)["lines"]] == [100,1100,2000]
        request(first, "rating", {"id":a,"value":5})
        request(first, "favorite", {"id":a,"value":True})
        saved = request(first, "savePlaylist", {"name":"Best","query":{"minRating":5}})
        assert request(first, "playlist", saved["id"])["ids"] == [a]
        assert request(first, "stats")["favorites"] == 1
        request(first, "queueReplace", [a,b])
        request(first, "queueMove", {"from":0,"to":1})
        assert request(first, "queue")["ids"] == [b,a]
        request(first, "clear")
        request(first, "meters", True)
        second = connect(port, token)
        send(first, "play")
        receive(first, "meters", lambda e: len(e["peaks"]) > 0)
        receive(second, "state", lambda e: e["playing"] and e["position"] > 100)
        request(first, "loop", {"start":2000,"end":2700})
        time.sleep(1)
        assert 2000 <= request(first, "state")["position"] < 2800
        request(first, "loop")
        request(first, "sleep", 1)
        receive(first, "state", lambda e: e["status"]=="Paused" and not e["sleepDeadline"])
        request(first, "play")
        send(second, "seek", 12000)
        receive(first, "state", lambda e: 12000 <= e["position"] < 14000)
        send(first, "enqueue", two["id"])
        receive(second, "queue", lambda e: e["ids"] == [two["id"]])
        first.close()
        second.close()
        remote = connect(port, token)
        assert receive(remote, "state")["playing"]
        send(remote, "next")
        receive(remote, "queue", lambda e: not e["ids"])
        receive(remote, "state", lambda e: e["id"] == two["id"] and e["playing"])
        receive(remote, "state", lambda e: e["id"] == b and e["seekable"])
        request(remote, "enqueue", a)
        request(remote, "crossfade", 1500)
        request(remote, "seek", 18500)
        receive(remote, "state", lambda e: e["id"] == a and e["playing"] and e["fading"])
        receive(remote, "state", lambda e: e["id"] == a and e["playing"] and not e["fading"])
        request(remote, "previous")
        assert request(remote, "queue")["ids"] == [a]
        assert request(remote, "state")["id"] == b
        request(remote, "pause")
        listener = connect(port, token)
        request(listener, "identify", {"name": "Phone", "enabled": True})
        phone = request(remote, "output")["devices"][0]
        assert phone["name"] == "Phone" and not phone["here"]
        request(remote, "handoff", phone["id"])
        prepare = receive(listener, "prepare")
        assert request(remote, "output")["target"] == "server"
        assert download(port, b, prepare["ticket"]) == (root / "two.wav").read_bytes()
        request(listener, "prepared", {"ticket": prepare["ticket"], "ready": True})
        download(port, b, prepare["ticket"], 403)
        route = request(listener, "output")
        assert route["here"]
        resume = {"key": route["fileKey"], "id": b, "position": 3000, "playing": False}
        listener.close()
        receive(remote, "output", lambda e: e["target"] == "server" and not e["devices"])
        listener = connect(port, token)
        assert request(listener, "resumeOutput", resume)["accepted"]
        assert request(remote, "state")["position"] >= 2900
        request(remote, "output", "server")
        assert not request(listener, "resumeOutput", resume)["accepted"]
        route = request(listener, "output", "browser")
        assert route["here"]
        key = route["fileKey"]
        assert "fileKey" not in request(remote, "output")
        download(port, b, "wrong", 403)
        download(port, a, key, 404)
        assert download(port, b, key) == (root / "two.wav").read_bytes()
        request(remote, "volume", 0.25)
        request(remote, "select", a)
        audio_packet(listener)
        assert download(port, a, key) == (root / "one.flac").read_bytes()
        download(port, f"{a}/0/10000/pcm", "wrong", 403)
        download(port, f"{a}/1/10000/pcm", key, 416)
        download(port, f"{a}/0/30000/pcm", key, 416)
        # Fetch a future segment and a partial final segment without seeking playback.
        ahead = download(port, f"{a}/0/15000/pcm", key)
        assert len(ahead) == 10 * 48000 * 4 and any(ahead)
        assert len(download(port, f"{a}/0/28500/pcm", key)) == 1500 * 48 * 4
        assert request(remote, "state")["position"] < 15000
        request(listener, "buffered", a)
        # Once the native decoder takes over, control snapshots continue but PCM stops.
        receive(listener, "state", lambda e: e["playing"])
        request(remote, "seek", 5000)
        assert request(remote, "state")["position"] >= 5000
        send(listener, "buffered", None)
        audio_packet(listener)
        assert request(remote, "output", "browser")["here"]
        download(port, a, key, 403)
        audio_packet(remote)
        remote.close()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            frame = listener.recv()
            if isinstance(frame, str) and json.loads(frame).get("target") == "server":
                break
        else:
            raise TimeoutError("release browser output")
        assert not request(listener, "state")["playing"]
        # A collaboration belongs to each artist, while the original credit
        # remains available to the player and existing exact filters.
        credit = "The Weeknd, JENNIE & Lily Rose Depp"
        for i, name in enumerate([credit, "JENNIE (feat. AC/DC)", "King Gizzard & The Lizard Wizard",
                                  "Tyler, The Creator x JENNIE", "Guest; guest"]):
            extra = ["-metadata", "artists=The Weeknd"] if i == 0 else []
            subprocess.run(ffmpeg + ["anullsrc", "-t", "0.2", "-metadata", "artist=" + name,
                                     *extra, root / f"test-{i}.flac"], check=True)
        send(listener, "rescan")
        receive(listener, "scan", lambda e: not e["running"] and e["count"] == 7)
        groups = request(listener, "groups", {"by": "artist"})["items"]
        counts = {group["name"]: group["count"] for group in groups}
        assert credit not in counts and counts["JENNIE"] == 3 and counts["Guest"] == 1
        assert counts["King Gizzard & The Lizard Wizard"] == counts["Tyler, The Creator"] == 1
        assert counts["AC/DC"] == 1
        song = request(listener, "search", {"artist": "lily rose depp"})["items"][0]
        assert song["artist"] == credit and song["artists"] == ["The Weeknd", "JENNIE", "Lily Rose Depp"]
        assert request(listener, "search", {"artist": credit})["total"] == 1

        request(listener, "clear")
        current = request(listener, "state")["id"]
        assert not request(listener, "queue")["autoQueue"]
        request(listener, "autoQueue", True)
        mix = request(listener, "queue")["autoIds"]
        assert len(set(mix)) == 5 and current not in mix
        request(listener, "enqueue", mix[-1])
        queue = request(listener, "queue")
        assert queue["ids"] == [mix[-1]] and mix[-1] not in queue["autoIds"]
        request(listener, "autoQueue", False)
        queue = request(listener, "queue")
        assert queue["ids"] == [mix[-1]] and not queue["autoIds"]
        request(listener, "autoQueue", True)
        request(listener, "playList", [a, b])
        assert not request(listener, "state")["stopAfterQueue"]
        request(listener, "next")
        assert request(listener, "state")["id"] == b
        first_pick = request(listener, "queue")["autoIds"][0]
        request(listener, "next")
        assert request(listener, "state")["id"] == first_pick
        assert first_pick not in request(listener, "queue")["autoIds"]
        request(listener, "previous")
        assert request(listener, "state")["id"] == b
        request(listener, "stopAfterQueue", True)
        assert not request(listener, "queue")["autoQueue"]
        listener.close()
    finally:
        server.terminate()
        code = server.wait(timeout=5)
    if os.name != "nt":
        assert code == 0, code
        saved_collection = json.loads((root / "collection.json").read_text())
        assert saved_collection["profiles"][a]["rating"] == 5
        assert saved_collection["playlists"][saved["id"]]["name"] == "Best"


with tempfile.TemporaryDirectory() as directory:
    test(pathlib.Path(directory))
