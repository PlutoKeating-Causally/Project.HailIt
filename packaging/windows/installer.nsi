Unicode true
!include MUI2.nsh
Name "HailIt"
OutFile "${OUT}"
; For this user only, so nobody has to be an administrator.
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\HailIt"
SetCompressor /SOLID lzma
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HailIt"
!define MUI_ICON "${ROOT}/hailit.ico"
!define MUI_UNICON "${ROOT}/hailit.ico"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\HailIt.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section
  ; The bots run a copy of the app outside this directory. What finds Node for them may be running now; it stays then.
  RMDir /r "$INSTDIR\app"
  SetOutPath "$INSTDIR"
  SetOverwrite try
  File /r "${ROOT}/node"
  SetOverwrite on
  File /r "${ROOT}/app"
  File "${ROOT}/hailit.ico"
  File "${ROOT}/HailIt.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\HailIt.lnk" "$INSTDIR\HailIt.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "HailIt"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Causally Inc."
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\hailit.ico"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section Uninstall
  System::Call 'kernel32::SetEnvironmentVariable(t "HAILIT_NO_DOWNLOAD", t "1")'
  nsExec::Exec '"$INSTDIR\node\node.exe" "$INSTDIR\app\node_modules\hailit\bin\hailit.mjs" leave --packaged'
  Delete "$SMPROGRAMS\HailIt.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
