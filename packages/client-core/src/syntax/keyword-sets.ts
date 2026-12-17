import type { SyntaxLanguage } from './types.js';

export const TS_JS_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'declare', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
  'for', 'from', 'fun', 'func', 'function', 'get', 'guard', 'if', 'implements', 'import', 'in',
  'infer', 'instanceof', 'interface', 'is', 'keyof', 'let', 'namespace', 'new', 'nil', 'null',
  'of', 'override', 'package', 'private', 'protected', 'public', 'readonly', 'return', 'satisfies',
  'set', 'static', 'struct', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof',
  'undefined', 'val', 'var', 'void', 'when', 'while', 'with', 'yield'
]);

export const TS_JS_TYPES = new Set([
  'Array', 'Boolean', 'Date', 'Error', 'Map', 'Number', 'Object', 'Partial', 'Pick', 'Omit',
  'Promise', 'Readonly', 'ReadonlyArray', 'ReadonlySet', 'Record', 'RegExp', 'Required', 'Set',
  'String', 'Symbol', 'any', 'bigint', 'boolean', 'never', 'number', 'object', 'string', 'symbol',
  'unknown'
]);

export const PYTHON_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'case', 'class',
  'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if',
  'import', 'in', 'is', 'lambda', 'match', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'try', 'while', 'with', 'yield'
]);

export const PYTHON_TYPES = new Set([
  'Any', 'Callable', 'Dict', 'List', 'Optional', 'Sequence', 'Set', 'Tuple', 'Union', 'bool',
  'bytes', 'dict', 'float', 'int', 'list', 'object', 'set', 'str', 'tuple'
]);

export const RUST_KEYWORDS = new Set([
  'Self', 'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
  'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
  'mut', 'pub', 'ref', 'return', 'self', 'static', 'struct', 'super', 'trait', 'true', 'type',
  'unsafe', 'use', 'where', 'while'
]);

export const RUST_TYPES = new Set([
  'Arc', 'Box', 'Duration', 'HashMap', 'HashSet', 'Instant', 'Mutex', 'Option', 'Path', 'PathBuf',
  'Rc', 'Result', 'String', 'Vec', 'bool', 'char', 'f32', 'f64', 'i8', 'i16', 'i32', 'i64',
  'i128', 'isize', 'str', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize'
]);

export const GO_KEYWORDS = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
  'false', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'iota', 'map', 'nil',
  'package', 'range', 'return', 'select', 'struct', 'switch', 'true', 'type', 'var'
]);

export const GO_TYPES = new Set([
  'any', 'bool', 'byte', 'comparable', 'error', 'float32', 'float64', 'int', 'int8', 'int16',
  'int32', 'int64', 'rune', 'string', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr'
]);

export const SHELL_KEYWORDS = new Set([
  'case', 'do', 'done', 'elif', 'else', 'esac', 'export', 'fi', 'for', 'function', 'if', 'in',
  'local', 'readonly', 'return', 'set', 'shift', 'then', 'unset', 'until', 'while'
]);

export const SQL_KEYWORDS = new Set([
  'ADD', 'ALL', 'ALTER', 'AND', 'AS', 'ASC', 'BEGIN', 'BETWEEN', 'BY', 'CASE', 'COMMIT',
  'CREATE', 'DEFAULT', 'DELETE', 'DESC', 'DISTINCT', 'DROP', 'ELSE', 'END', 'EXISTS', 'FOREIGN',
  'FROM', 'GROUP', 'HAVING', 'IF', 'IN', 'INDEX', 'INNER', 'INSERT', 'INTO', 'IS', 'JOIN',
  'KEY', 'LEFT', 'LIKE', 'LIMIT', 'NOT', 'NULL', 'OFFSET', 'ON', 'OR', 'ORDER', 'OUTER',
  'PRAGMA', 'PRIMARY', 'REFERENCES', 'RIGHT', 'ROLLBACK', 'SELECT', 'SET', 'TABLE', 'THEN',
  'TRANSACTION', 'UNION', 'UNIQUE', 'UPDATE', 'VALUES', 'WHEN', 'WHERE', 'WITH'
]);

export const SQL_TYPES = new Set([
  'BIGINT', 'BLOB', 'BOOLEAN', 'CHAR', 'DATE', 'DATETIME', 'DECIMAL', 'DOUBLE', 'FLOAT', 'INT',
  'INTEGER', 'JSON', 'JSONB', 'NUMERIC', 'REAL', 'SERIAL', 'SMALLINT', 'TEXT', 'TIMESTAMP',
  'UUID', 'VARCHAR'
]);

export function resolveLanguageKeywords(lang: SyntaxLanguage): ReadonlySet<string> {
  if (lang === 'typescript' || lang === 'javascript') return TS_JS_KEYWORDS;
  if (lang === 'python') return PYTHON_KEYWORDS;
  if (lang === 'rust') return RUST_KEYWORDS;
  if (lang === 'go') return GO_KEYWORDS;
  if (lang === 'shell') return SHELL_KEYWORDS;
  return SQL_KEYWORDS;
}

export function resolveLanguageTypes(lang: SyntaxLanguage): ReadonlySet<string> | null {
  if (lang === 'typescript' || lang === 'javascript') return TS_JS_TYPES;
  if (lang === 'python') return PYTHON_TYPES;
  if (lang === 'rust') return RUST_TYPES;
  if (lang === 'go') return GO_TYPES;
  if (lang === 'sql') return SQL_TYPES;
  return null;
}
