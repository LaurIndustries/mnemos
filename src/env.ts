const settings = ["DB", "ONTOLOGY", "PORT", "EXPLORER", "NODE"] as const;
type MnemosSetting = (typeof settings)[number];

/** Reject old names even if the value is empty or the new name is also set. */
export function mnemosEnv(setting: MnemosSetting): string | undefined {
  const obsolete = settings.filter(key => process.env[`PI_KNOWLEDGE_GRAPH_${key}`] !== undefined);
  if (obsolete.length) {
    const replacements = obsolete.map(key => `PI_KNOWLEDGE_GRAPH_${key} → MNEMOS_${key}`).join(", ");
    throw new Error(`Legacy Mnemos environment variables are no longer supported: ${replacements}. Update the names and unset the old variables before starting Mnemos.`);
  }
  return process.env[`MNEMOS_${setting}`];
}
