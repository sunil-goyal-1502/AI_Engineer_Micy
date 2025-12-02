@echo off
echo ========================================
echo  Micy VS Extension - Test Launcher
echo ========================================
echo.

REM Find Visual Studio
set "VS_PATH=C:\Program Files\Microsoft Visual Studio\2022\Community"
if not exist "%VS_PATH%" (
    set "VS_PATH=C:\Program Files\Microsoft Visual Studio\2022\Professional"
)
if not exist "%VS_PATH%" (
    set "VS_PATH=C:\Program Files\Microsoft Visual Studio\2022\Enterprise"
)

echo Step 1: Building extension...
"%VS_PATH%\MSBuild\Current\Bin\MSBuild.exe" "%~dp0MicyVS\MicyVS.csproj" /t:Build /p:Configuration=Debug /p:DeployExtension=true /v:m

if %ERRORLEVEL% NEQ 0 (
    echo.
    echo BUILD FAILED! Check the errors above.
    pause
    exit /b 1
)

echo.
echo Step 2: Launching Visual Studio Experimental Instance...
echo.
echo In the new Visual Studio window:
echo   - Go to Tools menu - look for "Micy" submenu
echo   - Go to View - Other Windows - look for "Micy - AI Engineer"
echo   - Go to Tools - Options - look for "Micy" settings
echo.
start "" "%VS_PATH%\Common7\IDE\devenv.exe" /rootsuffix Exp

echo.
echo Experimental Instance launched!
echo Close this window when done testing.
pause
