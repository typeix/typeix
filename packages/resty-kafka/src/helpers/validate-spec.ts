import {Module, RootModule} from "@typeix/resty";
import {createModuleInjector} from "@typeix/resty";
import {KafkaController} from "../decorators/controller";
import {Topic} from "../decorators/handlers";
import {KafkaBatch, KafkaBody} from "../decorators/params";
import {KafkaDefinition, getKafkaDefinitions} from "./discovery";
import {expandTopics, validateDefinitions, validateHandlerShape} from "./validate";

const TOPICS = ["orders.created", "orders.archived", "invoices.paid"];

@KafkaController({groupId: "workers"})
class ExactController {
  @Topic("orders.created")
  async created(@KafkaBody() body: unknown): Promise<void> {
    void body;
  }
}

@KafkaController({groupId: "workers"})
class PatternController {
  @Topic("orders.*")
  async any(@KafkaBody() body: unknown): Promise<void> {
    void body;
  }
}

@KafkaController({groupId: "workers", providers: [], interceptors: []})
class BatchController {
  @Topic("invoices.paid", {batch: true})
  async batch(@KafkaBatch() batch: unknown): Promise<void> {
    void batch;
  }
}

@KafkaController({groupId: "empty"})
class NoTopicsController {
  async nothing(): Promise<void> {
    return undefined;
  }
}

/** a controller that never declares a batch topic but takes a batch */
@KafkaController({groupId: "mismatch"})
class BadBatchController {
  @Topic("orders.created")
  async wrong(@KafkaBatch() batch: unknown): Promise<void> {
    void batch;
  }
}

/** the reverse */
@KafkaController({groupId: "mismatch"})
class BadBodyController {
  @Topic("invoices.paid", {batch: true})
  async wrong(@KafkaBody() body: unknown): Promise<void> {
    void body;
  }
}

async function definitionsOf(controllers: Array<Function>): Promise<Array<KafkaDefinition>> {
  @RootModule({shared_providers: [], controllers})
  class Application {
  }
  const {moduleInjector} = await createModuleInjector(Application);
  return getKafkaDefinitions(moduleInjector);
}

describe("getKafkaDefinitions", () => {

  it("should collect a controller with its handlers", async () => {
    const [definition] = await definitionsOf([ExactController]);
    expect(definition.groupId).toBe("workers");
    expect(definition.handlers.map(item => item.topic)).toEqual(["orders.created"]);
    expect(definition.scope).toBe("partition");
    expect(definition.fromBeginning).toBe(false);
  });

  it("should collect a batch handler", async () => {
    const [definition] = await definitionsOf([BatchController]);
    expect(definition.handlers[0].batch).toBe(true);
  });

  it("should find controllers from an imported module", async () => {
    @Module({providers: [], controllers: [BatchController]})
    class FeatureModule {
    }
    @RootModule({shared_providers: [], controllers: [ExactController], imports: [FeatureModule]})
    class Application {
    }
    const {moduleInjector} = await createModuleInjector(Application);
    const definitions = getKafkaDefinitions(moduleInjector);
    expect(definitions.map(item => item.handlers[0].topic).sort()).toEqual(["invoices.paid", "orders.created"]);
  });

  it("should find nothing when no controller is declared", async () => {
    expect(await definitionsOf([])).toEqual([]);
  });
});

describe("expandTopics", () => {

  it("should keep exact topics and expand a pattern", () => {
    const definitions = [
      {handlers: [{topic: "orders.created"}, {topic: "orders.*"}]}
    ] as any;
    expect(expandTopics(definitions, TOPICS)).toEqual(["orders.archived", "orders.created"]);
  });

  it("should deduplicate an exact topic and the same topic from a pattern", () => {
    const definitions = [{handlers: [{topic: "orders.created"}, {topic: "orders.*"}]}] as any;
    const topics = expandTopics(definitions, TOPICS);
    expect(topics.filter(item => item === "orders.created")).toHaveLength(1);
  });

  it("should drop a pattern that matches nothing", () => {
    const definitions = [{handlers: [{topic: "missing.*"}]}] as any;
    expect(expandTopics(definitions, TOPICS)).toEqual([]);
  });
});

