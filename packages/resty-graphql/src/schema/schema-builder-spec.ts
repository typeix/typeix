import {printSchema} from "graphql";
import {Module, RootModule} from "@typeix/resty";
import {
  Args,
  Field,
  InputType,
  Mutation,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver
} from "../decorators";
import {scanResolvers} from "../resolvers/resolver-scanner";
import {buildSchema, getSchemaDiagnostics} from "./schema-builder";

@ObjectType()
class Author {
  @Field()
  id: string;

  @Field({nullable: true})
  name: string;
}

@ObjectType()
class Book {
  @Field()
  title: string;

  @Field(() => Author)
  author: Author;
}

@InputType()
class CreateBookInput {
  @Field()
  title: string;
}

@Resolver(() => Author)
class AuthorResolver {

  @ResolveField(() => [Book])
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  books(@Parent() author: Author): Book[] {
    return [];
  }
}

@Resolver()
class LibraryResolver {

  @Query(() => Author, {nullable: true, description: "One author"})
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  author(@Args("id") id: string): Author {
    return null as any;
  }

  @Query(() => [Author])
  authors(): Author[] {
    return [];
  }

  @Mutation(() => Book)
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  createBook(@Args() input: CreateBookInput): Book {
    return null as any;
  }
}

@Resolver()
class BrokenResolver {

  @Query(() => Author)
  working(): Author {
    return null as any;
  }

  @Query()
  notWorking(): Promise<Author> {
    return null as any;
  }
}

@Resolver()
class OrphanFieldResolver {

  @ResolveField(() => [Book])
  books(): Book[] {
    return [];
  }
}

@Resolver()
class DuplicateResolver {

  @Query(() => Author)
  authors(): Author[] {
    return [];
  }
}

@Module({providers: [LibraryResolver, AuthorResolver], controllers: []})
class LibraryModule {
}

@Module({providers: [BrokenResolver], controllers: []})
class BrokenModule {
}

@Module({providers: [OrphanFieldResolver], controllers: []})
class OrphanModule {
}

@Module({providers: [DuplicateResolver], controllers: []})
class DuplicateModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [LibraryModule]})
class LibraryApp {
}

@RootModule({shared_providers: [], controllers: [], imports: [LibraryModule, BrokenModule]})
class BrokenApp {
}

@RootModule({shared_providers: [], controllers: [], imports: [LibraryModule, OrphanModule]})
class OrphanApp {
}

@RootModule({shared_providers: [], controllers: [], imports: [LibraryModule, DuplicateModule]})
class DuplicateApp {
}

describe("schema-builder", () => {

  let sdl: string;

  beforeAll(() => {
    sdl = printSchema(buildSchema(scanResolvers(LibraryApp)).schema);
  });

  it("should build the query and mutation roots", () => {
    expect(sdl).toContain("type Query {");
    expect(sdl).toContain("type Mutation {");
    expect(sdl).toContain("author(id: String!): Author");
    expect(sdl).toContain("authors: [Author!]!");
    expect(sdl).toContain("createBook(title: String!): Book!");
  });

  it("should flatten an input type into mutation arguments", () => {
    expect(sdl).toContain("createBook(title: String!): Book!");
  });

  it("should attach field resolvers to the parent type", () => {
    expect(sdl).toMatch(/type Author \{\n(\s+)id: String!\n\s+name: String\n\s+books: \[Book!\]!\n\}/);
  });

  it("should describe operations", () => {
    expect(sdl).toContain("\"\"\"One author\"\"\"");
  });

  it("should count what it produced", () => {
    const result = buildSchema(scanResolvers(LibraryApp));
    expect(result.queries).toBe(2);
    expect(result.mutations).toBe(1);
    expect(result.fields).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it("should throw when there is no query root", () => {
    @Resolver()
    class MutationOnly {
      @Mutation(() => Author)
      create(): Author {
        return null as any;
      }
    }
    @Module({providers: [MutationOnly], controllers: []})
    class MutationOnlyModule {
    }
    @RootModule({shared_providers: [], controllers: [], imports: [MutationOnlyModule]})
    class MutationOnlyApp {
    }
    expect(() => buildSchema(scanResolvers(MutationOnlyApp)))
      .toThrow(/schema has no @Query field/);
  });

  it("should throw by default when a field cannot be typed", () => {
    expect(() => buildSchema(scanResolvers(BrokenApp)))
      .toThrow(/reflected return type is Promise/);
  });

  it("should report diagnostics instead of throwing in lenient mode", () => {
    const result = buildSchema(scanResolvers(BrokenApp), {strict: false});
    /** BrokenApp imports LibraryModule too: author, authors and working survive */
    expect(result.queries).toBe(3);
    expect(result.diagnostics.map(item => item.message).join("\n"))
      .toContain("notWorking: reflected return type is Promise");
    expect(printSchema(result.schema)).not.toContain("notWorking");
  });

  it("should reject a field resolver without a parent type", () => {
    expect(() => buildSchema(scanResolvers(OrphanApp)))
      .toThrow(/needs a @Resolver\(\(\) => ObjectType\) parent type/);
  });

  it("should warn about a duplicate field name", () => {
    const result = buildSchema(scanResolvers(DuplicateApp), {strict: false});
    expect(result.diagnostics.map(item => item.message).join("\n"))
      .toContain("duplicate field \"authors\"");
  });

  it("should attach diagnostics to the schema", () => {
    const result = buildSchema(scanResolvers(BrokenApp), {strict: false});
    expect(getSchemaDiagnostics(result.schema).length).toBeGreaterThan(0);
    expect(printSchema(result.schema)).not.toContain("resty-graphql");
  });
});
