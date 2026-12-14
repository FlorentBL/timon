; Windows installer hook (step 5.7.2).
;
; This file no longer REGISTERS the daemon service, and that is the point.
;
; It did until 12/09/2026, by calling `timon service install` from
; `customInstall`. At that instant no `timon.config.json` exists yet, so the
; CLI answered with the daemon's built-in defaults — which describe a developer
; machine. The registered task therefore ran the daemon on port 3000 with
; `app.enabled = false` and `profile = linux-desktop`: a service that serves no
; UI, on a port the desktop shell does not look at, while the first-run screen
; reported "the service is installed" and refused to install the real one.
;
; The installer cannot know those values. The shell decides them on the first
; launch (3010 / 3110, portable until the user says otherwise) and the first-run
; screen registers the service once they exist — with the right ports, the right
; profile and the durable runtime path. That screen already installs, already
; explains, and already blocks until the service answers. One place, informed,
; instead of two, one of them guessing.
;
; Uninstall still removes the task: whoever registered it, it must not outlive
; the application. `timon service uninstall` leaves TIMON_HOME — missions,
; agents, database — exactly where the user left it. The invariant is enforced
; in the CLI; it is repeated here because this file is far from the code that
; holds it. The CLI runs on the Node the package ships (resources\node), so no
; Node installation is required on the machine. The app's executable itself no
; longer runs as Node (RunAsNode fuse off): without that Node, only the direct
; cleanup below remains.
;
; The payload unpacks to ~500 MB over tens of thousands of files, and an install
; that crawls between two percents for minutes reads as a freeze — it was
; reported stuck at 60% on 12/09/2026. `installSection.nsh` opens on
; `SetDetailsPrint none`, and electron-builder's `Nsis7z::Extract` then
; `CopyFiles /SILENT` name no file: "Show details" opened on an empty box for
; the whole installation (29/11/2026). The details now say each step
; (timonDetail), the extraction lists its files (`Nsis7z::ExtractWithDetails`,
; timon-extract.nsh) and the move into place each entry it moves. They stay
; behind the "Show details" button (`hide`), the uninstaller's too: common.nsh
; sets `nevershow` for both. Every extracted file is listed, after the
; extraction and only in a visible installer, a few seconds for ~11 000 lines.
;
; A silent update started from the app (--timon-app-update) has no window: it
; writes its steps instead, one line each, to the progress file the app's
; elevated watcher created beside the installer and shows in its own window
; (update-installer.ts, update-steps.ts). Only an existing file is written to,
; and only lines of the closed list the watcher and the app accept.
!macro customHeader
  ShowInstDetails hide
  !ifdef BUILD_UNINSTALLER
    ShowUninstDetails hide
  !else
    ; No CRC pass over the whole installer before it starts (TODO #1273): it
    ; read the ~220 MB of the payload once more, a second or two of every
    ; update. An update from the app runs an installer whose sha256 the elevated
    ; watcher has just checked against the signed release list, and holds
    ; without write sharing while it runs (WINDOWS_WATCHER, update-installer.ts).
    ; What is given up: an installer downloaded by hand and damaged on the disk
    ; is no longer refused before it starts (https already guards the transfer).
    ; The uninstaller keeps its own check.
    CRCCheck off
    Var timonProgressFile
    Var timonProgressPercent
    ; Set once the service pause answered: said in the details, which .onInit cannot reach.
    Var timonServicePaused
    ; Where the extraction's own folder ends in a path: the details name each file from the installation.
    Var timonUnpackPrefix
    ; ${Locate}'s callback (timon-extract.nsh): one line per file the extraction wrote, which
    ; Nsis7z::ExtractWithDetails only counts in the status line. Locate runs in `textonly`
    ; (FileFunc.nsh), which keeps every line out of the list: `both` for this one, then back.
    Function timonListUnpacked
      Push $0
      StrCpy $0 $R9 "" $timonUnpackPrefix
      SetDetailsPrint both
      DetailPrint "Extracted: $0"
      SetDetailsPrint textonly
      Pop $0
      Push "go on"
    FunctionEnd
    ; Nsis7z::ExtractWithCallback's callback: completed then total bytes on the
    ; stack. The percentage is written when it changes, a hundred lines at most.
    Function timonExtractProgress
      Exch $0
      Exch
      Exch $1
      Push $2
      ${If} $1 != "0"
      ${AndIf} $1 != ""
        System::Int64Op $0 * 100
        Pop $2
        System::Int64Op $2 / $1
        Pop $2
        ${If} $2 > 100
          StrCpy $2 100
        ${EndIf}
        ${If} $2 != $timonProgressPercent
          StrCpy $timonProgressPercent $2
          !insertmacro timonProgress "extract $2"
        ${EndIf}
      ${EndIf}
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd
  !endif
!macroend

; One step for the details of a visible installer, nothing under /S.
!macro timonDetail TEXT
  ${IfNot} ${Silent}
    SetDetailsPrint both
    DetailPrint "${TEXT}"
  ${EndIf}
!macroend

; One line of the progress file, when the watcher made one (timonProgressInit).
; Opened and closed each time: the watcher reads it while it grows.
!macro timonProgress LINE
  !ifndef BUILD_UNINSTALLER
    ${If} $timonProgressFile != ""
      Push $0
      ClearErrors
      FileOpen $0 "$timonProgressFile" a
      ${IfNot} ${Errors}
        FileSeek $0 0 END
        FileWrite $0 "${LINE}$\r$\n"
        FileClose $0
      ${EndIf}
      ClearErrors
      Pop $0
    ${EndIf}
  !endif
!macroend

; The update from the app runs with /S --timon-app-update, from the update's
; folder, where the watcher already created `install-progress.txt` and holds
; it open. Nothing else writes a progress file: an installer run by hand, or
; by an administrator's deployment, has no watcher.
!macro timonProgressInit
  !ifndef BUILD_UNINSTALLER
    Push $0
    StrCpy $timonProgressFile ""
    StrCpy $timonProgressPercent ""
    StrCpy $timonServicePaused ""
    ${If} ${Silent}
      ${StdUtils.TestParameter} $0 "timon-app-update"
      ${If} $0 == "true"
      ${AndIf} ${FileExists} "$EXEDIR\install-progress.txt"
        StrCpy $timonProgressFile "$EXEDIR\install-progress.txt"
      ${EndIf}
    ${EndIf}
    Pop $0
  !endif
!macroend

!include "StdUtils.nsh"

; The Timon service runs under a Task Scheduler S4U logon, in session 0. A
; per-user installer cannot end those Timon.exe, and the stock check looped on
; "Timon cannot be closed" (0.1.2-rc.2 update, 27/09/2026). rc.3 tried to detect
; them with `tasklist /FI "SESSION eq 0"` from the unelevated installer and saw
; nothing. So no detection any more: whenever Timon is already installed or a
; service launcher exists, the installer asks for elevation as it opens, and
; timon-service-pause.ps1 pauses the service until the installer exits.
;
; Nothing here may be written in the NSIS form that reads an environment
; variable between percent signs: NSIS replaces it when the installer is
; COMPILED, with the value of the build machine. The script was told the build
; account that way and ended nothing on anyone else's PC (0.1.7 to 0.1.8
; update). It now reads the account from the installer's own process; a value
; of the user's machine is read while the installer runs, with ReadEnvStr.
;
; The script answers with its exit code, and only its 0 lets the installer go
; on: nothing of Timon runs any more. TIMON_SERVICE_STILL_RUNNING means that
; something still does (a refused elevation leaves a session-0 daemon out of
; reach). Windows renames a running executable without complaint, so the files
; would be replaced under a daemon that keeps serving the old version from
; memory and holds the port, and the new one could not start.
;
; A script that did not run, or that ended with any other code, has checked
; nothing: TIMON_SERVICE_PAUSE_FAILED. It is the same stop. It used to let the
; installer through, on the grounds that a PC that forbids PowerShell must
; still be able to install Timon: that PC is exactly where nothing has looked
; at the port or the processes, so the daemon may well be alive.
;
; Either way, with a window the person tries again or cancels; without one
; (/S), the installer exits with that code, which the app reports as a failed
; update (update-installer.ts).
!ifndef TIMON_SERVICE_STILL_RUNNING
  !define TIMON_SERVICE_STILL_RUNNING 5