describe("validateDefinitions", () => {

  it("should accept an exact topic", async () => {
    const definitions = await definitionsOf([ExactController]);
    expect(() => validateDefinitions(definitions, TOPICS)).not.toThrow();
  });

  it("should accept a pattern that matches", async () => {
    const definitions = await definitionsOf([PatternController]);
    expect(() => validateDefinitions(definitions, TOPICS)).not.toThrow();
  });

  it("should refuse a pattern that matches nothing", async () => {
    @KafkaController({groupId: "typo"})
    class TypoController {
      @Topic("order.*")
      async any(@KafkaBody() body: unknown): Promise<void> {
        void body;
      }
    }
    const definitions = await definitionsOf([TypoController]);
    expect(() => validateDefinitions(definitions, TOPICS))
      .toThrow(/@Topic\("order\.\*"\) any on TypoController: no topic starts with "order"; available: orders\.created, orders\.archived, invoices\.paid/);
  });

  it("should refuse a controller with no topic handler", async () => {
    const definitions = await definitionsOf([NoTopicsController]);
    expect(() => validateDefinitions(definitions, TOPICS))
      .toThrow(/@KafkaController NoTopicsController in group "empty" declares no @Topic handler/);
  });

  it("should refuse two controllers claiming one topic in the same group", async () => {
    /** two members of one group would each get a copy: the records are consumed twice */
    @KafkaController({groupId: "clash"})
    class FirstClash {
      @Topic("orders.created")
      async handle(): Promise<void> {
        return undefined;
      }
    }
    @KafkaController({groupId: "clash"})
    class SecondClash {
      @Topic("orders.created")
      async handle(): Promise<void> {
        return undefined;
      }
    }
    const definitions = await definitionsOf([FirstClash, SecondClash]);
    expect(() => validateDefinitions(definitions, TOPICS))
      .toThrow(/topic "orders.created" is claimed by FirstClash and SecondClash in group "clash"/);
  });

  it("should allow the same topic in two different groups", async () => {
    /** two groups are two independent consumers, which is legitimate */
    @KafkaController({groupId: "group-a"})
    class GroupA {
      @Topic("orders.created")
      async handle(): Promise<void> {
        return undefined;
      }
    }
    @KafkaController({groupId: "group-b"})
    class GroupB {
      @Topic("orders.created")
      async handle(): Promise<void> {
        return undefined;
      }
    }
    const definitions = await definitionsOf([GroupA, GroupB]);
    expect(() => validateDefinitions(definitions, TOPICS)).not.toThrow();
  });

  it("should refuse an overlap introduced by a pattern", async () => {
    /** the conflict only exists on the expanded set, which is why expansion comes first */
    @KafkaController({groupId: "overlap"})
    class ExactOwner {
      @Topic("orders.created")
      async handle(): Promise<void> {
        return undefined;
      }
    }
    @KafkaController({groupId: "overlap"})
    class PatternOwner {
      @Topic("orders.*")
      async handle(): Promise<void> {
        return undefined;
      }
    }
    const definitions = await definitionsOf([ExactOwner, PatternOwner]);
    expect(() => validateDefinitions(definitions, TOPICS))
      .toThrow(/topic "orders\.created" is claimed by/);
  });
});

describe("validateHandlerShape", () => {

  it("should accept a batch handler on a batch topic", async () => {
    const [definition] = await definitionsOf([BatchController]);
    expect(() => validateHandlerShape(definition, new Map([["batch", ["@typeix:kafka:batch"]]]))).not.toThrow();
  });

  it("should accept a body handler on a single topic", async () => {
    const [definition] = await definitionsOf([ExactController]);
    expect(() => validateHandlerShape(definition, new Map([["created", ["@typeix:kafka:body"]]]))).not.toThrow();
  });

  it("should refuse @KafkaBody() on a batch topic", async () => {
    const [definition] = await definitionsOf([BadBodyController]);
    expect(() => validateHandlerShape(definition, new Map([["wrong", ["@typeix:kafka:body"]]])))
      .toThrow(/@KafkaBody\(\) wrong on BadBodyController: the topic is declared \{batch: true\}/);
  });

  it("should refuse @KafkaBatch() on a single topic", async () => {
    const [definition] = await definitionsOf([BadBatchController]);
    expect(() => validateHandlerShape(definition, new Map([["wrong", ["@typeix:kafka:batch"]]])))
      .toThrow(/@KafkaBatch\(\) wrong on BadBatchController: the topic is not declared \{batch: true\}/);
  });
});

