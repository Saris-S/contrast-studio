Unicode True
!include "MUI2.nsh"
!include "LogicLib.nsh"
!define APP "Contrast Studio"
!define REG "Software\Microsoft\Windows\CurrentVersion\Uninstall\ContrastStudio"
!define WEBVIEW "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "${APP}"
OutFile "${DEST}"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
RequestExecutionLevel user
SetCompressor /SOLID zlib
VIProductVersion "${VERSION}.0"
VIAddVersionKey "CompanyName" "Contrast Studio contributors"
VIAddVersionKey "FileDescription" "Contrast Studio installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Contrast Studio contributors"
!define MUI_ICON "icons\icon.ico"
!define MUI_UNICON "icons\icon.ico"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"

Section "Contrast Studio"
  SetRegView 32
  ReadRegStr $0 HKLM "${WEBVIEW}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEW}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File /oname=WebView2.exe "${BOOTSTRAP}"
    ExecWait '"$PLUGINSDIR\WebView2.exe" /silent /install' $1
    ${If} $1 != 0
      MessageBox MB_ICONSTOP "Microsoft Edge WebView2 / $1" /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
  SetOutPath "$INSTDIR"
  File /r "${SOURCE}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\${APP}.exe"
  WriteRegStr HKCU "${REG}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${REG}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REG}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REG}" "DisplayIcon" "$INSTDIR\${APP}.exe"
  WriteRegStr HKCU "${REG}" "Publisher" "Contrast Studio contributors"
  WriteRegStr HKCU "${REG}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${REG}" "NoModify" 1
  WriteRegDWORD HKCU "${REG}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetRegView 32
  ReadRegStr $0 HKCU "${REG}" "InstallLocation"
  ${If} $0 == $INSTDIR
    Delete "$SMPROGRAMS\${APP}.lnk"
    DeleteRegKey HKCU "${REG}"
  ${EndIf}
  !include "${MANIFEST}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