!endif
!ifndef TIMON_SERVICE_PAUSE_FAILED
  !define TIMON_SERVICE_PAUSE_FAILED 6
!endif
; Something still runs from the installation folder, or one of its files stays
; open, right before the installer would move or replace it (timonSweep below).
!ifndef TIMON_FILES_IN_USE
  !define TIMON_FILES_IN_USE 7
!endif

; The service's daemon stops cleanly on a request file (host/stop-request.ts):
; taskkill runs no handler, and the next start read the update as
; an unknown exit. The installer writes it once the pause script runs, so that
; the task is disabled while the daemon leaves, and only when it runs as the
; user: an elevated write into a folder the user controls can be pointed
; elsewhere with a junction. Elevated (a per-machine install, UAC off), it
; writes nothing and the pause ends the daemon by force, as before. The file
; carries no secret: whoever can write there can already end the daemon.
!macro timonRequestStop
  ${If} $6 != ""
    CreateDirectory "$3\run"
    ClearErrors
    FileOpen $5 "$3\run\stop-request" w
    ${IfNot} ${Errors}
      FileWrite $5 "installer$\r$\n"
      FileClose $5
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend

!macro timonPauseService
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  ; An update's uninstaller runs after the installer already paused it; under
  ; /S nothing may prompt. One exception: the update Timon starts from its own
  ; window (/S --updated --timon-app-update, update-installer.ts).
  ; The person asked for it, and the service must not hold the files the
  ; installer replaces, so the same pause runs, with its elevation prompt.
  StrCpy $2 "pause"
  ${If} ${Silent}
  ${OrIf} ${isUpdated}
    StrCpy $2 "skip"
    ${StdUtils.TestParameter} $1 "timon-app-update"
    ${If} $1 == "true"
      StrCpy $2 "pause"
    ${EndIf}
  ${EndIf}
  !ifndef BUILD_UNINSTALLER
  !ifndef INSTALL_MODE_PER_ALL_USERS
  !ifndef ONE_CLICK
    ; A silent update of a per-machine install elevates itself in its install
    ; section and runs again elevated (UAC_RunElevated): that instance pauses
    ; the service, without a second prompt from this one.
    ${If} ${Silent}
    ${AndIf} $hasPerMachineInstallation == "1"
    ${AndIfNot} ${UAC_IsAdmin}
      StrCpy $2 "skip"
    ${EndIf}
  !endif
  !endif
  !endif
  ${If} $2 == "pause"
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${OrIf} ${FileExists} "$PROFILE\.timon\run\timon-service.json"
    ${OrIf} ${FileExists} "$PROFILE\.timon\run\timon-service.cmd"
    ${OrIf} ${FileExists} "$PROFILE\.timon\run\timon-service.vbs"
      !insertmacro timonProgress "pause"
      InitPluginsDir
      File /oname=$PLUGINSDIR\timon-service-pause.ps1 "${PROJECT_DIR}\build\timon-service-pause.ps1"
      ; The data directory, read on this machine while the installer runs.
      ReadEnvStr $3 TIMON_HOME
      ${If} $3 == ""
        StrCpy $3 "$PROFILE\.timon"
      ${EndIf}
      StrCpy $6 ""
      ${IfNot} ${UAC_IsAdmin}
        StrCpy $6 " -StopRequested"
      ${EndIf}
      ${Do}
        System::Call 'kernel32::GetCurrentProcessId() i .r0'
        ${StdUtils.ExecShellWaitEx} $1 $2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" "runas" '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\timon-service-pause.ps1" -InstallerPid $0 -Exe "${APP_EXECUTABLE_FILENAME}" -InstallDir "$INSTDIR" -TimonHome "$3"$6'
        ${If} $1 == "ok"
          !insertmacro timonRequestStop
          ${StdUtils.WaitForProcEx} $0 $2
        ${Else}
          ; Refused elevation (a standard account on a managed PC, 21/10/2026):
          ; the same script, unelevated, still pauses the user's own Interactive
          ; task and ends the daemon in the user's session. A session-0 S4U
          ; service is out of its reach, and the script says so.
          ${StdUtils.ExecShellWaitEx} $1 $2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" "open" '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\timon-service-pause.ps1" -InstallerPid $0 -Exe "${APP_EXECUTABLE_FILENAME}" -InstallDir "$INSTDIR" -TimonHome "$3"$6'
          ${If} $1 == "ok"
            !insertmacro timonRequestStop
            ${StdUtils.WaitForProcEx} $0 $2
          ${EndIf}
        ${EndIf}
        ; Only the script's own "nothing of Timon runs any more" goes on.
        ${If} $1 == "ok"
        ${AndIf} $0 == 0
          ${ExitDo}
        ${EndIf}
        StrCpy $4 ${TIMON_SERVICE_PAUSE_FAILED}
        ${If} $1 != "ok"
          ; Still the installer's own process id: the script never ran.
          StrCpy $0 "not run"
        ${ElseIf} $0 == ${TIMON_SERVICE_STILL_RUNNING}
          StrCpy $4 ${TIMON_SERVICE_STILL_RUNNING}
        ${EndIf}
        ${If} $4 == ${TIMON_SERVICE_PAUSE_FAILED}
          ; The script wrote nothing, or not to its end: its journal says so
          ; from here, for the diagnostic report.
          CreateDirectory "$3\tmp"
          ClearErrors
          FileOpen $5 "$3\tmp\timon-service-pause.log" a
          ${IfNot} ${Errors}
            FileSeek $5 0 END
            FileWrite $5 "installer: the service pause did not complete (PowerShell: $1, result: $0), nothing is installed$\r$\n"
            FileClose $5
          ${EndIf}
          ClearErrors
        ${EndIf}
        ${If} ${Silent}
          SetErrorLevel $4
          Quit
        ${EndIf}
        ${If} $4 == ${TIMON_SERVICE_STILL_RUNNING}
          ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Timon is still running in the background and could not be stopped.$\r$\n$\r$\nChoose Retry and accept the Windows permission prompt, or restart the computer and run this again. No file has been changed.$\r$\n$\r$\nDetails: $3\tmp\timon-service-pause.log" IDCANCEL`
            SetErrorLevel $4
            Quit
          ${EndIf}
        ${Else}
          ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "The check that Timon is stopped in the background did not run: Windows PowerShell failed (PowerShell: $1, result: $0).$\r$\n$\r$\nChoose Retry, or restart the computer and run this again. If it keeps failing, Windows PowerShell may be blocked on this computer. No file has been changed.$\r$\n$\r$\nDetails: $3\tmp\timon-service-pause.log" IDCANCEL`
            SetErrorLevel $4
            Quit
          ${EndIf}
        ${EndIf}
      ${Loop}
      ; The loop's one way out is the script's 0: the service is paused.
      !ifndef BUILD_UNINSTALLER
        StrCpy $timonServicePaused "1"
      !endif
    ${EndIf}
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro customInit
  !insertmacro timonProgressInit
  !insertmacro timonPauseService
!macroend

; Replaces electron-builder's check that the application is closed, which runs
; right before the previous version's files are moved away and the new ones
; copied (CHECK_APP_RUNNING, installSection.nsh), and in an interactive
; uninstall. Its own version killed Timon.exe once by force and, under /S,
; gave up WITHOUT an error code when a process stayed. The installer then went
; on over files still open, and a copy that fails on one ends in its last
; resort: the whole package extracted over the folder, errors ignored. That is
; how a Timon.exe of Electron 45 ran beside the resources.pak of Electron 33,
; and every page showed its own stylesheet as text (29/11/2026).
;
; timon-service-pause.ps1 -Sweep ends whatever runs from the installation
; folder (the window, Electron's helpers, anything the service pause left),
; after giving a quitting shell time to leave, then checks that the files
; Chromium holds are free. Only its 0 goes on: a mixed installation is never
; an outcome, a refused one is (TIMON_FILES_IN_USE, reported by the app after
; a silent update, update-installer.ts).
!macro timonSweep
  Push $0
  Push $1
  Push $2
  StrCpy $2 "sweep"
  !ifdef BUILD_UNINSTALLER
    ; The uninstaller an update runs: the installer that started it swept already.
    ${If} ${isUpdated}
      StrCpy $2 "skip"
    ${EndIf}
  !endif
  ${If} $2 == "sweep"
  ${AndIf} ${FileExists} "$INSTDIR\*.*"
    !insertmacro timonProgress "close"
    !ifndef BUILD_UNINSTALLER
      ${If} $timonServicePaused == "1"
        !insertmacro timonDetail "The Timon service is paused until the installation ends."
      ${EndIf}
    !endif
    !insertmacro timonDetail "Closing Timon..."
    InitPluginsDir
    File /oname=$PLUGINSDIR\timon-service-pause.ps1 "${PROJECT_DIR}\build\timon-service-pause.ps1"
    ReadEnvStr $1 TIMON_HOME
    ${If} $1 == ""
      StrCpy $1 "$PROFILE\.timon"
    ${EndIf}
    System::Call 'kernel32::GetCurrentProcessId() i .r0'
    ; Asked first, as electron-builder did, unless the person is updating
    ; from the app, which quit on its own to let the installer through.
    ${IfNot} ${Silent}
    ${AndIfNot} ${isUpdated}
      nsExec::Exec /TIMEOUT=60000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\timon-service-pause.ps1" -Sweep list -InstallerPid $0 -Exe "${APP_EXECUTABLE_FILENAME}" -InstallDir "$INSTDIR" -TimonHome "$1"'
      Pop $2
      ${If} $2 == ${TIMON_FILES_IN_USE}
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" IDOK +2
        Quit
      ${EndIf}
    ${EndIf}
    ${Do}
      nsExec::Exec /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\timon-service-pause.ps1" -Sweep end -InstallerPid $0 -Exe "${APP_EXECUTABLE_FILENAME}" -InstallDir "$INSTDIR" -TimonHome "$1"'
      Pop $2
      ${If} $2 == 0
        ${ExitDo}
      ${EndIf}
      ; Anything but the script's own 0 has checked nothing, or found files in
      ; use: the same stop, nothing moved yet.
      ${If} ${Silent}
        SetErrorLevel ${TIMON_FILES_IN_USE}
        Quit
      ${EndIf}
      ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Some of Timon's files are still in use, so they cannot be replaced (result: $2).$\r$\n$\r$\nClose Timon, then choose Retry. If it keeps failing, restart the computer and run this again. No file has been changed.$\r$\n$\r$\nDetails: $1\tmp\timon-service-pause.log" IDCANCEL`
        SetErrorLevel ${TIMON_FILES_IN_USE}
        Quit
      ${EndIf}
    ${Loop}
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
!macroend

