import {Injectable} from "@typeix/di";
import {KafkaError, KafkaProducerSeam} from "../transport/types";

/**
 * @since 9.6.0
 * @interface
 * @name PublishOptions
 *
 * @description
 * Where a record goes and how it keeps its order.
 */
export interface PublishOptions {
  /**
   * Partition key.
   *
   * The one lever that preserves order: every record with the same key lands on the same partition,
   * and a partition is ordered. A record without a key is spread round-robin and therefore has no
   * ordering guarantee relative to anything.
   */
  key?: string | Buffer;
  /** record headers, string valued */
  headers?: Record<string, string>;
  /** explicit partition, which overrides the key and is rarely what you want */
  partition?: number;
}

/**
 * @since 9.6.0
 * @class
 * @name KafkaProducer
 * @constructor
 *
 * @description
 * The injectable producer.
 *
 * `pipeKafka` attaches the transport seam before the application starts, so a provider just declares
 * `constructor(private readonly kafka: KafkaProducer)` and publishes. The body is encoded here — JSON
 * for anything that is not already bytes — which keeps the contract byte-shaped at the seam and
 * object-shaped in an application.
 *
 * The producer is process wide on purpose: a Kafka producer batches across records and topics, so one
 * instance per request would defeat the batching and open a connection per request.
 *
 * @example
 * \@Injectable()
 * class Orders {
 *   constructor(private readonly kafka: KafkaProducer) {}
 *
 *   async created(order: OrderCreated): Promise<void> {
 *     await this.kafka.send("orders.created", order, {key: order.id});
 *   }
 * }
 */
@Injectable()
export class KafkaProducer {
  private seam?: KafkaProducerSeam;

  /**
   * Publish one record.
   *
   * @param topic destination topic
   * @param body payload: a `Buffer` is sent as it is, a string as UTF-8, `null` is a tombstone,
   * anything else becomes JSON
   * @param options key, headers, partition
   * @throws KafkaError when used before the pipe attached a transport
   */
  async send(topic: string, body: unknown, options: PublishOptions = {}): Promise<void> {
    if (this.seam === undefined) {
      throw new KafkaError(
        `KafkaProducer cannot send to "${topic}": no transport is attached, which means pipeKafka never ran`,
        false
      );
    }
    if (body === undefined) {
      /**
       * A missing argument is a bug, and a tombstone is destructive under log compaction: encoding
       * `undefined` as `null` would turn the bug into a silent delete.
       */
      throw new KafkaError(
        `KafkaProducer cannot send to "${topic}": a body is required, use null for a tombstone`,
        false
      );
    }
    await this.seam.send(topic, encode(body), {
      ...(options.key === undefined ? {} : {key: toBuffer(options.key)}),
      ...(options.headers === undefined ? {} : {headers: options.headers}),
      ...(options.partition === undefined ? {} : {partition: options.partition})
    });
  }

  /**
   * Attach the transport the pipe built.
   *
   * Called by `pipeKafka`; calling it again replaces the seam, which is what a test does to publish
   * over the in-memory broker.
   *
   * @param seam the producer of the transport
   */
  attach(seam: KafkaProducerSeam): this {
    this.seam = seam;
    return this;
  }

  /**
   * Flush and close the underlying producer.
   */
  async disconnect(): Promise<void> {
    const seam = this.seam;
    this.seam = undefined;
    if (seam !== undefined) {
      await seam.disconnect();
    }
  }
}

/**
 * The bytes of a body.
 *
 * `null` is kept as `null` rather than encoded: it is a tombstone, and JSON-encoding it would turn a
 * delete into a stored `"null"` string.
 *
 * @param body the payload
 */
function encode(body: unknown): Buffer | null {
  if (body === null) {
    return null;
  }
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  if (typeof body === "string") {
    return Buffer.from(body, "utf8");
  }
  return Buffer.from(JSON.stringify(body), "utf8");
}

/**
 * A key as bytes.
 * @param key the key
 */
function toBuffer(key: string | Buffer): Buffer {
  return Buffer.isBuffer(key) ? key : Buffer.from(key, "utf8");
}
