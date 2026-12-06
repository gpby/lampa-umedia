"""Serve only the Lampa plugin on the home network; never proxy video."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from urllib.parse import urlsplit

PLUGIN = Path(__file__).with_name('umedia.js')


class Server(ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer's reverse DNS lookup can stall startup on provider networks.
        TCPServer.server_bind(self)
        self.server_name = 'umedia-plugin'
        self.server_port = self.server_address[1]


class Handler(BaseHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        self.serve(head=False)

    def do_HEAD(self):
        self.serve(head=True)

    def serve(self, head):
        if urlsplit(self.path).path != '/umedia.js':
            self.send_error(404)
            return
        data = PLUGIN.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', 'application/javascript; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        if not head:
            self.wfile.write(data)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8765)
    args = parser.parse_args()
    server = Server(('0.0.0.0', args.port), Handler)
    print(f'Плагин: http://<IP ноутбука>:{args.port}/umedia.js', flush=True)
    print('Остановка: Ctrl+C. Сервер отдаёт только JS, фильмы идут прямо с Umedia.', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
