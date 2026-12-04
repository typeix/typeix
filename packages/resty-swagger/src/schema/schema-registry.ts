import {getAllMetadataForTarget, getClassMetadata, isDecorator, IMetadata} from "@typeix/metadata";
import {isArray, isDefined, isFunction, isObject, isString} from "@typeix/utils";
import {ApiHideProperty, ApiProperty, ApiSchema} from "../decorators";
import {SchemaObject} from "./openapi-types";
import {enumSchema, resolveSchema, resolveTypeArg, TypeResolveContext} from "./type-resolver";

/**
 * Keys consumed by the resolver, every other option is copied into the schema
 */
const RESERVED_OPTIONS = ["name", "required", "type", "isArray", "enum", "enumName", "schema"];

function extraOptions(options: any): SchemaObject {
  const result: SchemaObject = {};
  for (const key of Object.keys(options ?? {})) {
    if (RESERVED_OPTIONS.indexOf(key) === -1) {
      result[key] = options[key];
    }
  }
  return result;
}

/**
 * @since 9.0.0
 * @class
 * @name SchemaRegistry
 * @constructor
 *
 * @description
 * Maps model classes to `components.schemas` entries.
 *
 * Registration happens before property resolution so circular model graphs
 * terminate on the already allocated `$ref`.
 */
export class SchemaRegistry implements TypeResolveContext {
  private readonly schemas = new Map<string, SchemaObject>();
  private readonly enums = new Map<string, SchemaObject>();
  private readonly names = new Map<Function, string>();

  constructor(private readonly warnFn: (message: string) => void = () => undefined) {
  }

  /**
   * Register a model class and return its component name
   * @param Class
   */
  register(Class: Function): string {
    const existing = this.names.get(Class);
    if (isDefined(existing)) {
      return existing;
    }
    const name = this.allocateName(Class);
    this.names.set(Class, name);
    this.schemas.set(name, {});
    try {
      this.schemas.set(name, this.describe(Class, name));
    } catch (e) {
      this.warn(`model ${name} could not be resolved: ${(e as Error).message}`);
    }
    return name;
  }

  /**
   * Register a named enum component
   * @param name
   * @param value enum object
   */
  registerEnum(name: string, value: any): string {
    if (!this.enums.has(name) && !this.schemas.has(name)) {
      this.enums.set(name, enumSchema(value));
    }
    return name;
  }

  /**
   * Register a component without a class, used for shared error responses
   * @param name
   * @param schema
   */
  addComponent(name: string, schema: SchemaObject): void {
    if (!this.schemas.has(name)) {
      this.schemas.set(name, schema);
    }
  }

  /**
   * Is component already registered
   * @param name
   */
  has(name: string): boolean {
    return this.schemas.has(name) || this.enums.has(name);
  }

  /**
   * All registered components
   */
  getSchemas(): Record<string, SchemaObject> {
    const result: Record<string, SchemaObject> = {};
    for (const [name, schema] of this.enums) {
      result[name] = schema;
    }
    for (const [name, schema] of this.schemas) {
      result[name] = schema;
    }
    return result;
  }

  /**
   * Report a resolution problem
   * @param message
   */
  warn(message: string): void {
    this.warnFn(message);
  }

  /**
   * Build object schema from @ApiProperty metadata
   * @param Class
   * @param name component name
   * @private
   */
  private describe(Class: Function, name: string): SchemaObject {
    const records = getAllMetadataForTarget(Class).filter(item =>
      item.type === "property" && isFunction(item.decorator) &&
      (item.decorator === ApiProperty || item.decorator === ApiHideProperty)
    );
    /**
     * getAllMetadataForTarget appends base class metadata after the derived one,
     * keeping the first record per property key makes a redefined property win
     */
    const byKey = new Map<string, IMetadata>();
    for (const record of records) {
      const key = String(record.propertyKey);
      if (!byKey.has(key)) {
        byKey.set(key, record);
      }
    }
    const properties: Record<string, SchemaObject> = {};
    const required: Array<string> = [];
    for (const [key, record] of byKey) {
      if (record.decorator === ApiHideProperty) {
        continue;
      }
      const options = isObject(record.args) ? record.args : {};
      const propertyName = isString(options.name) && options.name.length > 0 ? options.name : key;
      let propertySchema = this.propertySchema(Class, record, options);
      if (options.isArray && propertySchema.type !== "array") {
        propertySchema = {type: "array", items: propertySchema};
      }
      properties[propertyName] = {...propertySchema, ...extraOptions(options)};
      if (options.required !== false) {
        required.push(propertyName);
      }
    }
    const schema: SchemaObject = {type: "object", properties};
    if (required.length > 0) {
      schema.required = required;
    }
    const description = this.schemaOptions(Class)?.description;
    if (isString(description)) {
      schema.description = description;
    }
    if (Object.keys(properties).length === 0) {
      this.warn(`model ${name} has no @ApiProperty decorated properties, a permissive object schema was generated`);
    }
    return schema;
  }

  /**
   * Resolve a single property
   * @param Class
   * @param record
   * @param options
   * @private
   */
  private propertySchema(Class: Function, record: IMetadata, options: any): SchemaObject {
    if (isObject(options.schema) && !isArray(options.schema)) {
      return options.schema;
    }
    if (isDefined(options.enum)) {
      if (isString(options.enumName)) {
        const ref = this.registerEnum(options.enumName, options.enum);
        return {$ref: `#/components/schemas/${ref}`};
      }
      return enumSchema(options.enum);
    }
    if (isDefined(options.type)) {
      return resolveSchema(resolveTypeArg(options.type), this);
    }
    const schema = resolveSchema(record.designType, this);
    if (Object.keys(schema).length === 0) {
      this.warn(
        `${Class.name}.${String(record.propertyKey)}: reflected type is not resolvable, annotate it with @ApiProperty({type})`
      );
    }
    return schema;
  }

  /**
   * Read @ApiSchema options.
   *
   * getClassMetadata validates that the decorator was initialized, which only
   * happens after its first use, so it is guarded with isDecorator.
   * @param Class
   * @private
   */
  private schemaOptions(Class: Function): any {
    if (!isDecorator(ApiSchema)) {
      return undefined;
    }
    return getClassMetadata(ApiSchema, Class)?.args;
  }

  /**
   * Allocate a unique component name
   * @param Class
   * @private
   */
  private allocateName(Class: Function): string {
    const override = this.schemaOptions(Class)?.name;
    const base = isString(override) && override.length > 0 ?
      override :
      (isString(Class.name) && Class.name.length > 0 ? Class.name : "Model");
    let name = base;
    let index = 1;
    while (this.has(name)) {
      name = `${base}${index++}`;
    }
    return name;
  }
}
