@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
node ig-bg.js --chrome %*
pause
