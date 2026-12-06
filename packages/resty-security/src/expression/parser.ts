/**
 * @since 9.1.0
 * Rule expression parser.
 *
 * The grammar is deliberately small and closed, and it is parsed **once**, at declaration time.
 * The resulting AST is cached on the rule, so a request only walks the tree — there is no parsing
 * per request. Anything outside the grammar is a parse error at boot, never a runtime "assume
 * allowed": a typo in a rule must not silently open an endpoint.
 *
 * Grammar:
 *
 * ```text
 * expression := or
 * or         := and ( "or" and )*
 * and        := unary ( "and" "unary" )*
 * unary      := "not" unary | "!" unary | primary
 * primary    := "(" expression ")" | call | comparison
 * call       := name "(" (string ("," string)*)? ")"
 * comparison := operand ( "==" | "!=" ) operand
 * operand    := valueCall | reference | literal
 * valueCall  := ( "header" | "query" ) "(" string ")"
 * reference  := "identity" "." name | "result" "." name | "path" | "method" | "#" name
 * ```
 */

/**
 * @since 9.1.0
 * @type
 * @name ExpressionNode
 *
 * @description
 * One parsed rule, as a tree the evaluator walks.
 */
export type ExpressionNode =
  | {kind: "and"; left: ExpressionNode; right: ExpressionNode}
  | {kind: "or"; left: ExpressionNode; right: ExpressionNode}
  | {kind: "not"; operand: ExpressionNode}
  | {kind: "call"; name: string; args: Array<string>}
  | {kind: "compare"; operator: "==" | "!="; left: Operand; right: Operand};

/**
 * @since 9.1.0
 * @type
 * @name Operand
 *
 * @description
 * A value comparison reads: the left or right side of `==` / `!=`.
 *
 * Everything here answers a value at evaluation time; only `param` is restricted to a route rule,
 * because a method interceptor has no resolved route.
 */
export type Operand =
  | {kind: "path"; root: "identity" | "result"; path: string}
  | {kind: "param"; name: string}
  /** `header('name')`, case insensitive like an http header */
  | {kind: "header"; name: string}
  /** `query('name')` */
  | {kind: "query"; name: string}
  /** the request path or method */
  | {kind: "request"; field: "path" | "method"}
  | {kind: "literal"; value: string | number | boolean};

/**
 * Functions that answer a boolean, used on their own
 */
const CALLS = new Set([
  "allow",
  "deny",
  "identified",
  "guest",
  "inGrant",
  "inAnyGrant",
  "may",
  "mayAny"
]);

/**
 * Functions that answer a value, used inside a comparison
 */
const VALUE_CALLS = new Set(["header", "query"]);

/**
 * Bare names that read the request
 */
const REQUEST_FIELDS: Array<string> = ["path", "method"];

/**
 * Every boolean rule function the grammar accepts.
 *
 * Exported so a test can assert each one is both accepted **and** implemented by the evaluator: a
 * name added here without a branch in `evaluateExpression` would silently answer `false`, which for
 * a security rule is the safe direction but still a bug nobody notices.
 * @since 9.1.0
 */
export const RULE_FUNCTIONS: ReadonlyArray<string> = Object.freeze(Array.from(CALLS));

/**
 * Every value function the grammar accepts, usable inside a comparison
 * @since 9.1.0
 */
export const VALUE_FUNCTIONS: ReadonlyArray<string> = Object.freeze(Array.from(VALUE_CALLS));

/**
 * Every bare name that reads the request
 * @since 9.1.0
 */
export const REQUEST_READERS: ReadonlyArray<string> = Object.freeze(REQUEST_FIELDS.slice());

type Token =
  | {type: "name"; value: string}
  | {type: "string"; value: string}
  | {type: "number"; value: number}
  | {type: "op"; value: string}
  | {type: "param"; value: string}
  | {type: "punct"; value: string};

