; "Start with Windows" is a value the app writes; nothing else removes it.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "app.tiller.desktop"
  ${endIf}
!macroend
