# GitHub REST API statt Git-Protokoll

Das Plugin spricht direkt mit der Git-Datenbank von GitHub über die REST API (Ref, Commit, Tree, Blob) und führt kein lokales Git-Repository. Auf iOS gibt es kein Git, und eine JavaScript-Umsetzung müsste Verlauf und Packfiles im knappen Speicher der App halten. Für den Abgleich genügen die Blob-SHAs aus dem Tree.

## Consequences

- Das Plugin funktioniert nur mit GitHub, und jede geänderte Datei kostet eine Anfrage.
- Es gehört nicht in einen Vault, der schon ein Git-Klon ist: Git hielte die geschriebenen Dateien für eigene Änderungen des Nutzers.
- Uploads entstehen als ein Commit auf dem gelesenen Stand und werden nie mit `force` gesetzt. Hat sich der Branch bewegt, wird neu abgeglichen.
