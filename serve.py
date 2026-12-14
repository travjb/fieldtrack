"""Local dev server for FieldTrack.  Run:  py serve.py  then open http://localhost:8000

Forces correct MIME types (Windows' registry sometimes maps .js to text/plain,
which stops the service worker from registering) and disables HTTP caching so
edits show up on reload (the service worker still does the offline caching).
"""
import http.server
import os
import socketserver
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
os.chdir(os.path.dirname(os.path.abspath(__file__)))


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".webmanifest": "application/manifest+json",
        ".png": "image/png",
        ".json": "application/json",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


with Server(("", PORT), Handler) as httpd:
    print(f"FieldTrack running at http://localhost:{PORT}  (Ctrl+C to stop)")
    httpd.serve_forever()
