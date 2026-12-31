; Built by build.ps1, which prepares the "stage" folder. It holds no keys: each PC makes its own.
[Setup]
AppId={{6B0E5B0C-6E0B-4C52-9B0E-3F6C0B7B9A41}
AppName=My Agent
AppVersion=1.0.0
AppPublisher=My Agent
DefaultDirName={localappdata}\Programs\My Agent
DisableProgramGroupPage=yes
DefaultGroupName=My Agent
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
MinVersion=10.0.19045
OutputDir=dist
OutputBaseFilename=My-Agent-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=My Agent
UninstallDisplayIcon={app}\my-agent.ico
SetupIconFile=brand\my-agent.ico
WizardImageFile=brand\wizard.bmp
WizardSmallImageFile=brand\wizard-small.bmp
DisableWelcomePage=no
InfoAfterFile=after-install.txt

[Tasks]
Name: n8n; Description: "Also set up n8n, for repeating workflows"

[Files]
Source: "stage\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\Start My Agent"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"""; WorkingDir: "{app}"; IconFilename: "{app}\my-agent.ico"
Name: "{group}\Connect phone"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"" -Phone"; WorkingDir: "{app}"; IconFilename: "{app}\my-agent.ico"
Name: "{group}\Stop My Agent"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"" -Stop"; WorkingDir: "{app}"; IconFilename: "{app}\my-agent.ico"
Name: "{group}\Copy access key"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"" -CopyKey"; WorkingDir: "{app}"; IconFilename: "{app}\my-agent.ico"
Name: "{group}\Uninstall My Agent"; Filename: "{uninstallexe}"

[Run]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"" -Images ""{src}\My-Agent-images.tar.gz"" {code:N8nFlag}"; WorkingDir: "{app}"; Description: "Set up and start My Agent now"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\nod"
Type: files; Name: "{app}\update.log"

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"" -Remove -Quiet"; RunOnceId: "StopMyAgent"; Flags: runhidden

[Code]
function N8nFlag(Param: String): String;
begin
  if WizardIsTaskSelected('n8n') then Result := '-WithN8n' else Result := '';
end;
