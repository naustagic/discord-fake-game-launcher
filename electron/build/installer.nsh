!define DFGL_ENABLE_TEMP_REDIRECT

!include "FileFunc.nsh"
!include "nsDialogs.nsh"
!if /FileExists "${BUILD_RESOURCES_DIR}\space-requirements.nsh"
  !include "${BUILD_RESOURCES_DIR}\space-requirements.nsh"
!endif
!ifndef DFGL_REQ_TEMP_KB
  !define DFGL_REQ_TEMP_KB 430080
  !define DFGL_REQ_TEMP_LABEL "420.0 MB"
!endif
!ifndef DFGL_REQ_DEST_KB
  !define DFGL_REQ_DEST_KB 340992
  !define DFGL_REQ_DEST_LABEL "333.0 MB"
!endif

!ifndef BUILD_UNINSTALLER
!include "getProcessInfo.nsh"
Var pid
Var dfglHasValidPrevInstall
Var dfglDriveDialog
Var dfglDriveListBox
Var dfglDriveLetters
Var dfglDriveCount

; Formats KB (in $R5) into "X.Y MB" or "X.Y GB" in $R6
!macro dfglFormatKb KB_VAR OUT_VAR
  Push $0
  Push $1
  Push $2
  System::Int64Op ${KB_VAR} >= 1048576
  Pop $0
  ${If} $0 == 1
    System::Int64Op ${KB_VAR} * 10
    Pop $0
    System::Int64Op $0 / 1048576
    Pop $0
    System::Int64Op $0 / 10
    Pop $1
    System::Int64Op $0 % 10
    Pop $2
    StrCpy ${OUT_VAR} "$1.$2 GB"
  ${Else}
    System::Int64Op ${KB_VAR} * 10
    Pop $0
    System::Int64Op $0 / 1024
    Pop $0
    System::Int64Op $0 / 10
    Pop $1
    System::Int64Op $0 % 10
    Pop $2
    StrCpy ${OUT_VAR} "$1.$2 MB"
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
!macroend

!ifdef DFGL_ENABLE_TEMP_REDIRECT
; Tests whether a fixed drive allows creating and deleting a probe file in X:\DFGL-Setup-Temp
Function dfglTestDriveWritable
  Exch $R0 ; drive letter e.g. "F"
  Push $R1
  StrCpy $R1 "$R0:\DFGL-Setup-Temp"
  CreateDirectory "$R1"
  ClearErrors
  FileOpen $0 "$R1\.dfgl-probe" w
  ${If} ${Errors}
    StrCpy $R0 "0"
    RMDir "$R1"
    Pop $R1
    Exch $R0
    Return
  ${EndIf}
  FileWrite $0 "ok"
  FileClose $0
  Delete "$R1\.dfgl-probe"
  RMDir "$R1"
  StrCpy $R0 "1"
  Pop $R1
  Exch $R0
FunctionEnd
!endif

!macro dfglShowDestSpaceError DRIVE REQ_LABEL AVAIL_KB MISSING_KB
  !insertmacro dfglFormatKb ${AVAIL_KB} $R6
  !insertmacro dfglFormatKb ${MISSING_KB} $R7
  ${If} ${Silent}
    SetErrorLevel 2
    Abort
  ${EndIf}
  ${If} $LANGUAGE == 1046
    MessageBox MB_OK|MB_ICONSTOP "Espaço insuficiente na unidade ${DRIVE} para instalar o aplicativo.$\r$\n$\r$\nNecessário: ${REQ_LABEL}$\r$\nDisponível: $R6$\r$\nFaltam: $R7$\r$\n$\r$\nEscolha outro disco ou pasta de destino."
  ${ElseIf} $LANGUAGE == 1034
  ${OrIf} $LANGUAGE == 3082
    MessageBox MB_OK|MB_ICONSTOP "Espacio insuficiente en la unidad ${DRIVE} para instalar la aplicación.$\r$\n$\r$\nNecesario: ${REQ_LABEL}$\r$\nDisponible: $R6$\r$\nFaltan: $R7$\r$\n$\r$\nElige otra unidad o carpeta de destino."
  ${Else}
    MessageBox MB_OK|MB_ICONSTOP "Not enough free disk space on drive ${DRIVE} to install the application.$\r$\n$\r$\nRequired: ${REQ_LABEL}$\r$\nAvailable: $R6$\r$\nMissing: $R7$\r$\n$\r$\nChoose another drive or destination folder."
  ${EndIf}
  SetErrorLevel 2
  Abort
