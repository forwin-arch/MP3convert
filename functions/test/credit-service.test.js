const test = require("node:test");
const assert = require("node:assert/strict");
const {
  calculateCreditCost,
  normalizeProviderUsage,
  recordProviderUsageOnce,
  ensureUserAccount,
  getCoinRate,
  createJobChargeQuote,
  confirmJobCharge
} = require("../src/credit-service");

class MemoryDocumentReference {
  constructor(store, path) {
    this.store = store;
    this.path = path;
  }

  collection(name) {
    return new MemoryCollectionReference(this.store, `${this.path}/${name}`);
  }
}

class MemoryCollectionReference {
  constructor(store, path) {
    this.store = store;
    this.path = path;
  }

  doc(id) {
    return new MemoryDocumentReference(this.store, `${this.path}/${id}`);
  }
}

class MemoryFirestore {
  constructor(documents = {}) {
    this.documents = new Map(Object.entries(documents));
  }

  collection(name) {
    return new MemoryCollectionReference(this, name);
  }

  async runTransaction(callback) {
    const writes = [];
    const transaction = {
      get: async (reference) => {
        if (reference instanceof MemoryCollectionReference) {
          const prefix = `${reference.path}/`;
          const documents = [...this.documents.entries()]
            .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
            .map(([path, value]) => ({
              id: path.slice(prefix.length),
              data: () => structuredClone(value)
            }));
          return { docs: documents };
        }
        const value = this.documents.get(reference.path);
        return {
          exists: value !== undefined,
          data: () => value && structuredClone(value),
          get: (name) => value && value[name]
        };
      },
      create: (reference, value) => writes.push({ type: "create", path: reference.path, value }),
      set: (reference, value, options = {}) => writes.push({ type: "set", path: reference.path, value, options }),
      update: (reference, value) => writes.push({ type: "update", path: reference.path, value })
    };
    const result = await callback(transaction);
    for (const write of writes) {
      const current = this.documents.get(write.path);
      if (write.type === "create" && current !== undefined) throw new Error("Document already exists.");
      if (write.type === "update" && current === undefined) throw new Error("Document does not exist.");
      if (write.type === "update" || write.options && write.options.merge) {
        this.documents.set(write.path, { ...(current || {}), ...write.value });
      } else {
        this.documents.set(write.path, structuredClone(write.value));
      }
    }
    return result;
  }
}

test("credit pricing uses server-side whole-minute rounding and rejects invalid jobs", () => {
  assert.equal(calculateCreditCost(0.1, 2), 2);
  assert.equal(calculateCreditCost(60, 2), 2);
  assert.equal(calculateCreditCost(60.01, 2), 4);
  assert.equal(calculateCreditCost(3600, 1), 60);
  assert.throws(() => calculateCreditCost(0, 1), /audio duration/i);
  assert.throws(() => calculateCreditCost(14401, 1), /no more than/i);
  assert.throws(() => calculateCreditCost(60, 0), /coin rate/i);
  assert.throws(() => getCoinRate(""), /must be configured/i);
  assert.equal(getCoinRate("3"), 3);
});

test("provider usage keeps units separate and drops unapproved response fields", () => {
  assert.deepEqual(normalizeProviderUsage({
    provider: "deepl",
    model: "quality_optimized",
    unit: "characters",
    input: 26,
    output: null,
    total: null,
    raw: { billedCharacters: [12, 14], prompt: "subtitle text", apiKey: "secret" },
    apiKey: "secret",
    srtText: "private subtitle"
  }), {
    provider: "deepl",
    model: "quality_optimized",
    unit: "characters",
    input: 26,
    output: null,
    total: null,
    raw: { billedCharacters: [12, 14] }
  });
  assert.equal(normalizeProviderUsage({ provider: "openai", model: "x", unit: "tokens", input: null }).unit, "tokens");
});

test("provider usage document is idempotent by job, stage, provider, and segment", async () => {
  const db = new MemoryFirestore();
  const options = {
    db,
    uid: "user-a",
    jobId: "job-a",
    segmentIndex: 2,
    stage: "speech",
    usage: { provider: "gemini", model: "gemini-transcribe-1", unit: "audio_seconds", input: 180, raw: { seconds: 180 } },
    fieldValue: { serverTimestamp: () => "now" }
  };
  assert.equal(await recordProviderUsageOnce(options), true);
  assert.equal(await recordProviderUsageOnce(options), false);
  assert.notEqual(
    require("../src/credit-service").createUsageRequestId("user-a", "job-a", "translation", "deepl", 2, 1),
    require("../src/credit-service").createUsageRequestId("user-a", "job-a", "translation", "deepl", 2, 2)
  );
  assert.equal(db.documents.size, 1);
  const [record] = db.documents.values();
  assert.equal(record.unit, "audio_seconds");
  assert.equal(record.input, 180);
  assert.equal(JSON.stringify(record).includes("apiKey"), false);
});

