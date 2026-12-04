import {
  GraphQLEnumType,
  GraphQLFieldConfigArgumentMap,
  GraphQLFieldResolver,
  GraphQLInputFieldConfigMap,
  GraphQLInputObjectType,
  GraphQLInputType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLOutputType
} from "graphql";
import {IMetadata} from "@typeix/metadata";
import {isArray, isFunction, isNumber, isObject, isString} from "@typeix/utils";
import {enumMemberNames, isEnumType} from "./enum-values";
import {getEnumOptions, isRegisteredEnum} from "../decorators/enum-type";
import {Field, HideField, InputType, ObjectType, TypeOptions} from "../decorators/types";
import {getClassMetadataSafe} from "../helpers/decorator-safe";
import {getTargetMetadata} from "../helpers/metadata";
import {Base64, DateTime, GraphQLBoolean, GraphQLFloat, GraphQLString} from "./scalars";

/**
 * @since 9.0.0
 * @interface
 * @name FieldResolverConfig
 *
 * @description
 * A field contributed by @ResolveField, it may have no decorated property behind it
 */
export interface FieldResolverConfig {
  type: GraphQLOutputType;
  args?: GraphQLFieldConfigArgumentMap;
  description?: string;
  deprecationReason?: string;
  resolve: GraphQLFieldResolver<any, any>;
}

interface FieldDefinition {
  name: string;
  type: GraphQLOutputType | GraphQLInputType;
  description?: string;
  deprecationReason?: string;
  defaultValue?: any;
  resolve?: GraphQLFieldResolver<any, any>;
}

/**
 * Resolve a type thunk, classes and enums are returned untouched
 * @param type
 */
export function resolveThunk(type: any): any {
  if (isFunction(type) && type.prototype === undefined) {
    return type();
  }
  return type;
}

/**
 * @since 9.0.0
 * @class
 * @name TypeRegistry
 * @constructor
 *
 * @description
 * Maps decorated classes to graphql types.
 *
 * A type object is stored before its fields are resolved and fields are declared
 * as a thunk, so circular models (`User -> Post -> User`) terminate without a
 * visited set.
 */
export class TypeRegistry {
  private readonly outputs = new Map<Function, GraphQLObjectType<any, any>>();
  private readonly inputs = new Map<Function, GraphQLInputObjectType>();
  private readonly enumTypes = new Map<object, GraphQLEnumType>();
  private readonly names = new Map<Function, string>();
  private readonly usedNames = new Set<string>([
    "Query", "Mutation", "Subscription", "String", "Int", "Float", "Boolean", "ID", "DateTime", "Base64", "JSON"
  ]);
  private readonly resolvers = new Map<Function, Map<string, FieldResolverConfig>>();

  constructor(private readonly warnFn: (message: string) => void = () => undefined) {
  }

  /**
   * Report a problem
   * @param message
   */
  warn(message: string): void {
    this.warnFn(message);
  }

  /**
   * Register an object type
   * @param Class
   */
  registerOutput(Class: Function): GraphQLObjectType<any, any> {
    const existing = this.outputs.get(Class);
    if (existing) {
      return existing;
    }
    const options = getClassMetadataSafe(ObjectType, Class) as TypeOptions | undefined;
    const type = new GraphQLObjectType<any, any>({
      name: this.allocateName(Class, options?.name),
      description: options?.description,
      fields: () => this.outputFields(Class)
    });
    this.outputs.set(Class, type);
    return type;
  }

  /**
   * Register an input type
   * @param Class
   */
  registerInput(Class: Function): GraphQLInputObjectType {
    const existing = this.inputs.get(Class);
    if (existing) {
      return existing;
    }
    const options = getClassMetadataSafe(InputType, Class) as TypeOptions | undefined;
    const type = new GraphQLInputObjectType({
      name: this.allocateName(Class, options?.name),
      description: options?.description,
      fields: () => this.inputFields(Class)
    });
    this.inputs.set(Class, type);
    return type;
  }

