# Why Chrome groups may not mirror a Space

In a normal browser window, open **Arcify Settings → Tabs & spaces → Sync spaces to Chrome tab groups** and choose **Check grouping status** just below the switch. If you see an ungrouped tab, open the Arcify sidebar and select the Space to see which tabs it lists. A Chrome group is a visual mirror, not the source of Space membership. This check is read-only: it does not regroup tabs, retry restoration, change a setting, or open another window.

The Group Sync switch writes only that setting. Another already-open Settings tab follows changes to it; saving colors, debug logging, or a default Space does not restore the toggle's previous value. Switching grouping on still respects restoration safeguards.

* **Grouping paused for restored-tab placement** means the last completed pass withheld Space-to-Chrome grouping in the checked window. The extension lacked enough current evidence to assign restored tabs safely. This may happen after reconnecting Spotlight and reloading Arcify. Tabs with identical URLs, especially duplicate saved pins, cannot be distinguished by URL alone. The result is *not* proof that any particular tab belongs to a particular Space.
* **Not paused for restored tabs** means only that this guard did not suspend that pass. It is not a pass/fail test of every tab: for example, native split protection may preserve existing groups, and Favorites are handled separately.
* **No completed grouping pass** means this background session has no eligible completed pass for the window. It is not evidence of a failure or a successful repair. No history is retained when the extension worker restarts.
* **Sync off** and **status unavailable** are distinct from a deferral. The check cannot report on another window, an incognito window, or a popup.

The check reports the last completed grouping pass available to the current background session for this window, not a fresh test of each tab or a recording of what happened before you opened Settings. Moving the Settings tab between windows clears its displayed result. Check again only if you want the new window’s status. The diagnostic returns only one status; it does not return or save tab titles, URLs, or window IDs. Nothing here overrides the ownership guard or changes Space membership.
