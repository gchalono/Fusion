# FNXC:AutonomousRunBrowser 2026-12-23-19:48:
# Drives the production bridge_pipe (extracted verbatim from RELAY_SOURCE by browser.test.ts) over real loopback TCP.
# A close with SO_LINGER 0 sends a genuine RST, so browser-side resets and upstream (app) failures are reproduced exactly, without a sandbox or timing assumptions.
import errno, json, os, socket, stat, sys, threading, time
ns = {"errno": errno, "json": json, "os": os, "socket": socket, "stat": stat, "threading": threading, "time": time, "cfg": {}}
exec(open(sys.argv[1]).read(), ns)

def pair():
    srv = socket.socket(); srv.bind(("127.0.0.1", 0)); srv.listen(1)
    peer = socket.create_connection(srv.getsockname())
    relay_side, _ = srv.accept(); srv.close()
    return relay_side, peer

def reset(sock):
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, (1).to_bytes(4, "little") + (0).to_bytes(4, "little"))
    sock.close()

def run(scenario):
    ns["faults"].update({k: 0 for k in ns["faults"]})
    ns["active"] = 1
    client_relay, browser = pair()
    upstream_relay, app = pair()
    t = threading.Thread(target=ns["bridge_pipe"], args=(client_relay, upstream_relay), daemon=True)
    t.start()
    browser.sendall(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n")
    request = app.recv(65536)
    received = b""
    if scenario == "complete":
        app.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"); app.close()
        while True:
            chunk = browser.recv(65536)
            if not chunk: break
            received += chunk
        browser.close()
    elif scenario == "browser-reset":
        reset(browser)
        time.sleep(0.05); app.close()
    elif scenario == "browser-reset-during-response":
        stop = threading.Event()
        def stream():
            try:
                while not stop.is_set(): app.sendall(b"x" * 65536)
            except OSError:
                pass
        s = threading.Thread(target=stream, daemon=True); s.start()
        browser.recv(1024); reset(browser)
        t.join(30); stop.set(); app.close()
    elif scenario == "app-disconnect-before-response":
        reset(app)
        browser.close()
    elif scenario == "interrupted-response":
        app.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial")
        reset(app)
        browser.close()
    t.join(30)
    return {"scenario": scenario, "finished": not t.is_alive(), "forwarded": request.startswith(b"GET / "), "received": received.decode(), "faults": dict(ns["faults"]), "active": ns["active"]}

print(json.dumps([run(s) for s in sys.argv[2:]]))