  /**
   * Register a named enum type
   * @param value enum object
   */
  registerEnum(value: object): GraphQLEnumType {
    const existing = this.enumTypes.get(value);
    if (existing) {
      return existing;
    }
    const options = getEnumOptions(value);
    if (!options) {
      throw new Error(
        "enum used as a graphql type without a name, wrap the declaration with EnumType(MyEnum, {name: \"MyEnum\"})"
      );
    }
    const values: Record<string, {value: any}> = {};
    for (const name of enumMemberNames(value)) {
      values[name] = {value: (value as any)[name]};
    }
    const type = new GraphQLEnumType({
      name: options.name,
      description: options.description,
      values
    });
    this.enumTypes.set(value, type);
    return type;
  }

  /**
   * Attach a resolver contributed by @ResolveField
   * @param Class object type class
   * @param fieldName
   * @param config
   */
  registerFieldResolver(Class: Function, fieldName: string, config: FieldResolverConfig): void {
    const existing = this.resolvers.get(Class) ?? new Map<string, FieldResolverConfig>();
    existing.set(fieldName, config);
    this.resolvers.set(Class, existing);
  }

  /**
   * Field names of an input type, used to flatten `@Args()` parameters
   * @param Class
   */
  getInputFieldNames(Class: Function): Array<string> {
    return Object.keys(this.registerInput(Class).getFields());
  }

  /**
   * Read cached field names of a decorated class, without touching graphql types
   * @param Class
   */
  hasObjectType(Class: Function): boolean {
    return this.outputs.has(Class);
  }

  /**
   * Map a reflected or declared type to a graphql type
   * @param type class, enum, list or lazy thunk
   * @param nullable result is nullable, defaults to false
   */
  mapType(type: any, nullable = false): GraphQLOutputType | GraphQLInputType {
    return this.mapTypeInternal(type, nullable) as GraphQLOutputType | GraphQLInputType;
  }

  /**
   * Registered name of a class
   * @param Class
   */
  getName(Class: Function): string | undefined {
    return this.names.get(Class);
  }

  /**
   * Untyped mapper, graphql input and output types cannot be unified in one
   * generic signature without lying to the compiler at every call site
   * @param type
   * @param nullable
   * @private
   */
  private mapTypeInternal(type: any, nullable: boolean): any {
    const resolved = resolveThunk(type);
    if (resolved === undefined || resolved === null) {
      throw new Error("field type is not resolvable, pass a type thunk like () => User");
    }
    if (isArray(resolved)) {
      const [item] = resolved;
      const list = new GraphQLList(this.mapTypeInternal(item, false));
      return nullable ? list : new GraphQLNonNull(list);
    }
    const named = this.mapNamedType(resolved);
    return nullable ? named : new GraphQLNonNull(named);
  }

  /**
   * Map a named type, list handling lives in mapType
   * @param resolved
   * @private
   */
  private mapNamedType(resolved: any): any {
    if (isRegisteredEnum(resolved) || (isObject(resolved) && isEnumType(resolved))) {
      return this.registerEnum(resolved as object);
    }
    /**
     * graphql scalar instances are objects with a `serialize` method, not constructors, so a
     * custom GraphQLScalarType has to be rejected explicitly before the generic error
     */
    if (isObject(resolved) && isFunction((resolved as any).serialize)) {
      throw new Error(
        `custom scalar "${(resolved as any).name}" is not supported as a field type yet, use a built in scalar`
      );
    }
    if (!isFunction(resolved)) {
      throw new Error(
        `unsupported field type "${String(resolved)}", use a class, an enum or a built in scalar ` +
        "(String, Number, Boolean, Date, Buffer, BigInt)"
      );
    }
    switch (resolved) {
      case String:
        return GraphQLString;
      case Number:
        return GraphQLFloat;
      case Boolean:
        return GraphQLBoolean;
      case Date:
        return DateTime;
      case Buffer:
        return Base64;
      case BigInt:
        return GraphQLString;
      case Array:
        throw new Error("reflected type is Array, declare the item type with () => [Item]");
      case Object:
      case Function:
        throw new Error("reflected type is erased (interface, union or import type), pass an explicit thunk");
    }
    if (resolved.name === "Promise") {
      throw new Error("reflected return type is Promise, declare it with () => ResultType");
    }
    if (getClassMetadataSafe(ObjectType, resolved)) {
      return this.registerOutput(resolved);
    }
    if (getClassMetadataSafe(InputType, resolved)) {
      return this.registerInput(resolved);
    }
    throw new Error(
      `class ${resolved.name} is used as a graphql type but it is not decorated with @ObjectType or @InputType`
    );
  }

