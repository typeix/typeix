import {Injector, Inject, Injectable} from "@typeix/di";
import {Controller, GET, Query, RootModule} from "@typeix/resty";
import {bootServer, send} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";

function workloads(): Array<number> {
  const raw = process.env.STRESS_WORKLOADS ?? "20,100";
  return raw.split(",").map(value => Number(value.trim())).filter(value => Number.isFinite(value) && value > 0);
}

let probeInstances = 0;
let stressGate: Barrier | undefined;

@Injectable()
class ProbeChild {
  parentId = "";
}

@Injectable()
class RequestProbe {
  @Inject() child: ProbeChild;
  readonly instanceId = ++probeInstances;
  id = "";
}

@Controller({path: "/stress", providers: [ProbeChild, RequestProbe]})
class StressController {
  @Inject() probe: RequestProbe;

  @GET("/echo")
  async echo(@Query() query: any): Promise<object> {
    this.probe.id = String(query.id);
    this.probe.child.parentId = this.probe.id;
    if (stressGate !== undefined) {
      await stressGate.wait();
    }
    return {
      id: this.probe.id,
      instanceId: this.probe.instanceId,
      childParentId: this.probe.child.parentId
    };
  }
}

@RootModule({shared_providers: [], controllers: [StressController]})
class StressApplication {
}

describe("high-concurrency stress", () => {

  it.each(workloads())("should isolate %i concurrent requests through the real server", async count => {
    probeInstances = 0;
    const booted = await bootServer(StressApplication);
    /** holding more than a few hundred sockets behind a barrier exhausts accept queues, so very
     * large workloads run concurrently without a rendezvous and still overlap in flight */
    stressGate = count <= 200 ? barrier(count) : undefined;
    try {
      const ids = Array.from({length: count}, (_, index) => `stress-${index}`);
      const responses: Array<{id: string; response: any}> = [];
      const waveSize = count <= 200 ? count : 100;
      for (let offset = 0; offset < ids.length; offset += waveSize) {
        const wave = ids.slice(offset, offset + waveSize);
        responses.push(...await Promise.all(wave.map(id =>
          send(booted.port, {path: `/stress/echo?id=${id}`}).then(response => ({id, response}))
        )));
      }
      const instanceIds = new Set<number>();
      for (const {id, response} of responses) {
        expect(response.status).toBe(200);
        expect(response.json.id).toBe(id);
        expect(response.json.childParentId).toBe(id);
        instanceIds.add(response.json.instanceId);
      }
      expect(instanceIds.size).toBe(count);
      expect(probeInstances).toBe(count);
    } finally {
      stressGate = undefined;
      await booted.close();
    }
  });

  it.each(workloads())("should isolate %i concurrent child injectors", async count => {
    @Injectable()
    class ParentSingleton {
      readonly owner = "parent";
    }

    @Injectable()
    class ChildState {
      marker = "";
    }

    const parent = await Injector.createAndResolve(ParentSingleton, [ParentSingleton]);
    const gate = barrier(count);
    const ids = Array.from({length: count}, (_, index) => `child-${index}`);
    try {
      const children = await Promise.all(ids.map(async id => {
        const child = await Injector.createAndResolveChild(parent, ChildState, [ChildState]);
        const state = child.get(ChildState);
        state.marker = id;
        await gate.wait();
        expect(state.marker).toBe(id);
        expect(child.get(ParentSingleton)).toBe(parent.get(ParentSingleton));
        child.destroy();
        return child;
      }));
      expect(new Set(children).size).toBe(count);
      await Promise.all(ids.map(async id => {
        const child = await Injector.createAndResolveChild(parent, ChildState, [ChildState]);
        child.get(ChildState).marker = id;
        expect(child.get(ChildState).marker).toBe(id);
        child.destroy();
      }));
      expect(parent.get(ParentSingleton).owner).toBe("parent");
    } finally {
      parent.destroy();
    }
  });

  it("should construct a singleton exactly once under concurrent resolution", async () => {
    let calls = 0;

    @Injectable()
    class Shared {
      readonly id = ++calls;
    }

    for (let round = 0; round < 20; round += 1) {
      const injector = new Injector();
      const provider = {provide: Shared, useClass: Shared};
      const gate = barrier(20);
      const results = await Promise.all(Array.from({length: 20}, async () => {
        await gate.wait();
        return await injector.createAndResolve(provider, []);
      }));
      expect(new Set(results).size).toBe(1);
      expect(injector.get(Shared)).toBe(results[0]);
      injector.destroy();
    }
    expect(calls).toBe(20);
  });

  it("should not accumulate children when request-style child injectors are destroyed", async () => {
    @Injectable()
    class Child {
    }

    const parent = new Injector();
    const batches = 10;
    for (let batch = 0; batch < batches; batch += 1) {
      const children = await Promise.all(Array.from({length: 100}, () =>
        Injector.createAndResolveChild(parent, Child, [Child])
      ));
      expect(parent.getChildren().length).toBe(100);
      for (const child of children) {
        child.destroy();
      }
      expect(parent.getChildren().length).toBe(0);
    }
    parent.destroy();
  });
});
