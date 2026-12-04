import {isArray, isObject, isString} from "@typeix/utils";

/**
 * JSON to YAML emitter.
 *
 * JSON is a subset of YAML 1.2, so every string is emitted as a double quoted
 * scalar, which keeps the output valid without a YAML dependency. Comments and
 * anchors are not produced or supported on purpose.
 */

const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_.\-/]*$/;

function scalarOf(value: any): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (isString(value)) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  return JSON.stringify(String(value));
}

function isScalar(value: any): boolean {
  return value === null || value === undefined ||
    typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function keyOf(key: string): string {
  return SAFE_KEY.test(key) ? key : JSON.stringify(key);
}

function emit(value: any, indent: number): string {
  const pad = " ".repeat(indent);
  if (isScalar(value)) {
    return pad + scalarOf(value);
  }
  if (isArray(value)) {
    if (value.length === 0) {
      return pad + "[]";
    }
    return value.map(item => {
      if (isScalar(item)) {
        return `${pad}- ${scalarOf(item)}`;
      }
      if (isArray(item) && item.length === 0) {
        return `${pad}- []`;
      }
      if (isObject(item) && Object.keys(item).length === 0) {
        return `${pad}- {}`;
      }
      const block = emit(item, indent + 2);
      return `${pad}- ${block.slice(indent + 2)}`;
    }).join("\n");
  }
  const keys = Object.keys(value).filter(key => value[key] !== undefined);
  if (keys.length === 0) {
    return pad + "{}";
  }
  return keys.map(key => {
    const item = value[key];
    const name = keyOf(key);
    if (isScalar(item)) {
      return `${pad}${name}: ${scalarOf(item)}`;
    }
    if (isArray(item) && item.length === 0) {
      return `${pad}${name}: []`;
    }
    if (!isArray(item) && isObject(item) && Object.keys(item).length === 0) {
      return `${pad}${name}: {}`;
    }
    return `${pad}${name}:\n${emit(item, indent + 2)}`;
  }).join("\n");
}

/**
 * Serialize a value to YAML
 * @param value
 */
export function toYaml(value: any): string {
  return `${emit(value, 0)}\n`;
}
