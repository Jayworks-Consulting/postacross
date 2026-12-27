@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.13 or newer is required. Get it from https://nodejs.org & pause & exit /b 1)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" || (echo Your Node.js is too old. PostAcross needs 22.13 or newer from https://nodejs.org & pause & exit /b 1)
rem Open the browser a moment after the server, so the first page does not fail to load.
start "" /min cmd /c "ping -n 3 127.0.0.1 >nul & start http://localhost:3611"
node server.js
pause
