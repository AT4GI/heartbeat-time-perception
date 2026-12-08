# 卒論作品（ブラウザ版）用のローカルサーバー。
# python -m http.server と同じだが、ブラウザが古いファイルを使い回さないように、毎回読み直させる。
# 使い方：このフォルダで  python serve.py  （start.bat から呼ばれる）
import functools
import http.server
import os
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == '__main__':
    here = os.path.dirname(os.path.abspath(__file__))
    handler = functools.partial(NoCacheHandler, directory=here)
    with http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler) as httpd:
        print(f'http://localhost:{PORT}/ で公開中（止めるときはこのウィンドウを閉じる）')
        httpd.serve_forever()