  /**
   * Build output fields of an object type
   * @param Class
   * @private
   */
  private outputFields(Class: Function): Record<string, any> {
    const fields: Record<string, any> = {};
    for (const definition of this.fieldDefinitions(Class)) {
      fields[definition.name] = {
        type: definition.type,
        description: definition.description,
        deprecationReason: definition.deprecationReason,
        resolve: definition.resolve
      };
    }
    /**
     * @ResolveField may contribute a field that has no decorated property, and may
     * override the resolve function of a decorated one
     */
    for (const [name, config] of this.resolvers.get(Class) ?? []) {
      fields[name] = {
        type: config.type,
        description: config.description ?? fields[name]?.description,
        deprecationReason: config.deprecationReason,
        args: config.args ?? {},
        resolve: config.resolve
      };
    }
    if (Object.keys(fields).length === 0) {
      this.warn(`object type ${this.names.get(Class) ?? Class.name} has no @Field decorated property`);
    }
    return fields;
  }

  /**
   * Build input fields of an input type
   * @param Class
   * @private
   */
  private inputFields(Class: Function): GraphQLInputFieldConfigMap {
    const fields: GraphQLInputFieldConfigMap = {};
    for (const definition of this.fieldDefinitions(Class)) {
      fields[definition.name] = {
        type: definition.type as GraphQLInputType,
        description: definition.description,
        defaultValue: definition.defaultValue
      };
    }
    if (Object.keys(fields).length === 0) {
      this.warn(`input type ${this.names.get(Class) ?? Class.name} has no @Field decorated property`);
    }
    return fields;
  }

  /**
   * Read @Field property metadata, a redefined derived property wins
   * @param Class
   * @private
   */
  private fieldDefinitions(Class: Function): Array<FieldDefinition> {
    const byName = new Map<string, IMetadata>();
    for (const record of getTargetMetadata(Class)) {
      if (record.type !== "property" || !isFunction(record.decorator)) {
        continue;
      }
      if (record.decorator !== Field && record.decorator !== HideField) {
        continue;
      }
      const key = String(record.propertyKey);
      if (!byName.has(key)) {
        byName.set(key, record);
      }
    }
    const definitions: Array<FieldDefinition> = [];
    for (const [key, record] of byName) {
      if (record.decorator === HideField) {
        continue;
      }
      const options = isObject(record.args) ? record.args : {};
      const name = isString(options.name) && options.name.length > 0 ? options.name : key;
      const declared = options.type;
      const resolved = resolveThunk(declared === undefined ? record.designType : declared);
      const nullable = options.nullable === true || options.defaultValue !== undefined;
      let type: GraphQLOutputType | GraphQLInputType;
      try {
        type = isNumber(options.isArray) || options.isArray === true ?
          this.mapType([resolved], nullable) :
          this.mapType(resolved, nullable);
      } catch (e) {
        this.warn(`${Class.name}.${key}: ${(e as Error).message}`);
        type = nullable ? GraphQLString : new GraphQLNonNull(GraphQLString);
      }
      definitions.push({
        name,
        type,
        description: options.description,
        deprecationReason: options.deprecationReason,
        defaultValue: options.defaultValue,
        resolve: options.resolve
      });
    }
    return definitions;
  }

  /**
   * Allocate a unique type name
   * @param Class
   * @param override
   * @private
   */
  private allocateName(Class: Function, override?: string): string {
    const existing = this.names.get(Class);
    if (existing) {
      return existing;
    }
    const base = isString(override) && override.length > 0 ?
      override :
      (isString(Class.name) && Class.name.length > 0 ? Class.name : "AnonymousType");
    let name = base;
    let index = 1;
    while (this.usedNames.has(name)) {
      name = `${base}${index++}`;
      if (index === 2) {
        this.warn(`type name "${base}" is already used, renamed to "${name}"`);
      }
    }
    this.usedNames.add(name);
    this.names.set(Class, name);
    return name;
  }
}
