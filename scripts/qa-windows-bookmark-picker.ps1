param([Parameter(Mandatory=$true)][int]$ChromePid,[Parameter(Mandatory=$true)][string]$Sample)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Not a disposable hosted run' }
if ((Resolve-Path -LiteralPath $Sample).Path -cne (Resolve-Path -LiteralPath "$env:GITHUB_WORKSPACE/docs/fixtures/arc-migration-rehearsal.html").Path) { throw 'Unexpected file' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type 'using System; using System.Runtime.InteropServices; using System.Text; public static class OwnedChromeWindow {
[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint op);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
[DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder b,int n);
}'
$ae=[Windows.Automation.AutomationElement]
$scope=[Windows.Automation.TreeScope]
$all=[Windows.Automation.Condition]::TrueCondition
function Buttons($window) { @($window.FindAll($scope::Descendants,$all) | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and $_.Current.AutomationId -eq '1' -and $_.Current.Name.Replace('&','') -eq 'Open' }) }
$mainExe=(Get-Process -Id $ChromePid).Path
function IsChromeFamily([int]$candidateId) {
 if($candidateId -eq $ChromePid){return $true}
 $n=$candidateId
 for($i=0;$i -lt 6;$i++){
   if($n -eq $ChromePid){return $true}
   $proc=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$n"
   if(-not $proc -or $proc.ExecutablePath -ine $mainExe -or $proc.ParentProcessId -le 0){return $false}
   $n=[int]$proc.ParentProcessId
 }
 return $false
}
function VerifyOwner($dlg) {
 if($dlg.Current.ClassName -ne '#32770' -or $dlg.Current.Name -ne 'Open'){return $false}
 if(-not (IsChromeFamily $dlg.Current.ProcessId)){return $false}
 $owner=[IntPtr]$dlg.Current.NativeWindowHandle
 for($i=0;$i -lt 6;$i++) {
  $owner=[OwnedChromeWindow]::GetWindow($owner,4)
  if($owner -eq [IntPtr]::Zero){return $false}
  [uint32]$processOwnerId=0;[void][OwnedChromeWindow]::GetWindowThreadProcessId($owner,[ref]$processOwnerId)
  $title=New-Object Text.StringBuilder 512;[void][OwnedChromeWindow]::GetWindowText($owner,$title,512)
  if($processOwnerId -eq $ChromePid -and $title.ToString() -eq 'Bookmarks - Helium'){return $true}
 }
 return $false
}
$end=(Get-Date).AddSeconds(22)
$owned=@()
do {
 $top=@($ae::RootElement.FindAll($scope::Children,$all))
 $ourWindows=@($top | Where-Object {$_.Current.ProcessId -eq $ChromePid})
 $cand=@($top | Where-Object {$_.Current.ClassName -eq '#32770'})
 $dialogCondition=New-Object Windows.Automation.PropertyCondition($ae::ClassNameProperty, '#32770')
 foreach($parentWindow in $ourWindows){$cand+=@($parentWindow.FindAll($scope::Descendants,$dialogCondition))}
 $map=@{};foreach($candidate in $cand){if(VerifyOwner $candidate){$map[[string]$candidate.Current.NativeWindowHandle]=$candidate}}
 $owned=@($map.Values)
 if($owned.Count -gt 0){break}
 Start-Sleep -Milliseconds 200
}while((Get-Date) -lt $end)
if($owned.Count -ne 1){$diag=@($cand | Where-Object {$_.Current.ClassName -eq '#32770' -and (IsChromeFamily $_.Current.ProcessId)} | ForEach-Object {"$($_.Current.ClassName):$($_.Current.Name); process=$($_.Current.ProcessId); owner=$([OwnedChromeWindow]::GetWindow([IntPtr]$_.Current.NativeWindowHandle,4))"}); throw ('No exactly owned Open dialog for synthetic browser. Its windows: '+($diag -join ', '))}
$dlg=$owned[0]
# Common Item Dialog controls may populate after the window appears.
$readyDeadline=(Get-Date).AddSeconds(10)
do {
 if(-not (VerifyOwner $dlg)){throw 'Owner changed while awaiting file controls'}
 $allEl=@($dlg.FindAll($scope::Descendants,$all))
 $fn=@($allEl | Where-Object {$_.Current.AutomationId -eq '1148' -or ($_.Current.Name.Replace('&','').TrimEnd(':') -eq 'File name' -and ($_.Current.ControlType -eq [Windows.Automation.ControlType]::Edit -or $_.Current.ControlType -eq [Windows.Automation.ControlType]::ComboBox))})
 $fields=@{}
 foreach($parent in $fn){
  $candidates=@($parent)
  $candidates+=@($parent.FindAll($scope::Descendants,$all) | Where-Object {$_.Current.ControlType -eq [Windows.Automation.ControlType]::Edit})
  foreach($field in $candidates){
   [object]$valPattern=$null
   if($field.Current.IsEnabled -and $field.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$valPattern) -and -not $valPattern.Current.IsReadOnly){$fields[($field.GetRuntimeId() -join ',')]=$field}
  }
 }
 $edits=@($fields.Values | Where-Object {$_.Current.ControlType -eq [Windows.Automation.ControlType]::Edit});if($edits.Count -eq 0){$edits=@($fields.Values)}
 $buttons=@(Buttons $dlg)
 if($edits.Count -eq 1 -and $buttons.Count -eq 1){break}
 Start-Sleep -Milliseconds 200
}while((Get-Date) -lt $readyDeadline)
if($edits.Count -ne 1 -or $buttons.Count -ne 1){
 $summary=@($allEl | Where-Object {$_.Current.ControlType -eq [Windows.Automation.ControlType]::Edit -or $_.Current.ControlType -eq [Windows.Automation.ControlType]::ComboBox -or $_.Current.Name -match 'File name|^Open$'} | ForEach-Object {"$($_.Current.ControlType.ProgrammaticName)/$($_.Current.AutomationId)/$($_.Current.Name)"})
 throw ("No uniquely identified file-field/Open pair: "+($summary -join ', '))
}
if(-not (VerifyOwner $dlg)){throw 'Owner changed before fixture selection'}
$v=$edits[0].GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
$v.SetValue($Sample)
if($v.Current.Value -cne $Sample){throw 'Picker text mismatch'}
if(-not (VerifyOwner $dlg)){throw 'Owner changed before submit'}
$buttons[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
Write-Output 'Selected exact repository fixture via owned Windows native dialog.'
