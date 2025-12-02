@echo off
echo ========================================
echo  Reset VS Experimental Instance
echo ========================================
echo.
echo This will clear the experimental instance and remove all test extensions.
echo.
pause

REM Find Visual Studio
set "VS_PATH=C:\Program Files\Microsoft Visual Studio\2022\Community"
if not exist "%VS_PATH%" set "VS_PATH=C:\Program Files\Microsoft Visual Studio\2022\Professional"
if not exist "%VS_PATH%" set "VS_PATH=C:\Program Files\Microsoft Visual Studio\2022\Enterprise"

REM Delete experimental instance folder
set "EXP_PATH=%LOCALAPPDATA%\Microsoft\VisualStudio\17.0_*Exp"
echo Removing experimental instance folders...
for /d %%i in (%EXP_PATH%) do (
    echo Deleting: %%i
    rmdir /s /q "%%i" 2>nul
)

echo.
echo Done! Run TestExtension.bat to rebuild and test.
pause