!macroend

!macro dfglCheckDestSpace PATH_VAR REQ_KB REQ_LABEL
  StrCpy $R1 "${PATH_VAR}" 3
  StrCpy $R2 "${PATH_VAR}" 1 1
  ${If} $R2 == ":"
    ClearErrors
    ${DriveSpace} "$R1" "/D=F /S=K" $R0
    ${IfNot} ${Errors}
      ${If} $R0 != ""
        System::Int64Op $R0 < ${REQ_KB}
        Pop $R3
        ${If} $R3 == 1
          System::Int64Op ${REQ_KB} - $R0
          Pop $R4
          !insertmacro dfglShowDestSpaceError "$R1" "${REQ_LABEL}" "$R0" "$R4"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Handles insufficient TEMP space by finding the best local fixed writable drive and relaunching once
Function dfglHandleTempSpace
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7

  StrCpy $R1 "$TEMP" 3
  StrCpy $R2 "$TEMP" 1 1
  ${If} $R2 != ":"
    Goto done
  ${EndIf}

  ClearErrors
  ${DriveSpace} "$R1" "/D=F /S=K" $R0
  ${If} ${Errors}
  ${OrIf} $R0 == ""
    Goto done
  ${EndIf}

  System::Int64Op $R0 >= ${DFGL_REQ_TEMP_KB}
  Pop $0
  ${If} $0 == 1
    Goto done
  ${EndIf}

  ${If} ${Silent}
    SetErrorLevel 2
    Abort
  ${EndIf}

!ifndef DFGL_ENABLE_TEMP_REDIRECT
  !insertmacro dfglFormatKb $R0 $R6
  System::Int64Op ${DFGL_REQ_TEMP_KB} - $R0
  Pop $R4
  !insertmacro dfglFormatKb $R4 $R7
  ${If} $LANGUAGE == 1046
    MessageBox MB_OK|MB_ICONSTOP "Espaço insuficiente para arquivos temporários na unidade $R1$\r$\n$\r$\nNecessário: ${DFGL_REQ_TEMP_LABEL}$\r$\nDisponível em $R1: $R6 (faltam $R7)$\r$\n$\r$\nLibere pelo menos $R7 na unidade $R1 e tente novamente."
  ${ElseIf} $LANGUAGE == 1034
  ${OrIf} $LANGUAGE == 3082
    MessageBox MB_OK|MB_ICONSTOP "Espacio insuficiente para archivos temporales en la unidad $R1$\r$\n$\r$\nNecesario: ${DFGL_REQ_TEMP_LABEL}$\r$\nDisponible en $R1: $R6 (faltan $R7)$\r$\n$\r$\nLibera al menos $R7 en la unidad $R1 e inténtalo de nuevo."
  ${Else}
    MessageBox MB_OK|MB_ICONSTOP "Not enough temporary disk space on drive $R1$\r$\n$\r$\nRequired: ${DFGL_REQ_TEMP_LABEL}$\r$\nAvailable on $R1: $R6 (missing $R7)$\r$\n$\r$\nFree at least $R7 on drive $R1 and try again."
  ${EndIf}
  SetErrorLevel 2
  Abort
