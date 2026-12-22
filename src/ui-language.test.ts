import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The dashboard once shipped half English, half Spanish: the whole chart panel
 * was Spanish while the rest of the screen was English. A single untranslated
 * label ("1A" for one year) survived a manual review and was only caught in a
 * screenshot. Cheap source-level guard so it cannot happen a third time.
 */

const ACCENTED_SPANISH = /[áéíóúñ¿¡]/i;
const SPANISH_WORDS =
  /\b(velas?|decisiones|histórico|cargando|compró|vendió|sin operación)\b/i;
const SPANISH_RANGE_KEYS = /"1A"|"3A"|\bTodo\b/;

function sourceFiles(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [full] : [];
  });
}

describe("UI language", () => {
  it("keeps every component string in English", () => {
    const root = path.join(process.cwd(), "src", "components");
    const files = sourceFiles(root);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(ACCENTED_SPANISH.test(source), `Spanish accent in ${file}`).toBe(false);
      expect(SPANISH_WORDS.test(source), `Spanish word in ${file}`).toBe(false);
      expect(SPANISH_RANGE_KEYS.test(source), `Spanish range key in ${file}`).toBe(false);
    }
  });
});