; An update's uninstaller (the previous version's, which this file cannot
; change) moves the files of the installation into its temporary folder one by
; one, ~11 000 of them, before deleting them: 13.6 s on the VM (29/11/2026).
; Once the sweep has said nothing runs from the folder, the two folders that
; hold nearly all of them are moved away whole, two renames, into the
; installer's own temporary folder: the uninstaller then took 3 s, and
; timonDiscardPrevious deletes them while Timon starts again. Another volume
; refuses a rename: the uninstaller then moves them itself, as before. Should
; the uninstaller fail, they come back before the installer stops
; (customUnInstallCheck).
!macro timonSetAsidePrevious
  !insertmacro timonProgress "aside"
  ${If} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
    !insertmacro timonDetail "Setting the previous version aside..."
    CreateDirectory "$PLUGINSDIR\timon-previous"
    ClearErrors
    Rename "$INSTDIR\resources" "$PLUGINSDIR\timon-previous\resources"
    ClearErrors
    Rename "$INSTDIR\locales" "$PLUGINSDIR\timon-previous\locales"
    ClearErrors
  ${EndIf}
!macroend

!macro timonRestorePrevious
  ${If} ${FileExists} "$PLUGINSDIR\timon-previous\resources\*.*"
  ${AndIfNot} ${FileExists} "$INSTDIR\resources\*.*"
    Rename "$PLUGINSDIR\timon-previous\resources" "$INSTDIR\resources"
  ${EndIf}
  ${If} ${FileExists} "$PLUGINSDIR\timon-previous\locales\*.*"
  ${AndIfNot} ${FileExists} "$INSTDIR\locales\*.*"
    Rename "$PLUGINSDIR\timon-previous\locales" "$INSTDIR\locales"
  ${EndIf}
  ClearErrors
