#!/usr/bin/env python3
"""Фейковый Telegram Bot API + SOCKS5-прокси для сквозных тестов (только stdlib).

Запуск как модуль из e2e.py. Прокси отправляет ЛЮБОЙ запрошенный домен на локальный фейк-сервер
и запоминает, какой домен просили (проверяем, что бот отдаёт имя хоста прокси).
"""
import base64
import json
import re
import socket
import struct
import threading
import time
from email import message_from_bytes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Fake:
    def __init__(self):
        self.lock = threading.Condition()
        self.updates, self.calls, self.files = [], [], {}
        self.next_uid, self.next_mid = 1, 100
        self.admins = {}          # chat_id -> list of {status,user}
        self.member_count = {}
        self.socks_hosts = []

    def inject(self, upd):
        with self.lock:
            upd = dict(upd, update_id=self.next_uid)
            self.next_uid += 1
            self.updates.append(upd)
            self.lock.notify_all()


def make_handler(fake):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _send(self, obj, code=200, raw=None):
            body = raw if raw is not None else json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            return self.rfile.read(n)

        def do_GET(self):
            if self.path.startswith("/_calls"):
                with fake.lock:
                    return self._send(fake.calls)
            m = re.match(r"^/file/bot[^/]+/f/(.+)$", self.path)
            if m and m.group(1) in fake.files:
                return self._send(None, raw=fake.files[m.group(1)])
            self._send({"ok": False}, 404)

        def do_POST(self):
            raw = self._body()
            p = self.path
            if p == "/_inject":
                fake.inject(json.loads(raw))
                return self._send({})
            if p == "/_setfile":
                d = json.loads(raw)
                fake.files[d["id"]] = d["text"].encode("utf-8") if "text" in d else d["data"].encode("latin-1")
                return self._send({})
            if p == "/_config":
                d = json.loads(raw)
                fake.admins.update({int(k): v for k, v in d.get("admins", {}).items()})
                fake.member_count.update({int(k): v for k, v in d.get("member_count", {}).items()})
                return self._send({})
            if p == "/_hosts":
                return self._send(fake.socks_hosts)
            m = re.match(r"^/bot([^/]+)/(\w+)$", p)
            if not m:
                return self._send({"ok": False, "error_code": 404, "description": "nf"}, 404)
            method, params, files = m.group(2), {}, {}
            ct = self.headers.get("Content-Type", "")
            if ct.startswith("multipart/"):
                msg = message_from_bytes(("Content-Type: %s\r\n\r\n" % ct).encode() + raw)
                for part in msg.get_payload():
                    name = part.get_param("name", header="content-disposition")
                    fn = part.get_filename()
                    data = part.get_payload(decode=True)
                    if fn:
                        files[name] = {"name": fn, "size": len(data), "data_head": data[:8].hex(), "data_b64": base64.b64encode(data).decode()}
                    else:
                        v = data.decode("utf-8")
                        try:
                            v = json.loads(v) if v[:1] in "{[" else v
                        except ValueError:
                            pass
                        params[name] = v
            elif raw:
                params = json.loads(raw)
            rec = {"method": method, "params": params, "files": files, "t": time.time()}
            fake.calls.append(rec)
            res = self.result(method, params, files)
            rec["result"] = res if method != "getUpdates" else None
            return self._send({"ok": True, "result": res})

        def result(self, method, params, files):
            if method == "getMe":
                return {"id": 999, "is_bot": True, "username": "hsu_toster_bot", "first_name": "Toster"}
            if method == "getUpdates":
                off = params.get("offset") or 0
                end = time.time() + min(float(params.get("timeout", 0)), 1.0)
                with fake.lock:
                    while True:
                        out = [u for u in fake.updates if u["update_id"] >= off]
                        if out or time.time() >= end:
                            return out
                        fake.lock.wait(0.2)
            if method in ("sendMessage", "sendPhoto", "sendDocument", "editMessageText"):
                with fake.lock:
                    fake.next_mid += 1
                    mid = fake.next_mid
                return {"message_id": params.get("message_id", mid), "chat": {"id": params.get("chat_id")}}
            if method == "getFile":
                return {"file_id": params["file_id"], "file_path": "f/" + params["file_id"]}
            if method == "getChatAdministrators":
                return fake.admins.get(int(params["chat_id"]), [])
            if method == "getChatMemberCount":
                return fake.member_count.get(int(params["chat_id"]), 5)
            if method == "getChat":
                return {"id": params["chat_id"], "type": "supergroup"}
            return True
    return H


def socks_server(fake, target_port):
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", 0))
    srv.listen(50)

    def pipe(a, b):
        try:
            while True:
                d = a.recv(65536)
                if not d:
                    break
                b.sendall(d)
        except OSError:
            pass
        finally:
            for s in (a, b):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def serve(c):
        try:
            ver, n = c.recv(2)
            c.recv(n)
            c.sendall(b"\x05\x00")
            hdr = c.recv(4)
            assert hdr[1] == 1
            if hdr[3] == 3:
                ln = c.recv(1)[0]
                host = c.recv(ln).decode()
            else:
                host = "ip:" + repr(c.recv(4))
            c.recv(2)
            fake.socks_hosts.append(host)
            up = socket.create_connection(("127.0.0.1", target_port))
            c.sendall(b"\x05\x00\x00\x01" + b"\x00" * 4 + struct.pack(">H", 0))
            threading.Thread(target=pipe, args=(c, up), daemon=True).start()
            pipe(up, c)
        except Exception:
            c.close()

    def loop():
        while True:
            c, _ = srv.accept()
            threading.Thread(target=serve, args=(c,), daemon=True).start()
    threading.Thread(target=loop, daemon=True).start()
    return srv.getsockname()[1]


def start(port=0):
    fake = Fake()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), make_handler(fake))
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    socks_port = socks_server(fake, httpd.server_address[1])
    return fake, httpd.server_address[1], socks_port


if __name__ == "__main__":
    f, hp, sp = start()
    print("http", hp, "socks", sp)
    time.sleep(3600)