!else
  ; Check loop guard
  StrCpy $0 ""
  System::Call 'Kernel32::GetEnvironmentVariableW(t "DFGL_TEMP_REDIRECTED", t .r0, i 16)'
  ${If} $0 == "1"
    Goto done
  ${EndIf}

  ; Enumerate fixed drives A..Z to find best redirect candidate and build diagnostic list
  StrCpy $1 ""     ; best drive letter
  StrCpy $2 "0"    ; best drive free KB
  StrCpy $3 ""     ; formatted summary of all fixed drives
  StrCpy $4 "$INSTDIR" 1
  StrCpy $5 65     ; 'A'

  ${DoWhile} $5 <= 90
    IntFmt $6 "%c" $5
    System::Call 'Kernel32::GetDriveTypeW(t "$6:\") i .r7'
    ${If} $7 == 3 ; DRIVE_FIXED
      ClearErrors
      ${DriveSpace} "$6:\" "/D=F /S=K" $R3
      ${IfNot} ${Errors}
      ${AndIf} $R3 != ""
        !insertmacro dfglFormatKb $R3 $R6
        StrCpy $3 "$3$6:\ ($R6)  "
        ${If} $6 != $R2
          System::Int64Op $R3 >= ${DFGL_REQ_TEMP_KB}
          Pop $R4
          ${If} $R4 == 1
            Push $6
            Call dfglTestDriveWritable
            Pop $R4
            ${If} $R4 == "1"
              System::Int64Op $R3 > $2
              Pop $R5
              ${If} $R5 == 1
                StrCpy $1 $6
                StrCpy $2 $R3
              ${Else}
                System::Int64Op $R3 == $2
                Pop $R5
                ${If} $R5 == 1
                ${AndIf} $6 != $4
                ${AndIf} $1 == $4
                  StrCpy $1 $6
                  StrCpy $2 $R3
                ${EndIf}
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    IntOp $5 $5 + 1
  ${Loop}

  !insertmacro dfglFormatKb $R0 $R6
  System::Int64Op ${DFGL_REQ_TEMP_KB} - $R0
  Pop $R4
  !insertmacro dfglFormatKb $R4 $R7

  ${If} $1 == ""
    ${If} $LANGUAGE == 1046
      MessageBox MB_OK|MB_ICONSTOP "Espaço insuficiente para arquivos temporários na unidade $R1$\r$\n$\r$\nNecessário: ${DFGL_REQ_TEMP_LABEL}$\r$\nDisponível em $R1: $R6 (faltam $R7)$\r$\nDiscos fixos encontrados: $3$\r$\n$\r$\nNenhum outro disco fixo possui espaço suficiente. Libere pelo menos $R7 na unidade $R1 e tente novamente."
    ${ElseIf} $LANGUAGE == 1034
    ${OrIf} $LANGUAGE == 3082
      MessageBox MB_OK|MB_ICONSTOP "Espacio insuficiente para archivos temporales en la unidad $R1$\r$\n$\r$\nNecesario: ${DFGL_REQ_TEMP_LABEL}$\r$\nDisponible en $R1: $R6 (faltan $R7)$\r$\nDiscos fijos encontrados: $3$\r$\n$\r$\nNingún otro disco fijo tiene espacio suficiente. Libera al menos $R7 en la unidad $R1 e inténtalo de nuevo."
    ${Else}
      MessageBox MB_OK|MB_ICONSTOP "Not enough temporary disk space on drive $R1$\r$\n$\r$\nRequired: ${DFGL_REQ_TEMP_LABEL}$\r$\nAvailable on $R1: $R6 (missing $R7)$\r$\nFixed drives found: $3$\r$\n$\r$\nNo other fixed drive has enough free space. Free at least $R7 on drive $R1 and try again."
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}

  !insertmacro dfglFormatKb $2 $R8
  ${If} $LANGUAGE == 1046
    MessageBox MB_YESNO|MB_ICONQUESTION "A unidade $R1 tem pouco espaço livre para arquivos temporários (disponível: $R6; necessário: ${DFGL_REQ_TEMP_LABEL}).$\r$\n$\r$\nPara continuar, o instalador usará temporariamente o disco $1:\ ($R8 livres) e apagará tudo ao final.$\r$\n$\r$\nDeseja continuar?" IDYES doRedirect
  ${ElseIf} $LANGUAGE == 1034
  ${OrIf} $LANGUAGE == 3082
    MessageBox MB_YESNO|MB_ICONQUESTION "La unidad $R1 tiene poco espacio libre para archivos temporales (disponible: $R6; necesario: ${DFGL_REQ_TEMP_LABEL}).$\r$\n$\r$\nPara continuar, el instalador usará temporalmente el disco $1:\ ($R8 libres) y borrará todo al finalizar.$\r$\n$\r$\n¿Deseas continuar?" IDYES doRedirect
  ${Else}
    MessageBox MB_YESNO|MB_ICONQUESTION "Drive $R1 is low on temporary disk space (available: $R6; required: ${DFGL_REQ_TEMP_LABEL}).$\r$\n$\r$\nTo continue, the installer will temporarily use drive $1:\ ($R8 free) and remove all temporary files when finished.$\r$\n$\r$\nDo you want to continue?" IDYES doRedirect
  ${EndIf}
  SetErrorLevel 2
  Abort