test("starter coins are granted exactly once", async () => {
  const db = new MemoryFirestore();
  const options = { db, uid: "user-a", fieldValue: { serverTimestamp: () => "now" } };
  assert.deepEqual(await ensureUserAccount(options), { balance: 100, starterCoinsGranted: true });
  assert.deepEqual(await ensureUserAccount(options), { balance: 100, starterCoinsGranted: true });
  assert.equal(db.documents.get("users/user-a").balance, 100);
});

test("quote uses server segment durations and invalidates a prior quote when reissued", async () => {
  const now = 1_900_000_000_000;
  const db = new MemoryFirestore({
    "users/user-a": { balance: 100, starterCoinsGranted: true },
    "users/user-a/jobs/job-a": { status: "completed", expectedSegmentCount: 2 },
    "users/user-a/jobs/job-a/segments/0000": {
      segmentIndex: 0,
      speechStatus: "completed",
      translationStatus: "completed",
      audioDurationSeconds: 180
    },
    "users/user-a/jobs/job-a/segments/0001": {
      segmentIndex: 1,
      speechStatus: "completed",
      translationStatus: "skipped",
      audioDurationSeconds: 30.1
    }
  });
  const options = {
    db,
    uid: "user-a",
    jobId: "job-a",
    now,
    coinsPerMinute: 2,
    fieldValue: { serverTimestamp: () => new Date(now) }
  };
  const quote = await createJobChargeQuote(options);
  const reused = await createJobChargeQuote(options);
  assert.equal(quote.processedAudioSeconds, 210.1);
  assert.equal(quote.coinAmount, 8);
  assert.equal(quote.reused, false);
  assert.notEqual(reused.quoteId, quote.quoteId);
  assert.equal(reused.reused, false);
  assert.equal(db.documents.get(`users/user-a/jobQuotes/${quote.quoteId}`).status, "cancelled");
  assert.equal(db.documents.get("users/user-a/jobs/job-a").activeQuoteId, reused.quoteId);
});

test("job charge confirmation debits once and returns the same result on retry", async () => {
  const now = 1_900_000_000_000;
  const expiresAt = new Date(now + 60_000);
  const db = new MemoryFirestore({
    "users/user-a": { balance: 100, starterCoinsGranted: true },
    "users/user-a/jobs/job-a": { status: "completed", activeQuoteId: "quote-job-a" },
    "users/user-a/jobQuotes/quote-job-a": {
      jobId: "job-a",
      status: "pending",
      coinAmount: 12,
      processedAudioSeconds: 661,
      expiresAt
    }
  });
  const options = {
    db,
    uid: "user-a",
    jobId: "job-a",
    quoteId: "quote-job-a",
    now,
    fieldValue: { serverTimestamp: () => new Date(now) }
  };

  const first = await confirmJobCharge(options);
  const retry = await confirmJobCharge(options);
  assert.deepEqual(first, { charged: true, duplicate: false, coinAmount: 12, balance: 88 });
  assert.deepEqual(retry, { charged: true, duplicate: true, coinAmount: 12, balance: 88 });
  assert.equal(db.documents.get("users/user-a").balance, 88);
  assert.equal(db.documents.get("users/user-a/creditLedger/charge_quote-job-a").delta, -12);
  await assert.rejects(createJobChargeQuote({
    db,
    uid: "user-a",
    jobId: "job-a",
    now,
    coinsPerMinute: 1,
    fieldValue: { serverTimestamp: () => new Date(now) }
  }), (error) => error.code === "already-exists");
});

test("insufficient balance and expired quotes leave the account unchanged", async () => {
  const now = 1_900_000_000_000;
  const db = new MemoryFirestore({
    "users/user-a": { balance: 5 },
    "users/user-a/jobs/job-a": { status: "completed", activeQuoteId: "quote-job-a" },
    "users/user-a/jobQuotes/quote-job-a": {
      jobId: "job-a",
      status: "pending",
      coinAmount: 12,
      processedAudioSeconds: 661,
      expiresAt: new Date(now + 60_000)
    }
  });
  await assert.rejects(confirmJobCharge({
    db,
    uid: "user-a",
    jobId: "job-a",
    quoteId: "quote-job-a",
    now,
    fieldValue: { serverTimestamp: () => new Date(now) }
  }), (error) => error.code === "resource-exhausted");
  assert.equal(db.documents.get("users/user-a").balance, 5);
  assert.equal(db.documents.has("users/user-a/creditLedger/charge_quote-job-a"), false);

  const expiredDb = new MemoryFirestore({
    "users/user-a": { balance: 50 },
    "users/user-a/jobs/job-a": { status: "completed", activeQuoteId: "quote-job-a" },
    "users/user-a/jobQuotes/quote-job-a": {
      jobId: "job-a",
      status: "pending",
      coinAmount: 12,
      processedAudioSeconds: 661,
      expiresAt: new Date(now - 1)
    }
  });
  await assert.rejects(confirmJobCharge({
    db: expiredDb,
    uid: "user-a",
    jobId: "job-a",
    quoteId: "quote-job-a",
    now,
    fieldValue: { serverTimestamp: () => new Date(now) }
  }), (error) => error.code === "deadline-exceeded");
  assert.equal(expiredDb.documents.get("users/user-a").balance, 50);
});