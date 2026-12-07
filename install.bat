@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\manage-plugin.ps1" -Action install
if %errorlevel% neq 0 (
    echo.
    echo [错误] 安装失败，请检查上方报错。
    pause
    exit /b 1
)

echo.
set /p ADD_CDP=是否为 Antigravity 快捷方式配置调试参数 (--remote-debugging-port=0)，以便在输入框底栏显示增强按钮？[Y/n] (直接回车为是): 
if /I "%ADD_CDP%"=="n" goto :done

echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\enable-cdp.ps1"

:done
echo.
echo 安装流程已完成！
echo 1. 请完全退出 Antigravity，然后从已配置调试参数的快捷方式重新打开；
echo 2. 在 Plugins 面板启用「提示词增强（agy-prompt-enhancer）」；
echo 3. 打开右侧扩展栏「... -> Extensions -> 提示词增强」填写模型 API 配置即可使用。
pause