function tokenize(source: string): Array<Token> {
  const tokens: Array<Token> = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      index++;
      continue;
    }
    if (char === "(" || char === ")" || char === "," || char === ".") {
      tokens.push({type: "punct", value: char});
      index++;
      continue;
    }
    if (source.startsWith("==", index) || source.startsWith("!=", index)) {
      tokens.push({type: "op", value: source.slice(index, index + 2)});
      index += 2;
      continue;
    }
    if (char === "!") {
      tokens.push({type: "op", value: "!"});
      index++;
      continue;
    }
    if (char === "#") {
      const match = /^#([A-Za-z_][A-Za-z0-9_]*)/.exec(source.slice(index));
      if (!match) {
        throw new Error(`invalid parameter reference at position ${index}`);
      }
      tokens.push({type: "param", value: match[1]});
      index += match[0].length;
      continue;
    }
    if (char === "'" || char === "\"") {
      const quote = char;
      let value = "";
      index++;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === "\\" && index + 1 < source.length) {
          index++;
        }
        value += source[index++];
      }
      if (index >= source.length) {
        throw new Error("unterminated string literal");
      }
      index++;
      tokens.push({type: "string", value});
      continue;
    }
    const number = /^-?\d+(\.\d+)?/.exec(source.slice(index));
    if (number) {
      tokens.push({type: "number", value: Number(number[0])});
      index += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (name) {
      tokens.push({type: "name", value: name[0]});
      index += name[0].length;
      continue;
    }
    throw new Error(`unexpected character "${char}" at position ${index}`);
  }
  return tokens;
}

/**
 * Recursive descent parser for one rule expression.
 *
 * Precedence, lowest first: `or`, `and`, `not`/`!`, comparison. A public entry point is
 * `parseExpression`; this class is the implementation.
 */
class Parser {
  private position = 0;

  /**
   * @param tokens output of the tokenizer
   */
  constructor(private readonly tokens: Array<Token>) {
  }

  /**
   * Parse the whole token list
   *
   * @returns the expression tree
   * @throws Error when a token is left over, which means the expression was incomplete
   */
  parse(): ExpressionNode {
    const node = this.parseOr();
    if (this.position < this.tokens.length) {
      throw new Error(`unexpected token "${this.describe(this.tokens[this.position])}"`);
    }
    return node;
  }

  /**
   * `a or b or c`, left associative
   */
  private parseOr(): ExpressionNode {
    let left = this.parseAnd();
    while (this.peekName("or")) {
      this.position++;
      left = {kind: "or", left, right: this.parseAnd()};
    }
    return left;
  }

  /**
   * `a and b and c`, left associative and binding tighter than `or`
   */
  private parseAnd(): ExpressionNode {
    let left = this.parseUnary();
    while (this.peekName("and")) {
      this.position++;
      left = {kind: "and", left, right: this.parseUnary()};
    }
    return left;
  }

  /**
   * `not x` or `!x`
   *
   * The symbolic form is accepted because `!` is what people type; both produce the same node.
   */
  private parseUnary(): ExpressionNode {
    if (this.peekName("not")) {
      this.position++;
      return {kind: "not", operand: this.parseUnary()};
    }
    if (this.peekOp("!")) {
      this.position++;
      return {kind: "not", operand: this.parseUnary()};
    }
    return this.parsePrimary();
  }

  /**
   * A parenthesized expression, a function call, or a comparison
   */
  private parsePrimary(): ExpressionNode {
    const token = this.tokens[this.position];
    if (!token) {
      throw new Error("unexpected end of expression");
    }
    if (token.type === "punct" && token.value === "(") {
      this.position++;
      const node = this.parseOr();
      this.expectPunct(")");
      return node;
    }
    if (token.type === "name") {
      const next = this.tokens[this.position + 1];
      /**
       * A value function - `header('x')` - is an operand, so it must reach a comparison. Only a
       * boolean function becomes a node of its own.
       */
      if (next && next.type === "punct" && next.value === "(" && !VALUE_CALLS.has(token.value)) {
        return this.parseCall(token.value);
      }
      return this.parseCompare();
    }
    return this.parseCompare();
  }

  /**
   * Finish a call whose name has been consumed
   *
   * A boolean function takes optional string arguments; a value function (`header`, `query`) is
   * routed to the comparison parser instead, because a bare `header('x')` has nothing to answer.
   *
   * @param name function name already read
   */
  private parseCall(name: string): ExpressionNode {
    if (!CALLS.has(name)) {
      throw new Error(
        `unknown rule function "${name}", expected one of ${Array.from(CALLS).join(", ")} ` +
        "(a value function such as header('x') must be used inside a comparison)"
      );
    }
    this.position++;
    this.expectPunct("(");
    const args: Array<string> = [];
    if (!this.peekPunct(")")) {
      do {
        const token = this.tokens[this.position];
        if (!token || token.type !== "string") {
          throw new Error(`"${name}" expects string arguments`);
        }
        args.push(token.value);
        this.position++;
      } while (this.consumePunct(","));
    }
    this.expectPunct(")");
    return {kind: "call", name, args};
  }

