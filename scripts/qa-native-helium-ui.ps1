param(
  [Parameter(Mandatory=$true)][ValidateSet('Load','Picker','Exit','Enter')][string]$Mode,
  [Parameter(Mandatory=$true)][int]$BrowserPid,
  [string]$ExpectedFolder = ''
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Disposable Windows GitHub runner required' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public static class ArcifyNativeDialogProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lparam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lparam);
  public static IntPtr[] TopLevelWindows() {
    var handles = new List<IntPtr>();
    EnumWindows((h, ignored) => { handles.Add(h); return true; }, IntPtr.Zero);
    return handles.ToArray();
  }
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text,int count);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder text,int count);
}
'@
function Describe([IntPtr]$Handle) {
  if ($Handle -eq [IntPtr]::Zero) { return $null }
  [uint32]$processId=0
  [void][ArcifyNativeDialogProbe]::GetWindowThreadProcessId($Handle,[ref]$processId)
  $title=[System.Text.StringBuilder]::new(1024)
  $class=[System.Text.StringBuilder]::new(1024)
  [void][ArcifyNativeDialogProbe]::GetWindowText($Handle,$title,$title.Capacity)
  [void][ArcifyNativeDialogProbe]::GetClassName($Handle,$class,$class.Capacity)
  return [ordered]@{handle=$Handle.ToInt64();pid=$processId;title=$title.ToString();class=$class.ToString();visible=[ArcifyNativeDialogProbe]::IsWindowVisible($Handle)}
}
function Foreground { return Describe ([ArcifyNativeDialogProbe]::GetForegroundWindow()) }
function Owners([IntPtr]$Handle) {
  $result=@()
  $next=[ArcifyNativeDialogProbe]::GetWindow($Handle,4) # GW_OWNER
  for($i=0;($i -lt 8) -and ($next -ne [IntPtr]::Zero);$i++) {
    $result += Describe $next
    $next=[ArcifyNativeDialogProbe]::GetWindow($next,4)
  }
  return $result
}
function SafeForegroundReceipt($Window) {
  if(!$Window){return $null}
  $owned=$Window.pid -eq $BrowserPid -or (@(Owners ([IntPtr]$Window.handle)) | Where-Object {$_.pid -eq $BrowserPid})
  if($owned){$Window['owned']=$true;return $Window}
  return [ordered]@{handle=$Window.handle;pid=$Window.pid;class=$Window.class;visible=$Window.visible;owned=$false}
}
function OwnedVisibleWindows {
  $observed=@()
  foreach($h in [ArcifyNativeDialogProbe]::TopLevelWindows()){
    $w=Describe $h
    if(!$w -or !$w.visible){continue}
    $owners=@(Owners $h)
    if($w.pid -eq $BrowserPid -or ($owners | Where-Object {$_.pid -eq $BrowserPid})){
      $w['owners']=$owners
      $observed+=$w
    }
  }
  return $observed
}
function View($Element) {
  try {
    return [ordered]@{name=$Element.Current.Name;id=$Element.Current.AutomationId;kind=$Element.Current.ControlType.ProgrammaticName;enabled=$Element.Current.IsEnabled;offscreen=$Element.Current.IsOffscreen;pid=$Element.Current.ProcessId}
  } catch { return $null }
}
function Controls([IntPtr]$Handle) {
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($Handle)
  if(!$root){throw 'No accessible element for verified foreground window'}
  return @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition))
}
function SamePicker($Original) {
  $now=Foreground
  if(!$now -or $now.handle -ne $Original.handle -or $now.pid -ne $Original.pid -or $now.class -ne '#32770' -or !$now.visible) {throw 'Verified chooser lost native focus or identity'}
  $owners=@(Owners ([IntPtr]$now.handle))
  if(-not ($owners | Where-Object {$_.pid -eq $BrowserPid -and $_.visible -and $_.title -match 'Extensions'})){throw 'Chooser no longer belongs to the verified Extension Manager window'}
}
$out=[ordered]@{mode=$Mode;browserPid=$BrowserPid;status='inconclusive'}
try {
  if($Mode -eq 'Load') {
    $fg=Foreground;$out.foreground=SafeForegroundReceipt $fg
    if(!$fg -or !$fg.visible -or $fg.pid -ne $BrowserPid -or $fg.title -notmatch '^Extensions\s+-\s+Helium$' -or $fg.class -notmatch 'Chrome_WidgetWin'){throw 'Foreground not exact owned Helium Extensions window'}
    $controls=@(Controls ([IntPtr]$fg.handle))
    $out.buttons=@($controls | ForEach-Object {View $_} | Where-Object {$_ -and $_.kind -eq 'ControlType.Button' -and !$_.offscreen} | Select-Object -First 80)
    $load=@($controls | Where-Object {try {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.Name -eq 'Load unpacked' -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen}catch{$false}})
    if($load.Count -ne 1){throw 'No unique visible enabled native-accessible Load unpacked button; no input attempted'}
    $out.ownedVisibleBefore=@(OwnedVisibleWindows)
    $fresh=@(Controls ([IntPtr]$fg.handle) | Where-Object {try {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.Name -eq 'Load unpacked' -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen}catch{$false}})
    if($fresh.Count -ne 1 -or $fresh[0].Current.AutomationId -ne $load[0].Current.AutomationId){throw 'Exact Load unpacked control changed before native invocation'}
    $out.button=View $fresh[0]
    $now=Foreground
    if(!$now -or $now.handle -ne $fg.handle -or $now.pid -ne $BrowserPid -or $now.title -ne $fg.title -or $now.class -ne $fg.class -or !$now.visible){throw 'Extensions window lost exact foreground'}
    $fresh[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    $out.status='invoked';$out.action='native accessible Load unpacked'
  } elseif($Mode -eq 'Picker') {
    if(!$ExpectedFolder){throw 'Synthetic extension folder required'}
    $folder=(Resolve-Path -LiteralPath $ExpectedFolder).Path
    $dist=(Resolve-Path -LiteralPath (Join-Path $env:GITHUB_WORKSPACE 'dist')).Path
    if($folder -cne $dist -or !(Test-Path -LiteralPath (Join-Path $folder 'manifest.json') -PathType Leaf)){throw 'Only exact built scratch dist may be selected'}
    $fg=$null;$transitions=@();$lastHandle=0
    for($i=0;$i -lt 60;$i++){
      $now=Foreground
      if($now -and $now.handle -ne $lastHandle){$transitions+=(SafeForegroundReceipt $now);$lastHandle=$now.handle}
      if($now -and $now.visible -and $now.class -eq '#32770' -and ($now.title -match '(?i)extension|folder|directory')){
        $ownerList=@(Owners ([IntPtr]$now.handle))
        if($ownerList | Where-Object {$_.pid -eq $BrowserPid -and $_.visible -and $_.title -match 'Extensions'}) {$fg=$now;break}
      }
      Start-Sleep -Milliseconds 250
    }
    $out.foreground=SafeForegroundReceipt (Foreground);$out.foregroundTransitions=$transitions;$out.ownedVisible=@(OwnedVisibleWindows)
    if(!$fg){throw 'No uniquely verified focused Chrome-owned extension folder chooser'}
    $out.owners=@(Owners ([IntPtr]$fg.handle))
    SamePicker $fg
    $controls=@(Controls ([IntPtr]$fg.handle))
    $snapshot=@($controls | ForEach-Object {View $_} | Where-Object {$_ -and $_.kind -match 'ControlType\.(Edit|Button|ComboBox|Text|ToolBar|Pane)'})
    $out.controls=@($snapshot | Select-Object -First 100)
    $edits=@($controls | Where-Object { try { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and $_.Current.Name -match '^(Folder|File name):?$' } catch {$false} })
    if($edits.Count -ne 1){throw 'No unique labelled native Folder/File name edit; no path or click attempted'}
    $edit=$edits[0];$out.edit=View $edit
    $v=$edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if($v.Current.IsReadOnly){throw 'Native path field is readonly'}
    SamePicker $fg
    $v.SetValue($folder)
    SamePicker $fg
    $actual=$v.Current.Value
    if($actual -cne $folder){throw 'Exact selected folder path was not read back'}
    $out.exactPathReadback=$true
    $buttons=@(Controls ([IntPtr]$fg.handle) | Where-Object {try {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.Name -eq 'Select Folder' -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen} catch {$false}})
    if($buttons.Count -ne 1){throw 'No unique visible Select Folder button after exact path readback'}
    SamePicker $fg
    if($v.Current.Value -cne $folder){throw 'Path changed before Select Folder'}
    $out.button=View $buttons[0]
    $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    $out.status='invoked';$out.action='native Select Folder'
  } elseif($Mode -eq 'Exit') {
    $fg=Foreground;$out.foreground=SafeForegroundReceipt $fg
    if(!$fg -or !$fg.visible -or $fg.pid -ne $BrowserPid -or $fg.title -notmatch 'Arcify startup fixture' -or $fg.class -notmatch 'Chrome_WidgetWin'){throw 'Foreground is not an exact owned synthetic normal browser window'}
    [System.Windows.Forms.SendKeys]::SendWait('%f')
    Start-Sleep -Milliseconds 600
    $now=Foreground;$out.menuForeground=SafeForegroundReceipt $now
    if(!$now -or $now.pid -ne $BrowserPid -or !$now.visible){throw 'Owned browser menu lost focus'}
    $root=[System.Windows.Automation.AutomationElement]::RootElement
    $processCondition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$BrowserPid)
    $children=@($root.FindAll([System.Windows.Automation.TreeScope]::Children,$processCondition))
    $menus=@()
    foreach($child in $children){try {$menus+=@($child.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::MenuItem)))}catch{}}
    $out.menuItems=@($menus | ForEach-Object {View $_} | Where-Object {$_ -and !$_.offscreen} | Select-Object -First 60)
    $exit=@($menus | Where-Object {try {$_.Current.Name -match '^Exit(?: Helium)?(?:\s+Alt\+F4)?$' -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and $_.Current.ProcessId -eq $BrowserPid}catch{$false}})
    if($exit.Count -ne 1){throw 'No unique visible Exit menu item; normal browser quit not verified'}
    $now=Foreground;if(!$now -or $now.pid -ne $BrowserPid){throw 'Browser menu ownership changed'}
    $out.button=View $exit[0]
    $exit[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    $out.status='invoked';$out.action='native browser menu Exit'
  } else {
    $fg=Foreground;$out.foreground=SafeForegroundReceipt $fg
    if(!$fg -or !$fg.visible -or $fg.pid -ne $BrowserPid -or $fg.title -notmatch '^Open Arcify(?:\s+-\s+Helium)?$' -or $fg.class -notmatch 'Chrome_WidgetWin'){throw 'Foreground not exact owned Open Arcify popup'}
    $focused=[System.Windows.Automation.AutomationElement]::FocusedElement
    $out.focused=View $focused
    function IsFocusedPromptButton($Element) {
      return $Element -and $Element.Current.Name -eq 'Open Arcify sidebar' -and $Element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $Element.Current.IsEnabled -and !$Element.Current.IsOffscreen -and $Element.Current.HasKeyboardFocus -and $Element.Current.ProcessId -eq $BrowserPid
    }
    if(!(IsFocusedPromptButton $focused)){throw 'Exact visible enabled Open Arcify sidebar button is not native accessible keyboard focus target'}
    $fresh=[System.Windows.Automation.AutomationElement]::FocusedElement
    if(!(IsFocusedPromptButton $fresh)){throw 'Prompt button lost exact keyboard focus'}
    $now=Foreground
    if(!$now -or $now.handle -ne $fg.handle -or $now.pid -ne $BrowserPid -or $now.title -ne $fg.title -or $now.class -ne $fg.class -or !$now.visible){throw 'Prompt lost foreground'}
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    $out.status='invoked';$out.action='native OS Enter on focused startup button'
  }
} catch {$out.error=$_.Exception.Message}
$out | ConvertTo-Json -Depth 8 -Compress
