# Fine-grained Token, nur im SecretStorage

Die Anmeldung läuft über einen eingefügten Fine-grained Token, gespeichert ausschließlich im `SecretStorage` von Obsidian. `data.json` schied aus, weil der Token dort im Klartext im Vault läge. Der OAuth Device Flow schied aus, weil er eine registrierte App verlangt. Einen Fine-grained Token kann der Nutzer dagegen selbst anlegen und auf ein Repo begrenzen.

## Consequences

- Obsidian 1.11.4 ist Pflicht, einen Ersatzspeicher gibt es bewusst nicht.
- Wie `SecretStorage` auf iOS verschlüsselt, ist nicht dokumentiert. Deshalb empfehlen wir einen Token für nur ein Repo mit Ablaufdatum.
- Vaults teilen sich den Speicher auf Mobilgeräten offenbar. Der Name des Eintrags enthält daher einen zufälligen Teil je Vault.
