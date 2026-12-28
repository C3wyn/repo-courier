# Sync-Kern ohne Obsidian, mit einer Testnaht

Der Sync-Kern importiert `obsidian` nicht. HTTP, Vault, Speicher und Uhr bekommt er von außen. Getestet wird nur über seinen öffentlichen Zugang, gegen einen Vault im Speicher und ein auf HTTP-Ebene nachgebildetes GitHub. So lassen sich Abbrüche nach jedem Schreibschritt und fremde Commits während eines Syncs automatisch prüfen, was auf einem iPhone kaum möglich ist.

## Consequences

Die Anbindung an Obsidian bleibt dünn, weil sie von diesen Tests nicht erfasst wird. Verhalten, das an iOS oder Obsidian hängt, braucht weiterhin einen Test auf dem Gerät.