doRedirect:
  System::Call 'Kernel32::GetCurrentProcessId() i .r4'
  System::Call 'Kernel32::GetTickCount() i .r5'
  StrCpy $6 "$1:\DFGL-Setup-Temp\dfgl-$4-$5"
  CreateDirectory "$6"
  ClearErrors
  FileOpen $7 "$6\.dfgl-setup-temp" w
  ${If} ${Errors}
    RMDir "$6"
    RMDir "$1:\DFGL-Setup-Temp"
    SetErrorLevel 2
    Abort
  ${EndIf}
  FileWrite $7 "dfgl-temp"
  FileClose $7

  ${GetParameters} $R9
  System::Call 'Kernel32::SetEnvironmentVariableW(t "TEMP", t "$6")'
  System::Call 'Kernel32::SetEnvironmentVariableW(t "TMP", t "$6")'
  System::Call 'Kernel32::SetEnvironmentVariableW(t "DFGL_TEMP_REDIRECTED", t "1")'
  System::Call 'Kernel32::SetEnvironmentVariableW(t "DFGL_RELAUNCH_PID", t "$4")'
  System::Call 'Kernel32::SetEnvironmentVariableW(t "DFGL_RELAUNCH_EXE", t "$EXEPATH")'
  System::Call 'Kernel32::SetEnvironmentVariableW(t "DFGL_RELAUNCH_ARGS", t "$R9")'
  System::Call 'Kernel32::SetEnvironmentVariableW(t "DFGL_RELAUNCH_DIR", t "$6")'
  System::Call 'Kernel32::SetEnvironmentVariableW(t "DFGL_RELAUNCH_PARENT_DIR", t "$1:\DFGL-Setup-Temp")'

  ; Parent must exit before child starts so Windows releases ALLOW_ONLY_ONE_INSTALLER_INSTANCE mutex
  System::Call 'Shell32::ShellExecuteW(p 0, t "open", t "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe", t "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command Wait-Process -Id ([int]$$env:DFGL_RELAUNCH_PID) -ErrorAction SilentlyContinue; if ([string]::IsNullOrWhiteSpace($$env:DFGL_RELAUNCH_ARGS)) { Start-Process -FilePath $$env:DFGL_RELAUNCH_EXE -Wait } else { Start-Process -FilePath $$env:DFGL_RELAUNCH_EXE -ArgumentList $$env:DFGL_RELAUNCH_ARGS -Wait }; if ($$env:DFGL_RELAUNCH_DIR -and (Test-Path (Join-Path $$env:DFGL_RELAUNCH_DIR $\'.dfgl-setup-temp$\'))) { Remove-Item -LiteralPath $$env:DFGL_RELAUNCH_DIR -Recurse -Force -ErrorAction SilentlyContinue; if ($$env:DFGL_RELAUNCH_PARENT_DIR -and (Test-Path $$env:DFGL_RELAUNCH_PARENT_DIR) -and ((Get-ChildItem -LiteralPath $$env:DFGL_RELAUNCH_PARENT_DIR -Force | Measure-Object).Count -eq 0)) { Remove-Item -LiteralPath $$env:DFGL_RELAUNCH_PARENT_DIR -Force -ErrorAction SilentlyContinue } }", t "", i 0) p .r0'
  System::Int64Op $0 <= 32
  Pop $R8
  ${If} $R8 == 1
    ${If} ${FileExists} "$6\.dfgl-setup-temp"
      Delete "$6\.dfgl-setup-temp"
      RMDir /r "$6"
      RMDir "$1:\DFGL-Setup-Temp"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}

  Quit
!endif