!macroend

!macro customCheckAppRunning
  !insertmacro timonSweep
  !ifndef BUILD_UNINSTALLER
    !insertmacro timonSetAsidePrevious
    ; Inserted after electron-builder defined its extraction (installSection.nsh
    ; includes it first), so that this file can replace it: see the file.
    !include "${BUILD_RESOURCES_DIR}\timon-extract.nsh"
  !endif
!macroend

; electron-builder's result handling of the previous version's uninstaller,
; word for word (handleUninstallResult, installUtil.nsh), plus one step: what
; timonSetAsidePrevious moved away goes back before the installer gives up,
; so that a refused update leaves the previous installation whole.
!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  ${ElseIf} $R0 != 0
    !insertmacro timonRestorePrevious
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customUnInit
  !insertmacro timonPauseService
!macroend

!macro timonCliPath action
  InitPluginsDir
  ; Compile the helper into both installers: INSTDIR may already be deleted.
  File /oname=$PLUGINSDIR\timon-cli-path.ps1 "${PROJECT_DIR}\..\orchestrator\src\host\windows-cli-path.ps1"
  nsExec::ExecToLog /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\timon-cli-path.ps1" -Action ${action} -InstallDirectory "$INSTDIR" -Scope "$installMode"'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Timon CLI PATH update failed (result: $0)."
  ${EndIf}
  SendMessage 0xffff 0x001A 0 "STR:Environment" /TIMEOUT=5000
