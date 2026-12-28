// Fehler als reine Daten: Sie enthalten nie Token, Antworttexte oder Ursachen.

export interface Permission {
  name: string;
  level: string;
}

export type Problem =
  | { kind: "noToken" }
  | { kind: "auth" }
  /** `accepted`: Alternativen; jede nennt alle dafür nötigen Berechtigungen. */
  | { kind: "permission"; accepted: Permission[][] }
  | { kind: "notFound" }
  | { kind: "rateLimit"; retryAt: Date | null }
  | { kind: "offline" }
  | { kind: "server"; status: number }
  | { kind: "emptyRepo" }
  | { kind: "storage" }
  | { kind: "noRepo" }
  | { kind: "truncatedTree" }
  /** Ein Lese- oder Schreibzugriff auf den Vault ist gescheitert. */
  | { kind: "vault" }
  /** Die Plugin-Daten ließen sich nicht speichern. */
  | { kind: "state" }
  /** Ein geladener Inhalt passt nicht zu seinem SHA. */
  | { kind: "corrupt" }
  | { kind: "busy" }
  /** Repo oder Branch wurden seit der Übersicht gewechselt. */
  | { kind: "planOutdated" }
  | { kind: "unexpected"; status: number | null };

export type Result<T> = { ok: true; value: T } | { ok: false; problem: Problem };

export class ProblemError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.kind);
  }
}

/** Führt einen Vorgang aus und macht aus jedem Fehler ein `Result`. */
export async function attempt<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    // Unbekannte Fehler werden nicht durchgereicht, ihr Text könnte den Token enthalten.
    const problem: Problem =
      error instanceof ProblemError ? error.problem : { kind: "unexpected", status: null };
    return { ok: false, problem };
  }
}