done:
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro customInit
  StrCpy $dfglHasValidPrevInstall "0"

  ; Strip trailing backslash when path is longer than a drive root (e.g. C:\)
  StrLen $0 $INSTDIR
  ${If} $0 > 3
    StrCpy $1 $INSTDIR "" -1
    ${If} $1 == "\"
      StrCpy $INSTDIR $INSTDIR -1
    ${EndIf}
  ${EndIf}

  ; Accept $INSTDIR only if it ends with "\Discord Fake Game Launcher" (27 chars)
  StrLen $0 $INSTDIR
  ${If} $0 >= 28
    StrCpy $1 $INSTDIR "" -27
    StrCmp $1 "\Discord Fake Game Launcher" 0 +3
      StrCpy $dfglHasValidPrevInstall "1"
      Goto +2
      StrCpy $INSTDIR "$PROGRAMFILES64\Discord Fake Game Launcher"
  ${Else}
    StrCpy $INSTDIR "$PROGRAMFILES64\Discord Fake Game Launcher"
  ${EndIf}

  Call dfglHandleTempSpace

  ${If} ${Silent}
    !insertmacro dfglCheckDestSpace "$INSTDIR" ${DFGL_REQ_DEST_KB} "${DFGL_REQ_DEST_LABEL}"
  ${EndIf}
!macroend

; Drive selection page (expanded inside assistedInstaller.nsh after MUI2.nsh)
!macro customWelcomePage
  Page custom dfglDrivePageCreate dfglDrivePageLeave

Function dfglDrivePageCreate
  ${If} ${Silent}
  ${OrIf} $dfglHasValidPrevInstall == "1"
    Abort
  ${EndIf}

  ${GetParameters} $R9
  ClearErrors
  ${GetOptions} "$R9" "--updated" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}

  StrCpy $dfglDriveLetters ""
  StrCpy $dfglDriveCount 0

  nsDialogs::Create 1018
  Pop $dfglDriveDialog
  ${If} $dfglDriveDialog == error
    Abort
  ${EndIf}

  ${If} $LANGUAGE == 1046
    !insertmacro MUI_HEADER_TEXT "Escolher disco de instalação" "Selecione em qual disco deseja instalar o Discord Fake Game Launcher."
    ${NSD_CreateLabel} 0 0 100% 28u "Espaço necessário: ${DFGL_REQ_DEST_LABEL} no disco de destino (e ${DFGL_REQ_TEMP_LABEL} temporários — outro disco será usado automaticamente se necessário)."
  ${ElseIf} $LANGUAGE == 1034
  ${OrIf} $LANGUAGE == 3082
    !insertmacro MUI_HEADER_TEXT "Elegir unidad de instalación" "Selecciona en qué unidad deseas instalar Discord Fake Game Launcher."
    ${NSD_CreateLabel} 0 0 100% 28u "Espacio necesario: ${DFGL_REQ_DEST_LABEL} en la unidad de destino (y ${DFGL_REQ_TEMP_LABEL} temporales — se usará otra unidad automáticamente si hace falta)."
  ${Else}
    !insertmacro MUI_HEADER_TEXT "Choose installation drive" "Select which drive to install Discord Fake Game Launcher on."
    ${NSD_CreateLabel} 0 0 100% 28u "Required space: ${DFGL_REQ_DEST_LABEL} on destination drive (plus ${DFGL_REQ_TEMP_LABEL} temporary — another drive will be used automatically if needed)."
  ${EndIf}
  Pop $0

  ${NSD_CreateListBox} 0 34u 100% 96u ""
  Pop $dfglDriveListBox

  StrCpy $1 65 ; 'A'
  StrCpy $2 -1 ; best default index
  ${DoWhile} $1 <= 90
    IntFmt $3 "%c" $1
    System::Call 'Kernel32::GetDriveTypeW(t "$3:\") i .r4'
    ${If} $4 == 3 ; DRIVE_FIXED
      ClearErrors
      ${DriveSpace} "$3:\" "/D=F /S=K" $5
      ${IfNot} ${Errors}
      ${AndIf} $5 != ""
        !insertmacro dfglFormatKb $5 $R6
        System::Int64Op $5 >= ${DFGL_REQ_DEST_KB}
        Pop $6
        ${If} $6 == 1
          ${If} $LANGUAGE == 1046
            StrCpy $7 "Suficiente"
          ${ElseIf} $LANGUAGE == 1034
          ${OrIf} $LANGUAGE == 3082
            StrCpy $7 "Suficiente"
          ${Else}
            StrCpy $7 "Sufficient"
          ${EndIf}
          ${If} $3 == "C"
          ${OrIf} $2 == -1
            StrCpy $2 $dfglDriveCount
          ${EndIf}
        ${Else}
          ${If} $LANGUAGE == 1046
            StrCpy $7 "Insuficiente"
          ${ElseIf} $LANGUAGE == 1034
          ${OrIf} $LANGUAGE == 3082
            StrCpy $7 "Insuficiente"
          ${Else}
            StrCpy $7 "Insufficient"
          ${EndIf}
        ${EndIf}
        ${If} $LANGUAGE == 1046
          ${NSD_LB_AddString} $dfglDriveListBox "$3:\  —  $R6 livres  ($7)"
        ${ElseIf} $LANGUAGE == 1034
        ${OrIf} $LANGUAGE == 3082
          ${NSD_LB_AddString} $dfglDriveListBox "$3:\  —  $R6 libres  ($7)"
        ${Else}
          ${NSD_LB_AddString} $dfglDriveListBox "$3:\  —  $R6 free  ($7)"
        ${EndIf}
        StrCpy $dfglDriveLetters "$dfglDriveLetters$3"
        IntOp $dfglDriveCount $dfglDriveCount + 1
      ${EndIf}
    ${EndIf}
    IntOp $1 $1 + 1
  ${Loop}

  ; Fail-open if drive enumeration returned nothing
  ${If} $dfglDriveCount == 0
    Abort
  ${EndIf}

  ${If} $2 == -1
    StrCpy $2 0
  ${EndIf}
  SendMessage $dfglDriveListBox ${LB_SETCURSEL} $2 0

  nsDialogs::Show
