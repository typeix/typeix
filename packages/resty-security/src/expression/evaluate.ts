import {Identity, grantForRole, holdsGrant} from "../identity/model";
import {ExpressionNode, Operand} from "./parser";

/**
 * @since 9.1.0
 * Read a header case insensitively, accepting the `string[]` shape node can produce
 * @param headers
 * @param name
 */
export function readHeaderValue(headers: any, name: string): any {
  if (headers === undefined || headers === null) {
    return undefined;
  }
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) {
      continue;
    }
    const value = headers[key];
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/**
 * @since 9.1.0
 * Read a query value, `URLSearchParams` and a plain record both work
 * @param query
 * @param name
 */
export function readQueryValue(query: any, name: string): any {
  if (query === undefined || query === null) {
    return undefined;
  }
  if (typeof query.get === "function") {
    return query.get(name);
  }
  return query[name];
}

/**
 * @since 9.1.0
 * @interface
 * @name ExpressionScope
 *
 * @description
 * Everything a rule can read while being evaluated
 */
export interface ExpressionScope {
  /** resolved once per request, the same object the handler sees */
  identity: Identity;
  /** route params, `#id` in a rule */
  params?: Record<string, any>;
  /** request headers, `header('x-api-version')` in a rule */
  headers?: Record<string, any>;
  /** query string, `query('page')` in a rule, `URLSearchParams` or a record */
  query?: any;
  /** request path, `path` in a rule */
  path?: string;
  /** request method, `method` in a rule */
  method?: string;
  /** handler return value, available to `@GuardResult` */
  result?: any;
  /** prefix that turns a role name into a grant, defaults to `ROLE_` */
  rolePrefix?: string;
}

function read(value: any, path: string): any {
  if (value === null || value === undefined) {
    return undefined;
  }
  /**
   * A plain record - the handler result - is read by its own field first, so `result.owner`
   * works. An identity is read through its known fields, then `attributes`, because a nested
   * object such as `attributes.tenant` must stay reachable as `identity.tenant`.
   */
  if (Object.prototype.hasOwnProperty.call(value, path)) {
    return value[path];
  }
  if (value.attributes !== null && value.attributes !== undefined && path in value.attributes) {
    return value.attributes[path];
  }
  return undefined;
}

function operandValue(operand: Operand, scope: ExpressionScope): any {
  switch (operand.kind) {
    case "literal":
      return operand.value;
    case "param":
      return scope.params?.[operand.name];
    case "header":
      return readHeaderValue(scope.headers, operand.name);
    case "query":
      return readQueryValue(scope.query, operand.name);
    case "request":
      return operand.field === "path" ? scope.path : scope.method;
    case "path":
      return read(operand.root === "identity" ? scope.identity : scope.result, operand.path);
    /* istanbul ignore next: the parser only produces the operand kinds above */
    default:
      return undefined;
  }
}

function compare(left: any, right: any, operator: "==" | "!="): boolean {
  /** compare as strings when either side is a string, so a route param matches a numeric attribute */
  const equal = typeof left === "string" || typeof right === "string" ?
    String(left) === String(right) :
    left === right;
  return operator === "==" ? equal : !equal;
}

/**
 * @since 9.1.0
 * Evaluate a parsed rule against a scope.
 *
 * The AST was built once at declaration time, so this is the only work a request does. Unknown
 * functions cannot reach here: the parser rejects them, so the switches are exhaustive.
 *
 * @param node
 * @param scope
 */
export function evaluateExpression(node: ExpressionNode, scope: ExpressionScope): boolean {
  const rolePrefix = scope.rolePrefix ?? "ROLE_";
  switch (node.kind) {
    case "and":
      return evaluateExpression(node.left, scope) && evaluateExpression(node.right, scope);
    case "or":
      return evaluateExpression(node.left, scope) || evaluateExpression(node.right, scope);
    case "not":
      return !evaluateExpression(node.operand, scope);
    case "compare":
      return compare(
        operandValue(node.left, scope),
        operandValue(node.right, scope),
        node.operator
      );
    default:
      break;
  }
  const {identity} = scope;
  switch (node.name) {
    case "allow":
      return true;
    case "deny":
      return false;
    case "identified":
      return identity.authenticated === true;
    case "guest":
      return identity.authenticated !== true;
    case "inGrant":
      return node.args.some(role => holdsGrant(identity, grantForRole(role, rolePrefix)));
    case "inAnyGrant":
      return node.args.some(role => holdsGrant(identity, grantForRole(role, rolePrefix)));
    case "may":
      return node.args.some(permission => holdsGrant(identity, permission));
    case "mayAny":
      return node.args.some(permission => holdsGrant(identity, permission));
    /* istanbul ignore next: the parser rejects any function it does not list */
    default:
      return false;
  }
}
