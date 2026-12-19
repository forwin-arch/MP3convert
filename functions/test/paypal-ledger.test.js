const test = require("node:test");
const assert = require("node:assert/strict");
const { creditPayPalOrder } = require("../src/paypal-ledger");

class Reference {
  constructor(store, path) {
    this.store = store;
    this.path = path;
  }

  collection(name) {
    return new Collection(this.store, `${this.path}/${name}`);
  }
}

class Collection {
  constructor(store, path) {
    this.store = store;
    this.path = path;
  }

  doc(id) {
    return new Reference(this.store, `${this.path}/${id}`);
  }
}

class MemoryFirestore {
  constructor(documents) {
    this.documents = new Map(Object.entries(documents));
  }

  collection(name) {
    return new Collection(this, name);
  }

  async runTransaction(callback) {
    const writes = [];
    const transaction = {
      get: async (reference) => {
        const document = this.documents.get(reference.path);
        return {
          exists: document !== undefined,
          data: () => document && structuredClone(document),
          get: (name) => document && document[name]
        };
      },
      update: (reference, value) => writes.push({ type: "update", path: reference.path, value }),
      create: (reference, value) => writes.push({ type: "create", path: reference.path, value })
    };
    const result = await callback(transaction);
    for (const write of writes) {
      const current = this.documents.get(write.path);
      if (write.type === "create" && current !== undefined) throw new Error("Document already exists.");
      if (write.type === "update" && current === undefined) throw new Error("Document does not exist.");
      this.documents.set(write.path, write.type === "update" ? { ...current, ...write.value } : structuredClone(write.value));
    }
    return result;
  }
}

function createDb() {
  return new MemoryFirestore({
    "users/user-a": { balance: 100 },
    "users/user-a/paypalOrders/ORDER-123": {
      uid: "user-a",
      status: "created",
      amountMinor: 599,
      currency: "USD",
      coins: 100
    },
    "paypalOrderIndex/ORDER-123": { uid: "user-a" }
  });
}

test("verified PayPal capture credits once across direct capture and duplicate webhook", async () => {
  const db = createDb();
  const input = {
    db,
    uid: "user-a",
    orderId: "ORDER-123",
    capture: { status: "COMPLETED", captureId: "CAPTURE-123", amountMinor: 599, currency: "USD" },
    fieldValue: { serverTimestamp: () => "now" },
    webhookEvent: { id: "EVENT-123", type: "PAYMENT.CAPTURE.COMPLETED" }
  };
  const first = await creditPayPalOrder(input);
  const duplicate = await creditPayPalOrder(input);
  assert.deepEqual(first, { duplicate: false, balance: 200, coins: 100 });
  assert.deepEqual(duplicate, { duplicate: true, balance: 200, coins: 100 });
  assert.equal(db.documents.get("users/user-a").balance, 200);
  assert.equal(db.documents.get("users/user-a/creditLedger/paypal_ORDER-123").delta, 100);
  assert.equal(db.documents.has("users/user-a/settings/autoRecharge"), false);
});

test("a mismatched or uncompleted capture cannot credit coins", async () => {
  const db = createDb();
  await assert.rejects(creditPayPalOrder({
    db,
    uid: "user-a",
    orderId: "ORDER-123",
    capture: { status: "COMPLETED", captureId: "CAPTURE-123", amountMinor: 699, currency: "USD" },
    fieldValue: { serverTimestamp: () => "now" }
  }), (error) => error.code === "failed-precondition");
  assert.equal(db.documents.get("users/user-a").balance, 100);
  assert.equal(db.documents.has("users/user-a/creditLedger/paypal_ORDER-123"), false);
});