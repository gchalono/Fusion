#!/usr/bin/env node
// Dependency-free relay regression. The real sandbox boundary is separately tested.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const source = readFileSync("packages/engine/src/autonomous-run/browser.ts", "utf8");
const match = /const RELAY_SOURCE = String\.raw`([\s\S]*?)`;/m.exec(source);
if (!match) throw new Error("embedded browser relay missing");
const test = String.raw`
import sys, os, socket, stat, threading, tempfile, time, pathlib
src = sys.stdin.read()
compile(src, "<embedded-relay>", "exec")
start = src.index("faults = ")
end = src.index("def answers(url):", start)
cfg = {}
exec(compile(src[start:end], "<bridge-functions>", "exec"), globals())
with tempfile.TemporaryDirectory() as root:
    root = pathlib.Path(root)
    bridge = root / "bridge"
    bridge.mkdir()
    path = bridge / "app.sock"
    cfg["bridge"] = str(path)
    good = socket.socket(socket.AF_UNIX)
    good.bind(str(path))
    good.listen(64)
    bridge_identity = (os.stat(path).st_dev, os.stat(path).st_ino)
    peer = pinned_bridge()
    peer.close()
    print("PASS descriptor connect")
    os.unlink(path)
    bad = root / "other.sock"
    other = socket.socket(socket.AF_UNIX)
    other.bind(str(bad))
    other.listen(4)
    path.symlink_to(bad)
    try:
        pinned_bridge()
        raise AssertionError("symlink was accepted")
    except OSError:
        pass
    path.unlink()
    path.write_text("regular file")
    try:
        pinned_bridge()
        raise AssertionError("regular file was accepted")
    except OSError:
        pass
    path.unlink()
    os.mkfifo(path)
    try:
        pinned_bridge()
        raise AssertionError("FIFO was accepted")
    except OSError:
        pass
    path.unlink()
    path.mkdir()
    try:
        pinned_bridge()
        raise AssertionError("directory was accepted")
    except OSError:
        pass
    path.rmdir()
    substituted = socket.socket(socket.AF_UNIX)
    substituted.bind(str(path))
    substituted.listen(4)
    try:
        pinned_bridge()
        raise AssertionError("substituted same-filesystem socket was accepted")
    except OSError:
        pass
    substituted.close()
    path.unlink()
    print("PASS symlink/regular/FIFO/directory/same-device socket substitution refusal")
    # A pinned inode cannot be redirected to a replacement socket.
    for _ in range(30):
        a = socket.socket(socket.AF_UNIX)
        a.bind(str(path))
        a.listen(4)
        fd = os.open(path, os.O_PATH | os.O_NOFOLLOW)
        path.unlink()
        replacement = socket.socket(socket.AF_UNIX)
        replacement.bind(str(path))
        replacement.listen(4)
        p = socket.socket(socket.AF_UNIX)
        p.settimeout(0.2)
        try:
            p.connect("/proc/self/fd/%d" % fd)
            accepted, _ = a.accept()
            accepted.close()
        except OSError:
            pass
        finally:
            p.close()
            os.close(fd)
            a.close()
            replacement.close()
            path.unlink()
    print("PASS unlink/recreate pinned inode")
    # Run a real listener and saturate the fixed active-connection admission.
    IDLE_S = 0.6
    server = socket.socket(socket.AF_INET)
    server.bind(("127.0.0.1", 0))
    server.listen(128)
    held = []
    def upstream():
        a, b = socket.socketpair()
        held.append(b)
        return a
    serve(server, upstream)
    clients = []
    for _ in range(80):
        c = socket.socket(socket.AF_INET)
        c.connect(server.getsockname())
        clients.append(c)
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and status()["faults"]["capacity"] == 0:
        time.sleep(0.02)
    assert status()["faults"]["capacity"] > 0, status()
    assert status()["active"] <= 64, status()
    print("PASS active capacity and fault counting")
    for c in clients:
        c.close()
    for c in held:
        c.close()
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline and status()["active"] > 0:
        time.sleep(0.05)
    assert status()["active"] == 0, status()
    server.close()
    other.close()
    good.close()
    print("PASS idle cleanup")
    # An HTTP-like half-close of the request must preserve the full reply.
    IDLE_S = 3
    left, client = socket.socketpair()
    right, upstream_peer = socket.socketpair()
    client.settimeout(3)
    upstream_peer.settimeout(3)
    active = 1
    worker = threading.Thread(target=bridge_pipe, args=(left, right))
    worker.start()
    client.sendall(b"GET / HTTP/1.0\\r\\n\\r\\n")
    client.shutdown(socket.SHUT_WR)
    received = upstream_peer.recv(128)
    assert received == b"GET / HTTP/1.0\\r\\n\\r\\n", received
    upstream_peer.sendall(b"HTTP/1.0 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nOK")
    upstream_peer.shutdown(socket.SHUT_WR)
    response = b""
    while True:
        chunk = client.recv(128)
        if not chunk:
            break
        response += chunk
    worker.join(timeout=3)
    assert not worker.is_alive()
    assert response.endswith(b"\\r\\n\\r\\nOK"), response
    assert active == 0, active
    client.close()
    upstream_peer.close()
    print("PASS half-closed request retains full HTTP response")
`;
const run = spawnSync("python3", ["-c", test], { input: match[1], encoding: "utf8", timeout: 20_000 });
process.stdout.write(run.stdout || "");
process.stderr.write(run.stderr || "");
if (run.error) throw run.error;
process.exit(run.status ?? 1);
