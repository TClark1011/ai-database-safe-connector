import type { AppliedView } from "@ai-database-safety-experiment/core";

/** Reads a `VIEW_DEFINITION` left to right, matching MySQL's rewritten form exactly. */
class DefinitionReader {
  private position = 0;

  constructor(private readonly text: string) {}

  /** Consumes `literal` if the text continues with it. */
  literal(literal: string): boolean {
    if (!this.text.startsWith(literal, this.position)) {
      return false;
    }
    this.position += literal.length;
    return true;
  }

  /** Consumes one backtick-quoted identifier, where a doubled backtick is a literal one. */
  identifier(): string | null {
    if (!this.literal("`")) {
      return null;
    }
    let name = "";
    while (this.position < this.text.length) {
      const char = this.text[this.position];
      this.position += 1;
      if (char !== "`") {
        name += char;
      } else if (this.literal("`")) {
        name += "`";
      } else {
        return name;
      }
    }
    return null;
  }

  /** Consumes `count` dot-separated identifiers, such as `` `db`.`table` ``. */
  qualified(count: number): string[] | null {
    const names: string[] = [];
    for (let index = 0; index < count; index += 1) {
      if (index > 0 && !this.literal(".")) {
        return null;
      }
      const name = this.identifier();
      if (name === null) {
        return null;
      }
      names.push(name);
    }
    return names;
  }

  /** Consumes a select list if each item is `` `db`.`table`.`col` AS `col` ``, else null. */
  fullColumns(database: string, table: string): string[] | null {
    const columns: string[] = [];
    do {
      const source = this.qualified(3);
      if (source === null || !this.literal(" AS ")) {
        return null;
      }
      const [sourceDatabase, sourceTable, column] = source;
      if (sourceDatabase !== database || sourceTable !== table || this.identifier() !== column) {
        return null;
      }
      columns.push(column);
    } while (this.literal(","));
    return columns;
  }

  atEnd(): boolean {
    return this.position === this.text.length;
  }
}

/**
 * Classifies a Safe Schema view from its `VIEW_DEFINITION` (ADR 0011). Its columns are full only if
 * the whole definition is bare column references to the same-named table in `database`, in
 * MySQL's rewritten form; otherwise the view reads as having no Full Columns.
 */
export function classifyView(name: string, definition: string, database: string): AppliedView {
  const hidden: AppliedView = { name, fullColumns: [], exact: false };
  const reader = new DefinitionReader(definition);
  if (!reader.literal("select ")) {
    return hidden;
  }
  const columns = reader.fullColumns(database, name);
  if (columns === null || !reader.literal(" from ")) {
    return hidden;
  }
  const source = reader.qualified(2);
  if (source?.[0] !== database || source[1] !== name || !reader.atEnd()) {
    return hidden;
  }
  return { name, fullColumns: columns, exact: true };
}