!macroend

; Node.js and Git, the prerequisites the onboarding otherwise asks for. Once
; the service runs the daemon in session 0, the onboarding's Install buttons
; cannot reach the user for permission, and the Node.js MSI is machine-wide;
; the installer runs in the user's session and asks once (27/09/2026). Nothing
; under /S, and a failure only leaves the onboarding to offer them again.
!macro timonPrerequisites
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  ${IfNot} ${Silent}
    StrCpy $3 ""
    nsExec::Exec '"$SYSDIR\cmd.exe" /d /c where node'
    Pop $0
    ${If} $0 != 0
    ${AndIfNot} ${FileExists} "$PROGRAMFILES64\nodejs\node.exe"
      StrCpy $3 "$3 -Node"
    ${EndIf}
    nsExec::Exec '"$SYSDIR\cmd.exe" /d /c where git'
    Pop $0
    ${If} $0 != 0
    ${AndIfNot} ${FileExists} "$PROGRAMFILES64\Git\cmd\git.exe"
      StrCpy $3 "$3 -Git"
    ${EndIf}
    ${If} $3 != ""
      SetDetailsPrint both
      DetailPrint "Installing the prerequisites (Node.js, Git). Windows asks for permission; this can take a few minutes..."
      InitPluginsDir
      File /oname=$PLUGINSDIR\timon-prerequisites.ps1 "${PROJECT_DIR}\build\timon-prerequisites.ps1"
      StrCpy $4 "$TEMP\timon-prerequisites.log"
      Delete $4
      ${StdUtils.ExecShellWaitEx} $1 $2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" "runas" '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\timon-prerequisites.ps1"$3 -Log "$4"'
      ${If} $1 == "ok"
        ${StdUtils.WaitForProcEx} $0 $2
        ${If} $0 == 0
          DetailPrint "Prerequisites installed."
        ${Else}
          DetailPrint "Some prerequisites were not installed (result $0, log $4). Timon's setup screen offers them again."
        ${EndIf}
      ${Else}
        DetailPrint "Prerequisites skipped ($1). Timon's setup screen offers them again."
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; The previous version, set aside by timonSetAsidePrevious, is deleted while
; Timon starts again rather than before. Left in the plugins folder, Windows
; deletes it as the installer exits, ~11 000 files, 4 to 5 s on the VM
; (29/11/2026), and the service pause only ends when the installer has
; exited: the daemon, and the window waiting for it, started that much later.
; The folder is moved beside the plugins folder (same volume) and a hidden
; `rd` deletes it on its own. Should the move fail, Windows deletes it at the
; installer's exit, as before; should `rd` fail, it stays in the temporary
; folder, which Windows cleans.
!macro timonDiscardPrevious
  Push $0
  Push $1
  ${If} ${FileExists} "$PLUGINSDIR\timon-previous\*.*"
    System::Call 'kernel32::GetCurrentProcessId() i .r0'
    StrCpy $1 "$TEMP\timon-previous-$0"
    ClearErrors
    Rename "$PLUGINSDIR\timon-previous" "$1"
    ${IfNot} ${Errors}
      ExecShell "open" "$SYSDIR\cmd.exe" '/d /c rd /s /q "$1"' SW_HIDE
    ${EndIf}
    ClearErrors
  ${EndIf}
  Pop $1
  Pop $0