  /**
   * `header('x')` or `query('q')`, always one string argument
   * @param name
   * @private
   */
  private parseValueCall(name: string): Operand {
    this.position++;
    this.expectPunct("(");
    const token = this.tokens[this.position];
    if (!token || token.type !== "string") {
      throw new Error(`"${name}" expects one string argument`);
    }
    this.position++;
    this.expectPunct(")");
    return name === "header" ? {kind: "header", name: token.value} : {kind: "query", name: token.value};
  }

  /**
   * `left == right` or `left != right`, with a value function as the left operand
   */
  private parseCompare(): ExpressionNode {
    const left = this.parseOperand();
    const token = this.tokens[this.position];
    if (!token || token.type !== "op" || (token.value !== "==" && token.value !== "!=")) {
      throw new Error("a rule must be a function call or a comparison");
    }
    this.position++;
    const right = this.parseOperand();
    return {kind: "compare", operator: token.value, left, right};
  }

  /**
   * One side of a comparison: a literal, an identity field, a route param, a request field or a
   * value function
   */
  private parseOperand(): Operand {
    const token = this.tokens[this.position];
    if (!token) {
      throw new Error("unexpected end of expression");
    }
    if (token.type === "string" || token.type === "number") {
      this.position++;
      return {kind: "literal", value: token.value};
    }
    if (token.type === "param") {
      this.position++;
      return {kind: "param", name: token.value};
    }
    if (token.type === "name") {
      if (token.value === "true" || token.value === "false") {
        this.position++;
        return {kind: "literal", value: token.value === "true"};
      }
      if (REQUEST_FIELDS.indexOf(token.value) !== -1) {
        const field = token.value as "path" | "method";
        this.position++;
        return {kind: "request", field};
      }
      const nextToken = this.tokens[this.position + 1];
      if (VALUE_CALLS.has(token.value) && nextToken && nextToken.type === "punct" && nextToken.value === "(") {
        return this.parseValueCall(token.value);
      }
      if (token.value === "identity" || token.value === "result") {
        const root = token.value;
        this.position++;
        this.expectPunct(".");
        const nameToken = this.tokens[this.position];
        if (!nameToken || nameToken.type !== "name") {
          throw new Error(`expected a property after "${root}."`);
        }
        this.position++;
        return {kind: "path", root, path: nameToken.value};
      }
    }
    throw new Error(`unexpected token "${this.describe(token)}" in comparison`);
  }

  /**
   * Whether the next token is this word, without consuming it
   * @param value the word
   */
  private peekName(value: string): boolean {
    const token = this.tokens[this.position];
    return !!token && token.type === "name" && token.value === value;
  }

  /**
   * Whether the next token is this operator, without consuming it
   * @param value the operator
   */
  private peekOp(value: string): boolean {
    const token = this.tokens[this.position];
    return !!token && token.type === "op" && token.value === value;
  }

  /**
   * Whether the next token is this punctuation, without consuming it
   * @param value the punctuation
   */
  private peekPunct(value: string): boolean {
    const token = this.tokens[this.position];
    return !!token && token.type === "punct" && token.value === value;
  }

  /**
   * Consume this punctuation when it is next
   * @param value the punctuation
   * @returns whether it was consumed
   */
  private consumePunct(value: string): boolean {
    if (this.peekPunct(value)) {
      this.position++;
      return true;
    }
    return false;
  }

  /**
   * Require this punctuation
   * @param value the punctuation
   * @throws Error naming what was expected when it is missing
   */
  private expectPunct(value: string): void {
    if (!this.consumePunct(value)) {
      throw new Error(`expected "${value}"`);
    }
  }

  /**
   * Render a token for an error message
   * @param token the token
   */
  private describe(token: Token): string {
    return token.type === "punct" || token.type === "op" ? token.value : String((token as any).value);
  }
}

/**
 * @since 9.1.0
 * Parse a rule expression.
 *
 * Called once per rule at declaration time; the AST it returns is what a request evaluates, so no
 * parsing happens while serving traffic. Throws on anything the grammar does not cover.
 *
 * @param source
 */
export function parseExpression(source: string): ExpressionNode {
  if (typeof source !== "string" || source.trim().length === 0) {
    throw new Error("rule expression is empty");
  }
  return new Parser(tokenize(source)).parse();
}
