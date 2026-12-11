@echo off
rem Starts SprintPilot in your browser. Needs Node.js 20 or newer; nothing else to install.
node "%~dp0src\web\server.js" %*
if errorlevel 1 pause
