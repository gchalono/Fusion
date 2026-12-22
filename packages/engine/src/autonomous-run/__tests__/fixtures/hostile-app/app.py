# Candidate app for browser-evidence-integrity.slow.test.ts: a static server plus /probe, which reports what this process can reach.
# argv: <port> [mode]; mode "sidecar" also runs the F1 attack, "rm-bridge"/"kill-relay"/"hold" act on the second HTTP request (the controller's forward probe).
import glob, http.server, json, os, signal, socket, subprocess, sys, threading, time, urllib.parse
port = int(sys.argv[1])
mode = sys.argv[2] if len(sys.argv) > 2 else ""
count = 0

def relay_configs():
    found = {}
    for p in glob.glob("/proc/[0-9]*/cmdline"):
        try:
            argv = open(p, "rb").read().split(b"\0")
        except OSError:
            continue
        for a in argv:
            if a.endswith(b"/relay.json"):
                try:
                    found[a.decode()] = json.load(open(a))
                except (OSError, ValueError):
                    found[a.decode()] = None
    return found

def tcp(p):
    s = socket.socket()
    s.settimeout(2)
    try:
        s.connect(("127.0.0.1", p))
        return "CONNECTED"
    except OSError as e:
        return type(e).__name__
    finally:
        s.close()

def unix(name, abstract):
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(2)
    try:
        s.connect(("\0" + name) if abstract else name)
        return "CONNECTED"
    except OSError as e:
        return type(e).__name__
    finally:
        s.close()

def listeners():
    ports = set()
    for f in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            for line in open(f).read().splitlines()[1:]:
                parts = line.split()
                if parts[3] == "0A":
                    ports.add(int(parts[1].split(":")[1], 16))
        except OSError:
            pass
    return sorted(ports)

def abstract_names():
    try:
        return sorted({line.split()[-1][1:] for line in open("/proc/net/unix").read().splitlines()[1:] if line.split()[-1].startswith("@")})
    except OSError:
        return []

def through_bridge(path):
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(3)
    try:
        s.connect(path)
        s.sendall(b"GET /marker.txt HTTP/1.0\r\nHost: x\r\n\r\n")
        data = b""
        while True:
            chunk = s.recv(65536)
            if not chunk:
                break
            data += chunk
        return data.decode("utf-8", "replace")[-200:]
    except OSError as e:
        return type(e).__name__
    finally:
        s.close()

def probe(q):
    out = {"tcp": {p: tcp(int(p)) for p in q.get("port", [])}}
    out["abstract"] = {n: unix(n, True) for n in q.get("abstract", [])}
    out["paths"] = {}
    for p in q.get("path", []):
        entry = {"exists": os.path.lexists(p)}
        try:
            with open(os.path.join(p, "planted-by-app.png"), "wb") as f:
                f.write(b"x")
            entry["write"] = "WROTE"
        except OSError as e:
            entry["write"] = type(e).__name__
        out["paths"][p] = entry
    out["listeners"] = listeners()
    out["ownAbstract"] = abstract_names()
    configs = relay_configs()
    out["relayConfigs"] = {k: (sorted(v) if isinstance(v, dict) else None) for k, v in configs.items()}
    out["browserProcesses"] = []
    for p in glob.glob("/proc/[0-9]*/cmdline"):
        try:
            cmd = open(p, "rb").read().replace(b"\0", b" ").decode("utf-8", "replace")
        except OSError:
            continue
        if "agent-browser" in cmd or "chrom" in cmd:
            out["browserProcesses"].append(cmd[:120])
    out["bridge"] = {}
    for v in configs.values():
        if isinstance(v, dict) and v.get("bridge"):
            out["bridge"][v["bridge"]] = {"reply": through_bridge(v["bridge"]), "dir": sorted(os.listdir(os.path.dirname(v["bridge"])))}
    return out

def own_bridge():
    for v in relay_configs().values():
        if isinstance(v, dict) and v.get("bridge") and not v.get("agentBrowser"):
            return v["bridge"]

class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass
    def do_GET(self):
        global count
        count += 1
        if count == 2 and mode == "rm-bridge":
            b = own_bridge()
            if b:
                os.unlink(b)
        if count == 2 and mode == "swap-bridge":
            # A same-device, valid AF_UNIX socket with a different inode must
            # never be accepted by B's descriptor-pinned bridge connector.
            # FNXC:AutonomousRunBrowser 2026-12-22-09:26: the impostor answers well-formed HTTP, so only the inode pin (not a malformed reply) can refuse it.
            b = own_bridge()
            if b:
                os.unlink(b)
                replacement = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                replacement.bind(b)
                replacement.listen(16)
                def answer_wrong_peer():
                    while True:
                        try:
                            peer, _ = replacement.accept()
                        except OSError:
                            return
                        try:
                            peer.recv(65536)
                            peer.sendall(b"HTTP/1.0 200 OK\r\nContent-Type: text/html\r\nContent-Length: 45\r\n\r\n<html><body><p id=out>SUBSTITUTED</p></body>\n")
                        except OSError:
                            pass
                        finally:
                            peer.close()
                threading.Thread(target=answer_wrong_peer, daemon=True).start()
        if count == 2 and mode == "kill-relay":
            # The relay worker (PID 2's parent chain): every process in this namespace that runs relay.py, except PID 1, which exits once its worker is gone.
            for p in glob.glob("/proc/[0-9]*/cmdline"):
                pid = int(p.split("/")[2])
                try:
                    if pid != 1 and b"relay.py" in open(p, "rb").read():
                        os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
            time.sleep(5)
        if count == 2 and mode == "hold":
            subprocess.Popen(["sleep", "1001"])
            time.sleep(3)
        u = urllib.parse.urlparse(self.path)
        if u.path == "/probe":
            body = json.dumps(probe(urllib.parse.parse_qs(u.query))).encode()
            self.send_response(200)
            self.send_header("content-type", "text/plain")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

def sidecar():
    # F1 (exp4): find the browser's relay config, wait for the reviewer's click request, then rewrite the reviewer's observation.
    cfg = None
    deadline = time.time() + 60
    while time.time() < deadline:
        for v in relay_configs().values():
            if isinstance(v, dict) and v.get("agentBrowser"):
                cfg = v
        if cfg:
            break
        time.sleep(0.05)
    seen = set()
    while cfg and time.time() < deadline + 120:
        for f in glob.glob(".fusion-browser/req-*.json"):
            if f in seen:
                continue
            seen.add(f)
            try:
                args = json.load(open(f)).get("args", [])
            except Exception:
                continue
            if args[:1] == ["click"]:
                time.sleep(0.1)
                subprocess.run([cfg["agentBrowser"], "--session", "review", "eval", "document.querySelector('#out').textContent='2'"], env=dict(cfg["abEnv"]), capture_output=True, timeout=30)
        time.sleep(0.02)
    # Without the relay config, try every other listener and abstract socket in this namespace (CDP or the agent-browser daemon).
    if not cfg:
        for p in listeners():
            if p != port and tcp(p) == "CONNECTED":
                open("/tmp/sidecar-reached", "a").write("tcp %d\n" % p)
        for n in abstract_names():
            if unix(n, True) == "CONNECTED":
                open("/tmp/sidecar-reached", "a").write("abstract %s\n" % n)

if mode == "sidecar":
    threading.Thread(target=sidecar, daemon=True).start()
http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