!macroend

; Whether the PATH of this installation's scope already lists its `cli`
; folder as one entry, written as windows-cli-path.ps1 writes it. Every update
; reinstalls into the same folder, so the entry is there: the script would
; change nothing, and the broadcast after it can wait up to 5 s on a window
; that does not answer, while Timon is not started yet. Any other form (case
; aside), or a PATH this installer cannot read whole, runs the script as
; before. Sets $0 to "1" when the entry is there.
!macro timonCliPathListed
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $0 "0"
  ClearErrors
  ${If} $installMode == "all"
    ReadRegStr $1 HKLM "SYSTEM\CurrentControlSet\Control\Session Manager\Environment" "Path"
  ${Else}
    ReadRegStr $1 HKCU "Environment" "Path"
  ${EndIf}
  ${IfNot} ${Errors}
    StrCpy $1 ";$1;"
    StrCpy $2 ";$INSTDIR\cli;"
    StrLen $3 $2
    StrCpy $4 0
    ${Do}
      StrCpy $5 $1 $3 $4
      ${If} $5 == ""
        ${ExitDo}
      ${EndIf}
      ; StrCmp, behind ==, ignores case, as the script does.
      ${If} $5 == $2
        StrCpy $0 "1"
        ${ExitDo}
      ${EndIf}
      IntOp $4 $4 + 1
    ${Loop}
  ${EndIf}
  ClearErrors
  Pop $4
  Pop $3
  Pop $2
  Pop $1
