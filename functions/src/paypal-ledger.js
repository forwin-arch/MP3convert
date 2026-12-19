function paymentError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validateWebhookEventId(eventId) {
  if (typeof eventId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(eventId)) {
    throw paymentError("invalid-argument", "PayPal webhook event ID is invalid.");
  }
  return eventId;
}

async function creditPayPalOrder({ db, uid, orderId, capture, fieldValue, webhookEvent }) {
  const userRef = db.collection("users").doc(uid);
  const orderRef = userRef.collection("paypalOrders").doc(orderId);
  const ledgerRef = userRef.collection("creditLedger").doc(`paypal_${orderId}`);
  const indexRef = db.collection("paypalOrderIndex").doc(orderId);
  const eventId = webhookEvent ? validateWebhookEventId(webhookEvent.id) : null;
  const eventRef = eventId ? db.collection("paypalWebhookEvents").doc(eventId) : null;

  return db.runTransaction(async (transaction) => {
    const reads = [
      transaction.get(userRef),
      transaction.get(orderRef),
      transaction.get(ledgerRef),
      transaction.get(indexRef)
    ];
    if (eventRef) reads.push(transaction.get(eventRef));
    const [userSnapshot, orderSnapshot, ledgerSnapshot, indexSnapshot, eventSnapshot] = await Promise.all(reads);
    if (!userSnapshot.exists || !orderSnapshot.exists || !indexSnapshot.exists) {
      throw paymentError("not-found", "PayPal payment was not found for this account.");
    }
    if (indexSnapshot.get("uid") !== uid || orderSnapshot.get("uid") !== uid) {
      throw paymentError("permission-denied", "PayPal payment does not belong to this account.");
    }
    if (eventSnapshot && eventSnapshot.exists) {
      return {
        duplicate: true,
        balance: userSnapshot.get("balance"),
        coins: orderSnapshot.get("coins")
      };
    }
    if (ledgerSnapshot.exists) {
      if (eventRef) {
        transaction.create(eventRef, {
          eventType: webhookEvent.type,
          orderId,
          processed: true,
          createdAt: fieldValue.serverTimestamp(),
          expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        });
      }
      return {
        duplicate: true,
        balance: userSnapshot.get("balance"),
        coins: ledgerSnapshot.get("coinAmount")
      };
    }

    const order = orderSnapshot.data();
    if (capture.status !== "COMPLETED"
        || order.status !== "created"
        || capture.amountMinor !== order.amountMinor
        || capture.currency !== order.currency
        || !Number.isSafeInteger(order.coins) || order.coins <= 0) {
      throw paymentError("failed-precondition", "PayPal capture does not match the stored order.");
    }
    const balance = userSnapshot.get("balance");
    if (!Number.isSafeInteger(balance) || balance < 0) {
      throw paymentError("internal", "Account balance is invalid.");
    }
    const newBalance = balance + order.coins;
    const timestamp = fieldValue.serverTimestamp();
    transaction.update(userRef, { balance: newBalance, updatedAt: timestamp });
    transaction.update(orderRef, {
      status: "captured",
      captureId: capture.captureId,
      capturedAt: timestamp,
      updatedAt: timestamp
    });
    transaction.create(ledgerRef, {
      type: "paypal_topup",
      uid,
      orderId,
      captureId: capture.captureId,
      idempotencyKey: orderId,
      coinAmount: order.coins,
      delta: order.coins,
      balanceAfter: newBalance,
      currency: order.currency,
      amountMinor: order.amountMinor,
      createdAt: timestamp
    });
    if (eventRef) {
      transaction.create(eventRef, {
        eventType: webhookEvent.type,
        orderId,
        processed: true,
        createdAt: timestamp,
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      });
    }
    return { duplicate: false, balance: newBalance, coins: order.coins };
  });
}

module.exports = {
  creditPayPalOrder
};