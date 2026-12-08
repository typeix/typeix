import {Injector} from "@typeix/di";
import {SchematicRunner} from "./schematic.runner";

describe("Schematic Runner", () => {
  let runner: SchematicRunner;
  beforeEach(() => {
    let injector = Injector.Sync.createAndResolve(SchematicRunner, []);
    runner = injector.get(SchematicRunner);
  });

  test("execute application", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", []);
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application");
  });

  test("execute application options", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", [{name: "key", value: "value"}], "--extraFlag");
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application --key=\"value\" --extraFlag");
  });

  test("execute application options bool", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", [{name: "key", value: false}], "--extraFlag");
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application --no-key --extraFlag");
  });

  test("execute application options bool false", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", [{name: "key", value: true}], "--extraFlag");
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application --key --extraFlag");
  });

  test("execute application options kebab-cases a string flag", async () => {
    /** devkit rejects any flag with an uppercase letter, so `sourceRoot` must reach it as `source-root` */
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "controller", [{name: "sourceRoot", value: "src"}]);
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:controller --source-root=\"src\"");
  });

  test("getOption keeps single-word string flags unchanged", async () => {
    expect(SchematicRunner.getOption("path", "src/app")).toBe("--path=src/app");
    expect(SchematicRunner.getOption("version", "9.5.0")).toBe("--version=9.5.0");
    expect(SchematicRunner.getOption("key", "value")).toBe("--key=\"value\"");
  });

  test("execute application options name", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", [{name: "name", value: "igor[name]"}], "--extraFlag");
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application --name=igor\\[name\\] --extraFlag");
  });

  test("execute application options number", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", [{name: "number", value: 1}], "--extraFlag");
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application --number=1 --extraFlag");
  });

  test("execute application options version", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", [{name: "version", value: "1.0.0"}], "--extraFlag");
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application --version=1.0.0 --extraFlag");
  });

  test("execute application options path", async () => {
    const runSpy = spyOn<any>(runner, "run");
    await runner.execute("@typeix/schematics", "application", [{name: "path", value: "./"}], "--extraFlag");
    expect(runSpy).toHaveBeenCalledWith("@typeix/schematics:application --path=./ --extraFlag");
  });
});
