import {
  DocumentNode,
  FragmentDefinitionNode,
  Kind,
  OperationDefinitionNode,
  SelectionSetNode
} from "graphql";
import {isNumber} from "@typeix/utils";

/**
 * @since 9.0.0
 * @interface
 * @name QueryLimits
 *
 * @description
 * Simple structural guards, not cost analysis.
 *
 * Both limits are cheap to compute on the AST and catch the common abuse patterns
 * (deeply nested selection sets, alias amplified field bombs). They are deliberately
 * simple: a real cost model needs per field weights, which belongs in the application.
 */
export interface QueryLimits {
  /** maximum selection set nesting depth, undefined disables the check */
  maxDepth?: number;
  /** maximum number of field selections in one operation, undefined disables the check */
  maxFieldCount?: number;
}

/**
 * @since 9.0.0
 * @interface
 * @name QueryShape
 *
 * @description
 * Measured shape of the most expensive operation in a document
 */
export interface QueryShape {
  depth: number;
  fieldCount: number;
}

/**
 * @since 9.0.0
 * @interface
 * @name LimitResult
 *
 * @description
 * Limit check outcome
 */
export interface LimitResult extends QueryShape {
  ok: boolean;
  message?: string;
}

function fragmentsOf(document: DocumentNode): Map<string, FragmentDefinitionNode> {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  return fragments;
}

/**
 * Depth of a selection set, 1 for a flat field.
 *
 * Fragment spreads are transparent, inline fragments do not add depth, and a cyclic
 * fragment is skipped instead of recursing forever.
 *
 * @param selectionSet
 * @param fragments
 * @param visiting fragment names on the current path
 */
export function selectionSetDepth(
  selectionSet: SelectionSetNode,
  fragments: Map<string, FragmentDefinitionNode>,
  visiting: Set<string> = new Set()
): number {
  let max = 0;
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const child = selection.selectionSet ?
        selectionSetDepth(selection.selectionSet, fragments, visiting) :
        0;
      max = Math.max(max, 1 + child);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      max = Math.max(max, selectionSetDepth(selection.selectionSet, fragments, visiting));
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const name = selection.name.value;
      const fragment = fragments.get(name);
      if (!fragment || visiting.has(name)) {
        continue;
      }
      visiting.add(name);
      max = Math.max(max, selectionSetDepth(fragment.selectionSet, fragments, visiting));
      visiting.delete(name);
    }
  }
  return max;
}

/**
 * Count field selections of a selection set, expanding fragments
 * @param selectionSet
 * @param fragments
 * @param visiting
 */
export function selectionSetFieldCount(
  selectionSet: SelectionSetNode,
  fragments: Map<string, FragmentDefinitionNode>,
  visiting: Set<string> = new Set()
): number {
  let count = 0;
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      count += 1;
      if (selection.selectionSet) {
        count += selectionSetFieldCount(selection.selectionSet, fragments, visiting);
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      count += selectionSetFieldCount(selection.selectionSet, fragments, visiting);
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const name = selection.name.value;
      const fragment = fragments.get(name);
      if (!fragment || visiting.has(name)) {
        continue;
      }
      visiting.add(name);
      count += selectionSetFieldCount(fragment.selectionSet, fragments, visiting);
      visiting.delete(name);
    }
  }
  return count;
}

/**
 * Shape of a document, measured per operation.
 *
 * Only one operation executes per request, so the most expensive one is the honest
 * measure rather than a sum over unused operations.
 *
 * @param document
 */
export function measureQueryShape(document: DocumentNode): QueryShape {
  const fragments = fragmentsOf(document);
  let depth = 0;
  let fieldCount = 0;
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) {
      continue;
    }
    const operation = definition as OperationDefinitionNode;
    depth = Math.max(depth, selectionSetDepth(operation.selectionSet, fragments));
    fieldCount = Math.max(fieldCount, selectionSetFieldCount(operation.selectionSet, fragments));
  }
  return {depth, fieldCount};
}

/**
 * Check a document against the configured limits
 * @param document
 * @param limits
 */
export function checkQueryLimits(document: DocumentNode, limits: QueryLimits = {}): LimitResult {
  const shape = measureQueryShape(document);
  if (isNumber(limits.maxDepth) && shape.depth > limits.maxDepth) {
    return {
      ...shape,
      ok: false,
      message: `Query depth ${shape.depth} exceeds the maximum of ${limits.maxDepth}`
    };
  }
  if (isNumber(limits.maxFieldCount) && shape.fieldCount > limits.maxFieldCount) {
    return {
      ...shape,
      ok: false,
      message: `Query selects ${shape.fieldCount} fields, the maximum is ${limits.maxFieldCount}`
    };
  }
  return {...shape, ok: true};
}
