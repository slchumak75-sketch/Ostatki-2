; Установщик Windows x64 для «Вязальный Конструктор» (Knitting Studio).
; Собирается на Ubuntu в GitHub Actions: makensis -DVERSION=1.0.0 -DSRCEXE=... -DOUTFILE=...
Unicode true

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!ifndef SRCEXE
  !define SRCEXE "KnittingStudio.exe"
!endif
!ifndef OUTFILE
  !define OUTFILE "KnittingStudio_Setup.exe"
!endif

Name "Вязальный Конструктор ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\KnittingStudio"
InstallDirRegKey HKCU "Software\KnittingStudio" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Вязальный Конструктор"
VIAddVersionKey "FileDescription" "Установка программы «Вязальный Конструктор»"
VIAddVersionKey "FileVersion" "${VERSION}"

!include "MUI2.nsh"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

Function .onInit
  StrLen $0 $PROGRAMFILES
  StrCpy $1 $INSTDIR $0
  StrCmp $1 $PROGRAMFILES 0 check64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\KnittingStudio"
  Goto done
  check64:
  StrCmp $PROGRAMFILES64 "" done
  StrLen $0 $PROGRAMFILES64
  StrCpy $1 $INSTDIR $0
  StrCmp $1 $PROGRAMFILES64 0 done
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\KnittingStudio"
  done:
FunctionEnd

Section "Основная программа"
  SetOutPath "$INSTDIR"
  ClearErrors
  FileOpen $9 "$INSTDIR\.ks_write_test" w
  IfErrors 0 write_ok
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\KnittingStudio"
    SetOutPath "$INSTDIR"
    ClearErrors
    FileOpen $9 "$INSTDIR\.ks_write_test" w
    IfErrors 0 write_ok
    Abort "Не удалось записать в папку установки."
  write_ok:
  FileClose $9
  Delete "$INSTDIR\.ks_write_test"

  IfFileExists "$INSTDIR\KnittingStudio.exe" 0 file_free
  StrCpy $0 0
  retry_delete:
    ClearErrors
    Delete "$INSTDIR\KnittingStudio.exe"
    IfErrors 0 file_free
    IntOp $0 $0 + 1
    IntCmp $0 1 0 ask_user ask_user
    Sleep 800
    Goto retry_delete
  ask_user:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Программа «Вязальный Конструктор» сейчас запущена.$\n$\nЗакройте окно программы и нажмите «Повторить»." IDRETRY retry_delete
    Abort "Установка отменена: программа запущена."
  file_free:

  File "/oname=KnittingStudio.exe" "${SRCEXE}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\Вязальный Конструктор"
  CreateShortcut "$SMPROGRAMS\Вязальный Конструктор\Вязальный Конструктор.lnk" "$INSTDIR\KnittingStudio.exe"
  CreateShortcut "$SMPROGRAMS\Вязальный Конструктор\Удалить.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Вязальный Конструктор.lnk" "$INSTDIR\KnittingStudio.exe"
  WriteRegStr HKCU "Software\KnittingStudio" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "DisplayName" "Вязальный Конструктор ${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "Publisher" "Knitting Studio"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "DisplayIcon" "$INSTDIR\KnittingStudio.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "EstimatedSize" 8500
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\Вязальный Конструктор.lnk"
  Delete "$SMPROGRAMS\Вязальный Конструктор\Вязальный Конструктор.lnk"
  Delete "$SMPROGRAMS\Вязальный Конструктор\Удалить.lnk"
  RMDir "$SMPROGRAMS\Вязальный Конструктор"
  Delete "$INSTDIR\KnittingStudio.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KnittingStudio"
  DeleteRegKey HKCU "Software\KnittingStudio"
SectionEnd