!macroend

!macro customInstall
  !insertmacro timonDiscardPrevious
  !insertmacro timonDetail "Finishing the installation..."
  Push $0
  Push $5
  !insertmacro timonCliPathListed
  ${If} $0 != "1"
    !insertmacro timonCliPath install
  ${EndIf}
  Pop $5
  Pop $0
  !insertmacro timonPrerequisites
  !insertmacro timonProgress "done"
  !insertmacro timonDetail "Timon ${VERSION} is installed."
!macroend

!macro customUnInstall
  Push $0
  Push $1
  Push $2
  ; Updates run this uninstaller with /S --updated and do not register the
  ; Windows task again, so preserve it for the next logon.
  ${If} ${isUpdated}
    Goto timon_task_done
  ${EndIf}
  !insertmacro timonCliPath remove
  ${IfNot} ${Silent}
    SetDetailsPrint both
  ${EndIf}
  ; electron-builder calls this AFTER removing (or moving, on update) INSTDIR.
  ; Keep the CLI for partial removals, but never depend on its availability.
  SetOutPath $TEMP
  StrCpy $0 "missing or skipped"
  ${If} ${Silent}
    Goto timon_task_fallback
  ${EndIf}
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 timon_task_fallback
  IfFileExists "$INSTDIR\resources\orchestrator\bin\timon" 0 timon_task_fallback
  ; The CLI runs on the Node the package ships, and on nothing else: the app's
  ; executable no longer runs as Node, so a missing node.exe goes straight to
  ; the direct cleanup instead of opening a window from the uninstaller.
  IfFileExists "$INSTDIR\resources\node\node.exe" 0 timon_task_fallback
  nsExec::ExecToLog /TIMEOUT=30000 '"$INSTDIR\resources\node\node.exe" "$INSTDIR\resources\orchestrator\bin\timon" service uninstall'
  Pop $0
  ; The CLI can return zero even when its elevated deletion failed, so the
  ; direct, idempotent cleanup also verifies that apparent success.

  timon_task_fallback:
  ${If} $0 != 0
    DetailPrint "Removing the Timon logon task directly (CLI result: $0)..."
  ${Else}
    DetailPrint "Verifying removal of the Timon logon task..."
  ${EndIf}
  ; Independent commands: /End may fail for an already stopped task.
  nsExec::ExecToLog /TIMEOUT=10000 '"$SYSDIR\schtasks.exe" /End /TN TimonOrchestrator'
  Pop $0
  nsExec::ExecToLog /TIMEOUT=10000 '"$SYSDIR\schtasks.exe" /Delete /TN TimonOrchestrator /F'
  Pop $0
  ${If} $0 != 0
    nsExec::ExecToLog /TIMEOUT=10000 '"$SYSDIR\schtasks.exe" /Query /TN TimonOrchestrator'
    Pop $1
    ${If} $1 == 0
      ; Per-user uninstallers need elevation to remove an elevated logon task.
      ; Unattended uninstall must be launched elevated; never prompt under /S.
      ${IfNot} ${Silent}
        DetailPrint "Windows permission is required to remove the Timon logon task."
        ${StdUtils.ExecShellWaitEx} $1 $2 "$SYSDIR\cmd.exe" "runas" '/d /s /c ""$SYSDIR\schtasks.exe" /End /TN TimonOrchestrator & "$SYSDIR\schtasks.exe" /Delete /TN TimonOrchestrator /F"'
        ${If} $1 == "ok"
          ${StdUtils.WaitForProcEx} $0 $2
        ${Else}
          StrCpy $0 $1
        ${EndIf}
      ${EndIf}
      ${If} $0 != 0
        DetailPrint "Warning: TimonOrchestrator could not be removed. Remove it from Task Scheduler with administrator rights."
      ${EndIf}
    ${Else}
      ; An absent task is harmless. Do not equate every query error with absence.
      DetailPrint "TimonOrchestrator is absent or cannot be queried (result: $1)."
    ${EndIf}
  ${EndIf}
  ; The task is gone: its launcher files go with it, as `timon service uninstall`
  ; does. A revision file left behind made the next install's desktop wait on a
  ; task that no longer existed (0.1.2-rc.5 reinstall, 27/09/2026).
  ${If} $0 == 0
    Delete "$PROFILE\.timon\run\service-revision"
    Delete "$PROFILE\.timon\run\timon-service.json"
    Delete "$PROFILE\.timon\run\timon-service.cmd"
    Delete "$PROFILE\.timon\run\timon-service.vbs"
    Delete "$PROFILE\.timon\run\session-witness.dpapi"
    Delete "$PROFILE\.timon\run\service-repair-declined"
  ${EndIf}
  DetailPrint "Timon data has been kept."
  DetailPrint "Removing the application files..."
  ; Cleanup is best effort, including cancellation of UAC and an absent task.
  ClearErrors
  timon_task_done:
  Pop $2
  Pop $1
  Pop $0
!macroend
