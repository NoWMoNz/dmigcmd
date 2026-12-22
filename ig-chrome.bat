@echo off
cd /d "%~dp0"
node ig-bg.js --chrome %*
pause
