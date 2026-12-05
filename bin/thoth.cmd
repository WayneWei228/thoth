@echo off
rem thoth on Windows: runs bin\thoth.ts with THOTH_NODE, else the Node of the installer (scripts\install.ps1),
rem else the first node.exe on PATH. Never a bare "node": cmd.exe would look in the current folder first.
setlocal
set "THOTH_N=%THOTH_NODE%"
if not defined THOTH_N if exist "%USERPROFILE%\.local\share\claude-panel\node\node.exe" set "THOTH_N=%USERPROFILE%\.local\share\claude-panel\node\node.exe"
if not defined THOTH_N for /f "delims=" %%i in ('%SystemRoot%\System32\where.exe "$PATH:node.exe" 2^>nul') do if not defined THOTH_N set "THOTH_N=%%i"
if not defined THOTH_N (echo thoth: Node.js not found. Run the install command again. & exit /b 1)
rem Node 22.18+ runs the TypeScript files directly; an older Node cannot even read thoth.ts
"%THOTH_N%" -e "const[a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)" || (echo thoth: Node.js 22.18+ is needed. Run the install command again. & exit /b 1)
"%THOTH_N%" "%~dp0thoth.ts" %*
exit /b %ERRORLEVEL%
