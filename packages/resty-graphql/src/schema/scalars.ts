import {
  Kind,
  GraphQLScalarType,
  GraphQLBoolean,
  GraphQLFloat,
  GraphQLID,
  GraphQLInt,
  GraphQLString,
  ValueNode
} from "graphql";

function astToValue(node: ValueNode): any {
  switch (node.kind) {
    case Kind.NULL:
      return null;
    case Kind.INT:
    case Kind.FLOAT:
      return Number(node.value);
    case Kind.BOOLEAN:
      return node.value;
    case Kind.STRING:
      return node.value;
    case Kind.LIST:
      return node.values.map(item => astToValue(item));
    case Kind.OBJECT: {
      const result: Record<string, any> = {};
      node.fields.forEach(field => {
        result[field.name.value] = astToValue(field.value);
      });
      return result;
    }
    default:
      return null;
  }
}

/**
 * ISO-8601 date time scalar
 * @since 9.0.0
 */
export const DateTime = new GraphQLScalarType({
  name: "DateTime",
  description: "ISO-8601 date time string",
  serialize(value: any): any {
    return value instanceof Date ? value.toISOString() : value;
  },
  parseValue(value: any): any {
    return value instanceof Date ? value : new Date(value);
  },
  parseLiteral(node: ValueNode): any {
    return node.kind === Kind.STRING ? new Date(node.value) : null;
  }
});

/**
 * Base64 encoded binary scalar, maps to Buffer on the server
 * @since 9.0.0
 */
export const Base64 = new GraphQLScalarType({
  name: "Base64",
  description: "Base64 encoded binary data",
  serialize(value: any): any {
    return Buffer.isBuffer(value) ? value.toString("base64") : value;
  },
  parseValue(value: any): any {
    return Buffer.isBuffer(value) ? value : Buffer.from(String(value), "base64");
  },
  parseLiteral(node: ValueNode): any {
    return node.kind === Kind.STRING ? Buffer.from(node.value, "base64") : null;
  }
});

/**
 * Arbitrary JSON scalar, used for dynamically shaped payloads
 * @since 9.0.0
 */
export const JSONScalar = new GraphQLScalarType({
  name: "JSON",
  description: "Arbitrary JSON value",
  serialize(value: any): any {
    return value;
  },
  parseValue(value: any): any {
    return value;
  },
  parseLiteral: astToValue
});

export {GraphQLBoolean, GraphQLFloat, GraphQLID, GraphQLInt, GraphQLString};
