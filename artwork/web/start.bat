@echo off
rem 卒論作品（ブラウザ版）を起動する。このウィンドウは体験中は閉じない。
cd /d "%~dp0"
start "" "http://localhost:8765/"
python serve.py 8765