FunctionEnd

Function dfglDrivePageLeave
  SendMessage $dfglDriveListBox ${LB_GETCURSEL} 0 0 $0
  ${If} $0 < 0
    StrCpy $0 0
  ${EndIf}
  StrCpy $1 $dfglDriveLetters 1 $0
  ${If} $1 == ""
    Return
  ${EndIf}

  ClearErrors
  ${DriveSpace} "$1:\" "/D=F /S=K" $2
  ${IfNot} ${Errors}
  ${AndIf} $2 != ""
    System::Int64Op $2 < ${DFGL_REQ_DEST_KB}
    Pop $3
    ${If} $3 == 1
      !insertmacro dfglFormatKb $2 $R6
      System::Int64Op ${DFGL_REQ_DEST_KB} - $2
      Pop $4
      !insertmacro dfglFormatKb $4 $R7
      ${If} $LANGUAGE == 1046
        MessageBox MB_OK|MB_ICONEXCLAMATION "O disco $1:\ não tem espaço suficiente para a instalação.$\r$\n$\r$\nNecessário: ${DFGL_REQ_DEST_LABEL}$\r$\nDisponível: $R6 (faltam $R7)$\r$\n$\r$\nSelecione outro disco."
      ${ElseIf} $LANGUAGE == 1034
      ${OrIf} $LANGUAGE == 3082
        MessageBox MB_OK|MB_ICONEXCLAMATION "La unidad $1:\ no tiene espacio suficiente para la instalación.$\r$\n$\r$\nNecesario: ${DFGL_REQ_DEST_LABEL}$\r$\nDisponible: $R6 (faltan $R7)$\r$\n$\r$\nSelecciona otra unidad."
      ${Else}
        MessageBox MB_OK|MB_ICONEXCLAMATION "Drive $1:\ does not have enough free space for installation.$\r$\n$\r$\nRequired: ${DFGL_REQ_DEST_LABEL}$\r$\nAvailable: $R6 (missing $R7)$\r$\n$\r$\nPlease select another drive."
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}

  ${If} $1 == "C"
    StrCpy $INSTDIR "$PROGRAMFILES64\${APP_FILENAME}"
  ${Else}
    StrCpy $INSTDIR "$1:\${APP_FILENAME}"
  ${EndIf}
FunctionEnd
!macroend

!macro customPageAfterChangeDir
  Page custom dfglValidateDestPage

