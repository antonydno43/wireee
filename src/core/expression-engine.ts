export interface ExpressionScope {
  trigger?: unknown;
  input?: unknown;
  prev?: unknown;
  nodes?: Record<string, unknown>;
  loop?: {
    item: unknown;
    index: number;
    total: number;
  };
  vars?: Record<string, unknown>;
  /** Workspace environment variables ({NAME: value}) — decrypted server-side
   *  by the execution engine (F05); available as {{env.NAME}}. */
  env?: Record<string, unknown>;
}

export interface ExpressionWarning {
  expression: string;
  message: string;
}

export interface ExpressionResolutionResult {
  value: unknown;
  warnings: ExpressionWarning[];
  errors: string[];
}

type TokenType =
  | 'NUMBER'
  | 'STRING'
  | 'BOOLEAN'
  | 'NULL'
  | 'IDENT'
  | 'DOT'
  | 'LBRACKET'
  | 'RBRACKET'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'OP';

interface Token {
  type: TokenType;
  value: string;
}

const MAX_EXPRESSION_LENGTH = 500;

export function tokenizeExpression(expr: string): Token[] {
  if (expr.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(`Expression exceeds maximum length of ${MAX_EXPRESSION_LENGTH} characters.`);
  }
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '.') {
      tokens.push({ type: 'DOT', value: '.' });
      i++;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'LBRACKET', value: '[' });
      i++;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'RBRACKET', value: ']' });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',' });
      i++;
      continue;
    }
    // Two-char operators
    const two = expr.slice(i, i + 2);
    if (['>=', '<=', '==', '!=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'OP', value: two });
      i += 2;
      continue;
    }
    if (['+', '-', '*', '/', '%', '>', '<', '!'].includes(ch)) {
      tokens.push({ type: 'OP', value: ch });
      i++;
      continue;
    }
    // Quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let str = '';
      let closed = false;
      while (i < expr.length) {
        if (expr[i] === '\\' && i + 1 < expr.length) {
          str += expr[i + 1];
          i += 2;
          continue;
        }
        if (expr[i] === quote) {
          closed = true;
          i++;
          break;
        }
        str += expr[i];
        i++;
      }
      if (!closed) {
        throw new Error('Unterminated string literal in expression.');
      }
      tokens.push({ type: 'STRING', value: str });
      continue;
    }
    // Number
    if (/[0-9]/.test(ch)) {
      let num = '';
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        num += expr[i];
        i++;
      }
      if (Number.isNaN(Number(num))) {
        throw new Error(`Invalid number literal "${num}".`);
      }
      tokens.push({ type: 'NUMBER', value: num });
      continue;
    }
    // Identifier / keyword
    if (/[a-zA-Z_$]/.test(ch)) {
      let ident = '';
      while (i < expr.length && /[a-zA-Z0-9_$-]/.test(expr[i])) {
        ident += expr[i];
        i++;
      }
      if (ident === 'true' || ident === 'false') {
        tokens.push({ type: 'BOOLEAN', value: ident });
      } else if (ident === 'null') {
        tokens.push({ type: 'NULL', value: 'null' });
      } else {
        tokens.push({ type: 'IDENT', value: ident });
      }
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in expression.`);
  }
  return tokens;
}

const SAFE_FUNCTIONS: Record<string, (...args: unknown[]) => unknown> = {
  upper: (v) => String(v ?? '').toUpperCase(),
  lower: (v) => String(v ?? '').toLowerCase(),
  trim: (v) => String(v ?? '').trim(),
  len: (v) => {
    if (Array.isArray(v) || typeof v === 'string') return v.length;
    if (v && typeof v === 'object') return Object.keys(v).length;
    return 0;
  },
  round: (v, decimals = 0) => {
    const n = Number(v);
    const d = Number(decimals) || 0;
    const factor = Math.pow(10, d);
    return Math.round(n * factor) / factor;
  },
  floor: (v) => Math.floor(Number(v)),
  ceil: (v) => Math.ceil(Number(v)),
  abs: (v) => Math.abs(Number(v)),
  coalesce: (...args) => args.find((a) => a !== undefined && a !== null && a !== ''),
  default: (val, fallback) => (val === undefined || val === null || val === '' ? fallback : val),
  concat: (...args) => args.map((a) => (a === undefined || a === null ? '' : String(a))).join(''),
  replace: (str, search, replacement) =>
    String(str ?? '').split(String(search ?? '')).join(String(replacement ?? '')),
  split: (str, sep = ',') => String(str ?? '').split(String(sep)),
  join: (arr, sep = ', ') => (Array.isArray(arr) ? arr.join(String(sep)) : String(arr ?? '')),
  json: (val) => JSON.stringify(val),
  parseJson: (str) => JSON.parse(String(str)),
  now: () => new Date().toISOString(),
  toNumber: (val) => Number(val),
  toString: (val: unknown) => (val === undefined || val === null ? '' : String(val)),
  toBoolean: (val) => Boolean(val),
  contains: (container, needle) => {
    if (Array.isArray(container)) return container.includes(needle);
    return String(container ?? '').includes(String(needle ?? ''));
  },
};

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class SafeParser {
  private tokens: Token[];
  private pos = 0;
  private scope: ExpressionScope;
  public warnings: ExpressionWarning[] = [];
  private rawExpr: string;

  constructor(tokens: Token[], scope: ExpressionScope, rawExpr: string) {
    this.tokens = tokens;
    this.scope = scope;
    this.rawExpr = rawExpr;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    return this.tokens[this.pos++];
  }

  public parse(): unknown {
    if (this.tokens.length === 0) return '';
    const result = this.parseLogicalOr();
    if (this.pos < this.tokens.length) {
      throw new Error(`Unexpected token "${this.tokens[this.pos].value}" in expression.`);
    }
    return result;
  }

  private parseLogicalOr(): unknown {
    let left = this.parseLogicalAnd();
    while (this.peek()?.type === 'OP' && this.peek()?.value === '||') {
      this.consume();
      const right = this.parseLogicalAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  }

  private parseLogicalAnd(): unknown {
    let left = this.parseComparison();
    while (this.peek()?.type === 'OP' && this.peek()?.value === '&&') {
      this.consume();
      const right = this.parseComparison();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  }

  private parseComparison(): unknown {
    let left = this.parseAdditive();
    while (
      this.peek()?.type === 'OP' &&
      ['==', '!=', '>', '<', '>=', '<='].includes(this.peek()!.value)
    ) {
      const op = this.consume().value;
      const right = this.parseAdditive();
      switch (op) {
        case '==':
          left = left == right;
          break;
        case '!=':
          left = left != right;
          break;
        case '>':
          left = Number(left) > Number(right);
          break;
        case '<':
          left = Number(left) < Number(right);
          break;
        case '>=':
          left = Number(left) >= Number(right);
          break;
        case '<=':
          left = Number(left) <= Number(right);
          break;
      }
    }
    return left;
  }

  private parseAdditive(): unknown {
    let left = this.parseMultiplicative();
    while (this.peek()?.type === 'OP' && ['+', '-'].includes(this.peek()!.value)) {
      const op = this.consume().value;
      const right = this.parseMultiplicative();
      if (op === '+') {
        if (typeof left === 'string' || typeof right === 'string') {
          left = `${left ?? ''}${right ?? ''}`;
        } else {
          left = Number(left ?? 0) + Number(right ?? 0);
        }
      } else {
        left = Number(left ?? 0) - Number(right ?? 0);
      }
    }
    return left;
  }

  private parseMultiplicative(): unknown {
    let left = this.parseUnary();
    while (this.peek()?.type === 'OP' && ['*', '/', '%'].includes(this.peek()!.value)) {
      const op = this.consume().value;
      const right = this.parseUnary();
      if (op === '*') left = Number(left ?? 0) * Number(right ?? 0);
      else if (op === '/') {
        const denom = Number(right ?? 0);
        if (denom === 0) throw new Error('Division by zero in expression.');
        left = Number(left ?? 0) / denom;
      } else {
        left = Number(left ?? 0) % Number(right ?? 0);
      }
    }
    return left;
  }

  private parseUnary(): unknown {
    if (this.peek()?.type === 'OP' && (this.peek()!.value === '!' || this.peek()!.value === '-')) {
      const op = this.consume().value;
      const val = this.parseUnary();
      return op === '!' ? !val : -Number(val);
    }
    return this.parsePrimary();
  }

  private parsePrimary(): unknown {
    const tok = this.peek();
    if (!tok) throw new Error('Unexpected end of expression.');

    if (tok.type === 'NUMBER') {
      this.consume();
      return Number(tok.value);
    }
    if (tok.type === 'STRING') {
      this.consume();
      return tok.value;
    }
    if (tok.type === 'BOOLEAN') {
      this.consume();
      return tok.value === 'true';
    }
    if (tok.type === 'NULL') {
      this.consume();
      return null;
    }
    if (tok.type === 'LPAREN') {
      this.consume();
      const inner = this.parseLogicalOr();
      if (this.peek()?.type !== 'RPAREN') {
        throw new Error('Expected closing ")" in expression.');
      }
      this.consume();
      return this.parsePostfix(inner, 'expr');
    }
    if (tok.type === 'IDENT') {
      this.consume();
      // Function call?
      if (this.peek()?.type === 'LPAREN') {
        const fn = SAFE_FUNCTIONS[tok.value];
        if (!fn) {
          throw new Error(
            `Function "${tok.value}" is not in the allowlisted expression functions.`
          );
        }
        this.consume(); // '('
        const args: unknown[] = [];
        while (this.peek() && this.peek()!.type !== 'RPAREN') {
          args.push(this.parseLogicalOr());
          if (this.peek()?.type === 'COMMA') {
            this.consume();
          } else {
            break;
          }
        }
        if (this.peek()?.type !== 'RPAREN') {
          throw new Error(`Expected closing ")" after arguments to ${tok.value}().`);
        }
        this.consume();
        const result = fn(...args);
        return this.parsePostfix(result, `${tok.value}()`);
      }

      // Root scope lookup
      const rootMap: Record<string, unknown> = {
        trigger: this.scope.trigger,
        input: this.scope.input ?? this.scope.prev,
        prev: this.scope.prev ?? this.scope.input,
        nodes: this.scope.nodes ?? {},
        loop: this.scope.loop,
        vars: this.scope.vars ?? {},
        env: this.scope.env ?? {},
      };
      if (!(tok.value in rootMap)) {
        // Fallback: check inside input/prev object directly if user wrote {{amount}}
        const inputObj = this.scope.input ?? this.scope.prev;
        if (inputObj && typeof inputObj === 'object' && tok.value in (inputObj as Record<string, unknown>)) {
          const val = (inputObj as Record<string, unknown>)[tok.value];
          return this.parsePostfix(val, tok.value);
        }
        this.warnings.push({
          expression: this.rawExpr,
          message: `Unknown root reference "${tok.value}". Use trigger, input, prev, nodes, loop, vars, or env.`,
        });
        return this.parsePostfix(undefined, tok.value);
      }
      return this.parsePostfix(rootMap[tok.value], tok.value);
    }

    throw new Error(`Unexpected token "${tok.value}" in expression.`);
  }

  private parsePostfix(current: unknown, pathSoFar: string): unknown {
    let val = current;
    let path = pathSoFar;

    while (this.peek()?.type === 'DOT' || this.peek()?.type === 'LBRACKET') {
      const next = this.consume();
      if (next.type === 'DOT') {
        const prop = this.peek();
        if (!prop || (prop.type !== 'IDENT' && prop.type !== 'NUMBER')) {
          throw new Error(`Expected property name after "." at "${path}".`);
        }
        this.consume();
        if (BLOCKED_KEYS.has(prop.value)) {
          throw new Error(`Access to property "${prop.value}" is forbidden.`);
        }
        path = `${path}.${prop.value}`;
        if (val !== null && val !== undefined && typeof val === 'object') {
          val = (val as Record<string, unknown>)[prop.value];
          if (val === undefined) {
            this.warnings.push({
              expression: this.rawExpr,
              message: `Field "${path}" was not found (resolved to undefined).`,
            });
          }
        } else {
          this.warnings.push({
            expression: this.rawExpr,
            message: `Cannot read "${prop.value}" on ${val === null ? 'null' : typeof val} at "${path}".`,
          });
          val = undefined;
        }
      } else {
        // Bracket index/key
        const idxVal = this.parseLogicalOr();
        if (this.peek()?.type !== 'RBRACKET') {
          throw new Error(`Expected closing "]" after index at "${path}".`);
        }
        this.consume();
        const keyStr = String(idxVal);
        if (BLOCKED_KEYS.has(keyStr)) {
          throw new Error(`Access to property "${keyStr}" is forbidden.`);
        }
        path = `${path}[${keyStr}]`;
        if (Array.isArray(val)) {
          const idx = Number(idxVal);
          val = Number.isInteger(idx) ? val[idx] : undefined;
        } else if (val !== null && val !== undefined && typeof val === 'object') {
          val = (val as Record<string, unknown>)[keyStr];
        } else {
          val = undefined;
        }
        if (val === undefined) {
          this.warnings.push({
            expression: this.rawExpr,
            message: `Index/key "${path}" resolved to undefined.`,
          });
        }
      }
    }

    return val;
  }
}

export function evaluateExpression(
  expression: string,
  scope: ExpressionScope
): ExpressionResolutionResult {
  const warnings: ExpressionWarning[] = [];
  const errors: string[] = [];
  try {
    const tokens = tokenizeExpression(expression.trim());
    const parser = new SafeParser(tokens, scope, expression.trim());
    const value = parser.parse();
    warnings.push(...parser.warnings);
    return { value, warnings, errors };
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Invalid expression.');
    return { value: undefined, warnings, errors };
  }
}

const MUSTACHE_REGEX = /\{\{([\s\S]*?)\}\}/g;

export function resolveTemplateString(
  template: string,
  scope: ExpressionScope
): ExpressionResolutionResult {
  const warnings: ExpressionWarning[] = [];
  const errors: string[] = [];

  if (!template.includes('{{')) {
    return { value: template, warnings, errors };
  }

  // Exact single expression like "{{trigger.amount}}" preserves original non-string type (number/object/array/boolean)
  const trimmed = template.trim();
  if (trimmed.startsWith('{{') && trimmed.endsWith('}}')) {
    const matches = [...trimmed.matchAll(MUSTACHE_REGEX)];
    if (matches.length === 1 && matches[0][0] === trimmed) {
      return evaluateExpression(matches[0][1], scope);
    }
  }

  const resolved = template.replace(MUSTACHE_REGEX, (_full, inner: string) => {
    const res = evaluateExpression(inner, scope);
    warnings.push(...res.warnings);
    errors.push(...res.errors);
    if (res.value === undefined || res.value === null) return '';
    if (typeof res.value === 'object') return JSON.stringify(res.value);
    return String(res.value);
  });

  return { value: resolved, warnings, errors };
}

export function resolveValueDeep(
  input: unknown,
  scope: ExpressionScope
): ExpressionResolutionResult {
  const warnings: ExpressionWarning[] = [];
  const errors: string[] = [];

  function walk(val: unknown): unknown {
    if (typeof val === 'string') {
      const res = resolveTemplateString(val, scope);
      warnings.push(...res.warnings);
      errors.push(...res.errors);
      return res.value;
    }
    if (Array.isArray(val)) {
      return val.map((item) => walk(item));
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        out[k] = walk(v);
      }
      return out;
    }
    return val;
  }

  const value = walk(input);
  return { value, warnings, errors };
}

export function validateExpressionSyntax(template: string): string[] {
  const errors: string[] = [];
  if (!template.includes('{{')) return errors;

  // Check unbalanced braces
  const openCount = (template.match(/\{\{/g) || []).length;
  const closeCount = (template.match(/\}\}/g) || []).length;
  if (openCount !== closeCount) {
    errors.push('Unbalanced expression braces {{ }}.');
    return errors;
  }

  const matches = [...template.matchAll(MUSTACHE_REGEX)];
  for (const m of matches) {
    const inner = m[1].trim();
    if (!inner) {
      errors.push('Empty expression {{ }} is not allowed.');
      continue;
    }
    try {
      const tokens = tokenizeExpression(inner);
      // Validate syntax using an empty scope
      const parser = new SafeParser(tokens, { trigger: {}, input: {}, prev: {}, nodes: {}, vars: {} }, inner);
      parser.parse();
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Invalid expression syntax.');
    }
  }
  return errors;
}

export function extractFieldsForPicker(
  obj: unknown,
  prefix: string,
  depth = 0
): Array<{ path: string; type: string; preview: string }> {
  if (depth > 4 || obj === null || obj === undefined) return [];
  const results: Array<{ path: string; type: string; preview: string }> = [];

  if (Array.isArray(obj)) {
    results.push({
      path: prefix,
      type: `array[${obj.length}]`,
      preview: JSON.stringify(obj).slice(0, 60),
    });
    if (obj.length > 0 && typeof obj[0] === 'object') {
      results.push(...extractFieldsForPicker(obj[0], `${prefix}[0]`, depth + 1));
    }
    return results;
  }

  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const p = `${prefix}.${k}`;
      if (v === null) {
        results.push({ path: p, type: 'null', preview: 'null' });
      } else if (Array.isArray(v)) {
        results.push(...extractFieldsForPicker(v, p, depth + 1));
      } else if (typeof v === 'object') {
        results.push({ path: p, type: 'object', preview: '{...}' });
        results.push(...extractFieldsForPicker(v, p, depth + 1));
      } else {
        results.push({
          path: p,
          type: typeof v,
          preview: String(v).slice(0, 50),
        });
      }
    }
  }
  return results;
}
