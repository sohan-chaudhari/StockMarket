"""Static dev server for StockMarket/fronted that disables browser caching.

python -m http.server lets browsers keep old HTML/CSS/JS, so edits looked
"not applied" until a hard refresh. This sends Cache-Control: no-store on
every response so each reload always gets the current files.

Usage: python serve_nocache.py <port> <directory>
"""
import functools
import http.server
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5510
    directory = sys.argv[2] if len(sys.argv) > 2 else "."
    handler = functools.partial(NoCacheHandler, directory=directory)
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print(f"Serving {directory} on http://127.0.0.1:{port} (no-cache)")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