Function dfglValidateDestPage
  ; Strip trailing backslash when longer than drive root (e.g. F:\Jogos\ -> F:\Jogos)
  StrLen $0 $INSTDIR
  ${If} $0 > 3
    StrCpy $1 $INSTDIR "" -1
    ${If} $1 == "\"
      StrCpy $INSTDIR $INSTDIR -1
    ${EndIf}
  ${EndIf}

  ; Block UNC network paths (\\server\share)
  StrCpy $1 $INSTDIR 2
  ${If} $1 == "\\"
    ${If} $LANGUAGE == 1046
      MessageBox MB_OK|MB_ICONSTOP "Caminhos de rede (\\servidor\pasta) não são suportados para instalação:$\r$\n$INSTDIR$\r$\n$\r$\nEscolha uma pasta em um disco local."
    ${ElseIf} $LANGUAGE == 1034
    ${OrIf} $LANGUAGE == 3082
      MessageBox MB_OK|MB_ICONSTOP "No se admiten rutas de red (\\servidor\carpeta) para la instalación:$\r$\n$INSTDIR$\r$\n$\r$\nElige una carpeta en una unidad local."
    ${Else}
      MessageBox MB_OK|MB_ICONSTOP "Network paths (\\server\share) are not supported for installation:$\r$\n$INSTDIR$\r$\n$\r$\nPlease choose a folder on a local drive."
    ${EndIf}
    SendMessage $HWNDPARENT 0x408 -1 0
    Abort
  ${EndIf}

  ; Ensure $INSTDIR always ends with "\Discord Fake Game Launcher" without double-nesting
  StrLen $0 $INSTDIR
  ${If} $0 >= 28
    StrCpy $1 $INSTDIR "" -27
    StrCmp $1 "\${APP_FILENAME}" dfglDestOk 0
  ${EndIf}

  StrCpy $1 $INSTDIR "" -1
  ${If} $1 == "\"
    StrCpy $INSTDIR "$INSTDIR${APP_FILENAME}"
  ${Else}
    StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
  ${EndIf}

dfglDestOk:
  Abort
FunctionEnd
!macroend

!macro customCheckAppRunning
  ; Check destination drive free space before extracting/copying files
  !insertmacro dfglCheckDestSpace "$INSTDIR" ${DFGL_REQ_DEST_KB} "${DFGL_REQ_DEST_LABEL}"

  ; Prevent overwriting an existing unrelated folder (only on non-silent, non-updated installs)
  ${GetParameters} $R9
  ClearErrors
  ${GetOptions} "$R9" "--updated" $0
  ${If} ${Errors}
  ${AndIfNot} ${Silent}
    ${If} ${FileExists} "$INSTDIR\*.*"
      ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${AndIfNot} ${FileExists} "$INSTDIR\Uninstall ${APP_FILENAME}.exe"
      ${AndIfNot} ${FileExists} "$INSTDIR\resources\app.asar"
      ${AndIfNot} ${FileExists} "$INSTDIR\resources\dummygame\*.*"
        FindFirst $R3 $R4 "$INSTDIR\*.*"
        ${DoWhile} $R4 != ""
          ${If} $R4 != "."
          ${AndIf} $R4 != ".."
            FindClose $R3
            ${If} $LANGUAGE == 1046
              MessageBox MB_OK|MB_ICONEXCLAMATION "A pasta escolhida já contém arquivos de outro programa:$\r$\n$INSTDIR$\r$\n$\r$\nEscolha uma pasta vazia ou exclusiva para o Discord Fake Game Launcher."
            ${ElseIf} $LANGUAGE == 1034
            ${OrIf} $LANGUAGE == 3082
              MessageBox MB_OK|MB_ICONEXCLAMATION "La carpeta elegida ya contiene archivos de otro programa:$\r$\n$INSTDIR$\r$\n$\r$\nElige una carpeta vacía o exclusiva para Discord Fake Game Launcher."
            ${Else}
              MessageBox MB_OK|MB_ICONEXCLAMATION "The selected folder already contains files from another program:$\r$\n$INSTDIR$\r$\n$\r$\nPlease choose an empty or dedicated folder for Discord Fake Game Launcher."
            ${EndIf}
            Abort
          ${EndIf}
          FindNext $R3 $R4
        ${Loop}
        FindClose $R3
      ${EndIf}
    ${EndIf}
  ${EndIf}

  !insertmacro _CHECK_APP_RUNNING
!macroend
!endif
