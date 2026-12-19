const { randomUUID } = require("node:crypto");
const { initializeApp } = require("firebase-admin/app");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");
const { setGlobalOptions } = require("firebase-functions/v2");
const { defineSecret } = require("firebase-functions/params");
const { HttpsError, onCall, onRequest } = require("firebase-functions/v2/https");
const {
  maskApiKey,
  normalizeCredentialInput,
  toCredentialSummary
} = require("./provider-credentials");
const {
  speechProviders,
  translateSubtitle,
  translateText,
  transcribeAudio,
  translationProviders
} = require("./providers");
const { normalizeLanguageCode } = require("./providers/languages");
const { normalizeSrt, parseSrt } = require("./providers/srt");
const { getAudioDurationSeconds } = require("./audio-duration");
const {
  calculateCreditCost,
  createJobChargeQuote,
  createUsageRequestId,
  ensureUserAccount,
  getCoinRate,
  normalizeProviderUsage,
  confirmJobCharge
} = require("./credit-service");
const {
  parsePayPalConfig,
  createPayPalOrder: sendPayPalOrder,
  capturePayPalOrder: capturePayPalApiOrder,
  parsePayPalMoney,
  verifyPayPalWebhook
} = require("./paypal-service");
const { creditPayPalOrder } = require("./paypal-ledger");

const PAYPAL_CLIENT_SECRET = defineSecret("PAYPAL_CLIENT_SECRET");
const PAYPAL_WEBHOOK_ID = defineSecret("PAYPAL_WEBHOOK_ID");

initializeApp();
setGlobalOptions({ region: "asia-northeast3", maxInstances: 10 });

const db = getFirestore();

function requireUid(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Google 계정으로 로그인해 주세요.");
  if (process.env.ENFORCE_APP_CHECK === "true" && !request.app) {
    throw new HttpsError("failed-precondition", "Firebase App Check verification is required.");
  }
  return request.auth.uid;
}

function readCredentialInput(data) {
  try {
    return normalizeCredentialInput(data || {});
  } catch (error) {
    throw new HttpsError("invalid-argument", error.message);
  }
}

function validateCredentialId(credentialId) {
  if (typeof credentialId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(credentialId)) {
    throw new HttpsError("invalid-argument", "공급자 키 식별자가 올바르지 않습니다.");
  }
  return credentialId;
}

function getUserRef(uid) {
  return db.collection("users").doc(uid);
}

exports.listProviderCredentials = onCall(async (request) => {
  const uid = requireUid(request);
  const userRef = getUserRef(uid);
  const [credentialsSnapshot, selectionsSnapshot] = await Promise.all([
    userRef.collection("providerCredentials").get(),
    userRef.collection("providerSelections").get()
  ]);
  const selections = new Map(selectionsSnapshot.docs.map((document) => [document.id, document.get("credentialId")]));
  return {
    credentials: credentialsSnapshot.docs
      .map((document) => toCredentialSummary(document.id, document.data(), selections.get(document.get("provider"))))
      .sort((left, right) => left.provider.localeCompare(right.provider) || left.label.localeCompare(right.label))
  };
});

exports.saveProviderCredential = onCall(async (request) => {
  const uid = requireUid(request);
  const { provider, label, apiKey } = readCredentialInput(request.data);
  const userRef = getUserRef(uid);
  const credentialRef = userRef.collection("providerCredentials").doc();
  const selectionRef = userRef.collection("providerSelections").doc(provider);

  await db.runTransaction(async (transaction) => {
    const selectionSnapshot = await transaction.get(selectionRef);
    transaction.create(credentialRef, {
      provider,
      label,
      apiKey,
      maskedKey: maskApiKey(apiKey),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    if (!selectionSnapshot.exists) {
      transaction.set(selectionRef, {
        credentialId: credentialRef.id,
        updatedAt: FieldValue.serverTimestamp()
      });
    }
  });

  const selectionSnapshot = await selectionRef.get();
  return {
    credential: toCredentialSummary(credentialRef.id, {
      provider,
      label,
      maskedKey: maskApiKey(apiKey),
      createdAt: null
    }, selectionSnapshot.get("credentialId"))
  };
});

exports.selectProviderCredential = onCall(async (request) => {
  const uid = requireUid(request);
  const credentialId = validateCredentialId(request.data && request.data.credentialId);
  const userRef = getUserRef(uid);
  const credentialRef = userRef.collection("providerCredentials").doc(credentialId);

  await db.runTransaction(async (transaction) => {
    const credentialSnapshot = await transaction.get(credentialRef);
    if (!credentialSnapshot.exists) throw new HttpsError("not-found", "공급자 키를 찾을 수 없습니다.");
    const provider = credentialSnapshot.get("provider");
    const selectionRef = userRef.collection("providerSelections").doc(provider);
    transaction.set(selectionRef, {
      credentialId,
      updatedAt: FieldValue.serverTimestamp()
    });
  });
  return { selected: true };
});

exports.deleteProviderCredential = onCall(async (request) => {
  const uid = requireUid(request);
  const credentialId = validateCredentialId(request.data && request.data.credentialId);
  const userRef = getUserRef(uid);
  const credentialsRef = userRef.collection("providerCredentials");
  const credentialRef = credentialsRef.doc(credentialId);

  await db.runTransaction(async (transaction) => {
    const credentialSnapshot = await transaction.get(credentialRef);
    if (!credentialSnapshot.exists) throw new HttpsError("not-found", "공급자 키를 찾을 수 없습니다.");
    const provider = credentialSnapshot.get("provider");
    const selectionRef = userRef.collection("providerSelections").doc(provider);
    const selectionSnapshot = await transaction.get(selectionRef);
    const selectedCredentialId = selectionSnapshot.exists ? selectionSnapshot.get("credentialId") : null;
    transaction.delete(credentialRef);
    if (selectedCredentialId === credentialId) {
      transaction.delete(selectionRef);
    }
  });
  return { deleted: true };
});

exports.getCreditBalance = onCall(async (request) => {
  const uid = requireUid(request);
  const account = await ensureUserAccount({ db, uid, fieldValue: FieldValue });
  return { balance: account.balance, starterCoinsGranted: account.starterCoinsGranted };
});

exports.startSubtitleJob = onCall(async (request) => {
  const uid = requireUid(request);
  const data = request.data || {};
  const jobId = validateJobId(data.jobId);
  const speechProvider = requireProvider(data.speechProvider, speechProviders, "speech");
  const translationProvider = requireProvider(data.translationProvider, translationProviders, "translation");
  const sourceLanguage = data.sourceLanguage === "auto" ? "auto" : normalizeLanguageCode(data.sourceLanguage);
  const targetLanguage = normalizeLanguageCode(data.targetLanguage);
  const expectedSegmentCount = data.expectedSegmentCount;
  if (!sourceLanguage || !targetLanguage) {
    throw new HttpsError("invalid-argument", "Choose supported source and target languages.");
  }
  if (!Number.isSafeInteger(expectedSegmentCount) || expectedSegmentCount < 1 || expectedSegmentCount > 480) {
    throw new HttpsError("invalid-argument", "Job must contain 1 to 480 audio segments.");
  }
  await getSelectedCredential(uid, speechProvider);
  if (sourceLanguage !== "auto" && sourceLanguage !== targetLanguage) {
    await getSelectedCredential(uid, translationProvider);
  }
  const account = await ensureUserAccount({ db, uid, fieldValue: FieldValue });
  const userRef = getUserRef(uid);
  const jobRef = userRef.collection("jobs").doc(jobId);

  await db.runTransaction(async (transaction) => {
    const jobSnapshot = await transaction.get(jobRef);
    const expireAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    if (!jobSnapshot.exists) {
      transaction.create(jobRef, {
        uid,
        status: "processing",
        chargeStatus: "unconfirmed",
        speechProvider,
        translationProvider,
        sourceLanguage,
        targetLanguage,
        expectedSegmentCount,
        translationRevision: 0,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        expireAt
      });
      return;
    }

    const existing = jobSnapshot.data();
    if (existing.speechProvider !== speechProvider
        || existing.sourceLanguage !== sourceLanguage
        || existing.expectedSegmentCount !== expectedSegmentCount) {
      throw new HttpsError("failed-precondition", "This job ID is already bound to different speech settings.");
    }
    if (existing.translationProvider === translationProvider && existing.targetLanguage === targetLanguage) return;
    if (existing.chargeStatus === "charged") {
      throw new HttpsError("failed-precondition", "A charged job cannot change translation settings.");
    }

    const segmentQuery = jobRef.collection("segments");
    const quoteId = existing.activeQuoteId;
    const quoteRef = quoteId ? userRef.collection("jobQuotes").doc(quoteId) : null;
    const reads = [transaction.get(segmentQuery)];
    if (quoteRef) reads.push(transaction.get(quoteRef));
    const [segmentsSnapshot, quoteSnapshot] = await Promise.all(reads);
    transaction.update(jobRef, {
      status: "processing",
      chargeStatus: "unconfirmed",
      translationProvider,
      targetLanguage,
      translationRevision: (existing.translationRevision || 0) + 1,
      activeQuoteId: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp()
    });
    for (const segment of segmentsSnapshot.docs) {
      transaction.update(segment.ref, {
        translationStatus: FieldValue.delete(),
        translatedSrtText: FieldValue.delete(),
        translationUsage: FieldValue.delete(),
        translationProvider: FieldValue.delete(),
        translationLanguageCode: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    if (quoteRef && quoteSnapshot.exists && quoteSnapshot.get("status") === "pending") {
      transaction.update(quoteRef, { status: "cancelled", updatedAt: FieldValue.serverTimestamp() });
    }
  });
  return { jobId, balance: account.balance };
});

exports.completeSubtitleJob = onCall(async (request) => {
  const uid = requireUid(request);
  const jobId = validateJobId(request.data && request.data.jobId);
  const userRef = getUserRef(uid);
  const jobRef = userRef.collection("jobs").doc(jobId);
  const segmentsRef = jobRef.collection("segments");
  return db.runTransaction(async (transaction) => {
    const [jobSnapshot, segmentsSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(segmentsRef)
    ]);
    if (!jobSnapshot.exists) throw new HttpsError("not-found", "Subtitle job was not found.");
    const job = jobSnapshot.data();
    if (job.status === "completed") {
      return { jobId, processedAudioSeconds: job.processedAudioSeconds };
    }
    const segments = segmentsSnapshot.docs.map((document) => document.data());
    if (segments.length !== job.expectedSegmentCount
        || segments.some((segment) => segment.speechStatus !== "completed"
          || !["completed", "skipped"].includes(segment.translationStatus)
          || !Number.isFinite(segment.audioDurationSeconds) || segment.audioDurationSeconds <= 0)) {
      throw new HttpsError("failed-precondition", "Every audio segment must finish before completing the job.");
    }
    const segmentIndexes = new Set(segments.map((segment) => segment.segmentIndex));
    if (segmentIndexes.size !== job.expectedSegmentCount
        || Array.from({ length: job.expectedSegmentCount }, (_, index) => index).some((index) => !segmentIndexes.has(index))) {
      throw new HttpsError("failed-precondition", "Job audio segments are incomplete.");
    }
    const processedAudioSeconds = segments.reduce((total, segment) => total + segment.audioDurationSeconds, 0);
    try {
      calculateCreditCost(processedAudioSeconds, 1);
    } catch (error) {
      throw new HttpsError("invalid-argument", error.message);
    }
    transaction.update(jobRef, {
      status: "completed",
      processedAudioSeconds,
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return { jobId, processedAudioSeconds };
  });
});

exports.createJobChargeQuote = onCall(async (request) => {
  const uid = requireUid(request);
  const jobId = validateJobId(request.data && request.data.jobId);
  let coinsPerMinute;
  try {
    coinsPerMinute = getCoinRate();
  } catch (error) {
    throw new HttpsError("failed-precondition", "Coin pricing is not configured on the server.");
  }
  try {
    return await createJobChargeQuote({
      db,
      uid,
      jobId,
      coinsPerMinute,
      fieldValue: FieldValue
    });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError(error.code || "failed-precondition", error.message);
  }
});

exports.confirmJobCharge = onCall(async (request) => {
  const uid = requireUid(request);
  const jobId = validateJobId(request.data && request.data.jobId);
  const quoteId = validateCredentialId(request.data && request.data.quoteId);
  try {
    return await confirmJobCharge({ db, uid, jobId, quoteId, fieldValue: FieldValue });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError(error.code || "failed-precondition", error.message);
  }
});

exports.getPayPalConfig = onCall({ secrets: [PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID] }, async (request) => {
  requireUid(request);
  const config = readPayPalConfig();
  const enabled = config.enabled && Boolean(readPayPalSecret()) && Boolean(readPayPalWebhookId());
  return {
    enabled,
    clientId: enabled ? config.clientId : null,
    mode: config.mode,
    currency: config.currency,
    currencyExponent: config.currencyExponent,
    packages: enabled ? config.packages : []
  };
});

exports.createPayPalOrder = onCall({ secrets: [PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID] }, async (request) => {
  const uid = requireUid(request);
  const data = request.data || {};
  const config = readPayPalConfig();
  const clientSecret = readPayPalSecret();
  if (!config.enabled || !clientSecret || !readPayPalWebhookId()) {
    throw new HttpsError("failed-precondition", "PayPal payments are not configured.");
  }
  if (!validRequestId(data.requestId)) throw new HttpsError("invalid-argument", "PayPal request ID is invalid.");
  const product = config.packages.find((item) => item.id === data.packageId);
  if (!product) throw new HttpsError("invalid-argument", "PayPal coin package is not available.");

  const userRef = getUserRef(uid);
  await ensureUserAccount({ db, uid, fieldValue: FieldValue });
  const requestRef = userRef.collection("paypalOrderRequests").doc(data.requestId);
  const existingOrder = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(requestRef);
    if (snapshot.exists) {
      const requestData = snapshot.data();
      if (requestData.uid !== uid || requestData.packageId !== product.id) {
        throw new HttpsError("already-exists", "PayPal request ID was already used for a different request.");
      }
      return requestData.status === "created" ? requestData.orderId : null;
    }
    transaction.create(requestRef, {
      uid,
      packageId: product.id,
      requestId: data.requestId,
      status: "pending",
      createdAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });
    return null;
  });
  if (existingOrder) return { orderId: existingOrder, reused: true };

  try {
    const order = await sendPayPalOrder({
      config,
      clientSecret,
      uid,
      requestId: data.requestId,
      product
    });
    const orderRef = userRef.collection("paypalOrders").doc(order.id);
    const indexRef = db.collection("paypalOrderIndex").doc(order.id);
    await db.runTransaction(async (transaction) => {
      const [requestSnapshot, orderSnapshot, indexSnapshot] = await Promise.all([
        transaction.get(requestRef),
        transaction.get(orderRef),
        transaction.get(indexRef)
      ]);
      if (!requestSnapshot.exists || requestSnapshot.get("uid") !== uid) {
        throw new HttpsError("permission-denied", "PayPal order request ownership could not be verified.");
      }
      if (indexSnapshot.exists && indexSnapshot.get("uid") !== uid) {
        throw new HttpsError("already-exists", "PayPal order is already associated with another account.");
      }
      if (orderSnapshot.exists && orderSnapshot.get("uid") !== uid) {
        throw new HttpsError("already-exists", "PayPal order is already associated with another account.");
      }
      transaction.set(orderRef, {
        uid,
        orderId: order.id,
        requestId: data.requestId,
        packageId: product.id,
        label: product.label,
        coins: product.coins,
        amountMinor: product.amountMinor,
        currency: config.currency,
        status: "created",
        createdAt: FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      }, { merge: true });
      transaction.set(indexRef, { uid, orderId: order.id, createdAt: FieldValue.serverTimestamp() }, { merge: true });
      transaction.update(requestRef, { status: "created", orderId: order.id, updatedAt: FieldValue.serverTimestamp() });
    });
    return { orderId: order.id, reused: false };
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("failed-precondition", error.message);
  }
});

exports.capturePayPalOrder = onCall({ secrets: [PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID] }, async (request) => {
  const uid = requireUid(request);
  const orderId = request.data && request.data.orderId;
  if (typeof orderId !== "string" || !/^[A-Z0-9-]{8,40}$/.test(orderId)) {
    throw new HttpsError("invalid-argument", "PayPal order ID is invalid.");
  }
  const config = readPayPalConfig();
  const clientSecret = readPayPalSecret();
  if (!config.enabled || !clientSecret || !readPayPalWebhookId()) {
    throw new HttpsError("failed-precondition", "PayPal payments are not configured.");
  }
  const userRef = getUserRef(uid);
  const orderRef = userRef.collection("paypalOrders").doc(orderId);
  const orderSnapshot = await orderRef.get();
  if (!orderSnapshot.exists || orderSnapshot.get("uid") !== uid) {
    throw new HttpsError("not-found", "PayPal order was not found for this account.");
  }
  const order = orderSnapshot.data();
  if (order.status === "captured") {
    const account = await ensureUserAccount({ db, uid, fieldValue: FieldValue });
    return { captured: true, duplicate: true, balance: account.balance, coins: order.coins };
  }
  if (order.status !== "created") throw new HttpsError("failed-precondition", "PayPal order is not ready to capture.");

  const captureRequestId = await db.runTransaction(async (transaction) => {
    const latest = await transaction.get(orderRef);
    if (!latest.exists || latest.get("uid") !== uid) throw new HttpsError("not-found", "PayPal order was not found.");
    if (latest.get("status") === "captured") return null;
    const existing = latest.get("captureRequestId");
    if (existing) return existing;
    const generated = randomUUID();
    transaction.update(orderRef, { captureRequestId: generated, updatedAt: FieldValue.serverTimestamp() });
    return generated;
  });
  if (!captureRequestId) {
    const account = await ensureUserAccount({ db, uid, fieldValue: FieldValue });
    return { captured: true, duplicate: true, balance: account.balance, coins: order.coins };
  }

  try {
    const capture = await capturePayPalApiOrder({
      config,
      clientSecret,
      orderId,
      requestId: captureRequestId,
      expectedAmountMinor: order.amountMinor
    });
    const result = await creditPayPalOrder({
      db,
      uid,
      orderId,
      capture,
      fieldValue: FieldValue
    });
    return {
      captured: true,
      duplicate: result.duplicate,
      balance: result.balance,
      coins: result.coins
    };
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError(error.code || "failed-precondition", error.message);
  }
});

exports.paypalWebhook = onRequest({ secrets: [PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID] }, async (request, response) => {
  if (request.method !== "POST") {
    response.status(405).send("Method not allowed");
    return;
  }
  const config = readPayPalConfig();
  const clientSecret = readPayPalSecret();
  const webhookId = readPayPalWebhookId();
  if (!config.enabled || !clientSecret || !webhookId) {
    response.status(503).send("Webhook verification is not configured");
    return;
  }
  const event = request.body;
  if (!event || typeof event.id !== "string" || typeof event.event_type !== "string") {
    response.status(400).send("Invalid webhook event");
    return;
  }
  let verified;
  try {
    verified = await verifyPayPalWebhook({
      config,
      clientSecret,
      webhookId,
      headers: request.headers,
      event
    });
  } catch (error) {
    response.status(503).send("Webhook signature verification failed");
    return;
  }
  if (!verified) {
    response.status(400).send("Invalid webhook signature");
    return;
  }
  if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") {
    const eventRef = db.collection("paypalWebhookEvents").doc(event.id);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(eventRef);
      if (!snapshot.exists) transaction.create(eventRef, {
        eventType: event.event_type,
        processed: false,
        createdAt: FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      });
    });
    response.status(200).send("Event ignored");
    return;
  }

  const orderId = event.resource?.supplementary_data?.related_ids?.order_id;
  const captureId = event.resource && event.resource.id;
  const amountMinor = parsePayPalMoney(event.resource && event.resource.amount, config);
  const indexSnapshot = typeof orderId === "string"
    ? await db.collection("paypalOrderIndex").doc(orderId).get()
    : null;
  if (!indexSnapshot || !indexSnapshot.exists || !captureId || amountMinor === null) {
    response.status(500).send("Payment order mapping is not ready");
    return;
  }
  const uid = indexSnapshot.get("uid");
  try {
    await creditPayPalOrder({
      db,
      uid,
      orderId,
      capture: {
        status: event.resource.status,
        captureId,
        amountMinor,
        currency: event.resource.amount.currency_code
      },
      fieldValue: FieldValue,
      webhookEvent: { id: event.id, type: event.event_type }
    });
    response.status(200).send("Payment recorded");
  } catch (error) {
    response.status(error.code === "failed-precondition" ? 400 : 500).send("Payment could not be recorded");
  }
});

function readPayPalConfig() {
  try {
    return parsePayPalConfig(process.env);
  } catch (error) {
    throw new HttpsError("failed-precondition", "PayPal configuration is invalid.");
  }
}

function readPayPalSecret() {
  try {
    return PAYPAL_CLIENT_SECRET.value();
  } catch (error) {
    return "";
  }
}

function readPayPalWebhookId() {
  try {
    return PAYPAL_WEBHOOK_ID.value();
  } catch (error) {
    return "";
  }
}

function validRequestId(value) {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function getSelectedCredential(uid, provider) {
  const userRef = getUserRef(uid);
  const selectionSnapshot = await userRef.collection("providerSelections").doc(provider).get();
  if (!selectionSnapshot.exists) {
    throw new HttpsError("failed-precondition", `Select a ${provider} API key first.`);
  }
  const credentialId = selectionSnapshot.get("credentialId");
  if (typeof credentialId !== "string") {
    throw new HttpsError("failed-precondition", "The selected provider key is unavailable.");
  }
  const credentialSnapshot = await userRef.collection("providerCredentials").doc(credentialId).get();
  if (!credentialSnapshot.exists || credentialSnapshot.get("provider") !== provider) {
    throw new HttpsError("failed-precondition", "The selected provider key is unavailable.");
  }
  const apiKey = credentialSnapshot.get("apiKey");
  if (typeof apiKey !== "string" || !apiKey) {
    throw new HttpsError("failed-precondition", "The selected provider key is unavailable.");
  }
  return apiKey;
}

function validateJobId(jobId) {
  if (typeof jobId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
    throw new HttpsError("invalid-argument", "작업 식별자가 올바르지 않습니다.");
  }
  return jobId;
}

function validateSegmentIndex(segmentIndex) {
  if (!Number.isSafeInteger(segmentIndex) || segmentIndex < 0 || segmentIndex > 479) {
    throw new HttpsError("invalid-argument", "오디오 구간 번호가 올바르지 않습니다.");
  }
  return segmentIndex;
}

function getJobRefs(uid, jobId, segmentIndex) {
  const userRef = getUserRef(uid);
  const jobRef = userRef.collection("jobs").doc(jobId);
  const segmentRef = jobRef.collection("segments").doc(String(segmentIndex).padStart(4, "0"));
  return { userRef, jobRef, segmentRef };
}

function buildUsageDocument(uid, jobId, segmentIndex, stage, usage, attempt = 0) {
  const normalizedUsage = normalizeProviderUsage(usage);
  if (!normalizedUsage.provider) return null;
  return {
    ref: db.collection("providerUsage").doc(createUsageRequestId(uid, jobId, stage, normalizedUsage.provider, segmentIndex, attempt)),
    value: {
      uid,
      jobId,
      segmentIndex,
      stage,
      attempt,
      ...normalizedUsage,
      createdAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    }
  };
}

async function saveJobSegmentStage({ uid, jobId, segmentIndex, stage, provider, segmentUpdate, usage }) {
  const { jobRef, segmentRef } = getJobRefs(uid, jobId, segmentIndex);
  await db.runTransaction(async (transaction) => {
    const [jobSnapshot, segmentSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(segmentRef)
    ]);
    if (!jobSnapshot.exists || jobSnapshot.get("status") !== "processing") {
      throw new HttpsError("failed-precondition", "Subtitle job is not accepting segment results.");
    }
    if (segmentIndex >= jobSnapshot.get("expectedSegmentCount")) {
      throw new HttpsError("invalid-argument", "Audio segment is outside this job.");
    }
    const jobProvider = stage === "speech" ? jobSnapshot.get("speechProvider") : jobSnapshot.get("translationProvider");
    if (jobProvider !== provider) throw new HttpsError("failed-precondition", "Provider selection does not match this job.");
    if (stage === "translation" && (!segmentSnapshot.exists || segmentSnapshot.get("speechStatus") !== "completed")) {
      throw new HttpsError("failed-precondition", "Speech processing must complete before translation.");
    }
    const attempt = stage === "translation" ? jobSnapshot.get("translationRevision") || 0 : 0;
    const usageDocument = usage ? buildUsageDocument(uid, jobId, segmentIndex, stage, usage, attempt) : null;
    const usageSnapshot = usageDocument ? await transaction.get(usageDocument.ref) : null;
    transaction.set(segmentRef, {
      segmentIndex,
      ...segmentUpdate,
      updatedAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    }, { merge: true });
    if (usageDocument && !usageSnapshot.exists) transaction.create(usageDocument.ref, usageDocument.value);
  });
}

async function getJobAndSegment(uid, jobId, segmentIndex) {
  const { jobRef, segmentRef } = getJobRefs(uid, jobId, segmentIndex);
  const [jobSnapshot, segmentSnapshot] = await Promise.all([jobRef.get(), segmentRef.get()]);
  if (!jobSnapshot.exists || !segmentSnapshot.exists) {
    throw new HttpsError("not-found", "Subtitle job segment was not found.");
  }
  if (segmentIndex >= jobSnapshot.get("expectedSegmentCount")) {
    throw new HttpsError("invalid-argument", "Audio segment is outside this job.");
  }
  return { jobRef, segmentRef, job: jobSnapshot.data(), segment: segmentSnapshot.data() };
}

function requireProvider(provider, supportedProviders, stage) {
  if (typeof provider !== "string" || !supportedProviders.includes(provider)) {
    throw new HttpsError("invalid-argument", `Unsupported ${stage} provider.`);
  }
  return provider;
}

function requireLanguagePair(sourceLanguage, targetLanguage) {
  const source = normalizeLanguageCode(sourceLanguage);
  const target = normalizeLanguageCode(targetLanguage);
  if (!source || !target) throw new HttpsError("invalid-argument", "Choose supported source and target languages.");
  return { source, target };
}

function decodeAudioSegment(data) {
  const audioBase64 = data && data.audioBase64;
  const mimeType = data && data.mimeType;
  const allowedMimeTypes = new Set(["audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg", "audio/wav", "audio/x-wav", "audio/aac"]);
  if (typeof audioBase64 !== "string" || audioBase64.length > 8 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audioBase64)) {
    throw new HttpsError("invalid-argument", "Audio segment is invalid or too large.");
  }
  if (typeof mimeType !== "string" || !allowedMimeTypes.has(mimeType)) {
    throw new HttpsError("invalid-argument", "Audio type is not supported.");
  }
  const audioBuffer = Buffer.from(audioBase64, "base64");
  if (!audioBuffer.length || audioBuffer.length > 6 * 1024 * 1024
      || audioBuffer.toString("base64").replace(/=+$/, "") !== audioBase64.replace(/=+$/, "")) {
    throw new HttpsError("invalid-argument", "Audio segment is invalid or too large.");
  }
  return { audioBuffer, mimeType };
}

function providerFailure(provider, error) {
  const detail = error instanceof Error ? error.message : "request failed";
  return new HttpsError("failed-precondition", `${provider} request failed: ${detail}`);
}

async function saveStandaloneUsage(uid, usage) {
  const normalizedUsage = normalizeProviderUsage(usage);
  if (!normalizedUsage.provider) return;
  await db.collection("providerUsage").doc(randomUUID()).create({
    uid,
    stage: "translation",
    ...normalizedUsage,
    createdAt: FieldValue.serverTimestamp(),
    expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  });
}

exports.transcribeAudioSegment = onCall({ timeoutSeconds: 300, memory: "1GiB" }, async (request) => {
  const uid = requireUid(request);
  const data = request.data || {};
  const jobId = validateJobId(data.jobId);
  const segmentIndex = validateSegmentIndex(data.segmentIndex);
  const { jobRef, segmentRef } = getJobRefs(uid, jobId, segmentIndex);
  const [jobSnapshot, segmentSnapshot] = await Promise.all([jobRef.get(), segmentRef.get()]);
  if (!jobSnapshot.exists) throw new HttpsError("not-found", "Subtitle job was not found.");
  const job = jobSnapshot.data();
  const provider = requireProvider(job.speechProvider, speechProviders, "speech");
  if (segmentIndex >= job.expectedSegmentCount) throw new HttpsError("invalid-argument", "Audio segment is outside this job.");
  if (segmentSnapshot.exists && segmentSnapshot.get("speechStatus") === "completed") {
    return {
      languageCode: segmentSnapshot.get("sourceLanguageCode"),
      srtText: segmentSnapshot.get("sourceSrtText"),
      usage: segmentSnapshot.get("speechUsage"),
      audioDurationSeconds: segmentSnapshot.get("audioDurationSeconds"),
      cached: true
    };
  }
  const requestedLanguage = job.sourceLanguage === "auto"
    ? (data.languageCode === "auto" || !data.languageCode ? "auto" : normalizeLanguageCode(data.languageCode))
    : job.sourceLanguage;
  if (!requestedLanguage) throw new HttpsError("invalid-argument", "Choose a supported source language.");
  const { audioBuffer, mimeType } = decodeAudioSegment(data);
  let audioDurationSeconds;
  try {
    audioDurationSeconds = await getAudioDurationSeconds(audioBuffer, mimeType);
  } catch (error) {
    throw new HttpsError("invalid-argument", error.message);
  }
  const apiKey = await getSelectedCredential(uid, provider);
  try {
    const result = await transcribeAudio(provider, {
      apiKey,
      audioBuffer,
      mimeType,
      languageCode: requestedLanguage
    });
    if (result.srtText.length > 120000) throw new Error("Subtitle segment result is too large.");
    parseSrt(result.srtText);
    await saveJobSegmentStage({
      uid,
      jobId,
      segmentIndex,
      stage: "speech",
      provider,
      usage: result.usage,
      segmentUpdate: {
        audioDurationSeconds,
        speechStatus: "completed",
        speechProvider: provider,
        sourceLanguageCode: result.languageCode,
        sourceSrtText: result.srtText,
        speechUsage: normalizeProviderUsage(result.usage)
      }
    });
    return {
      languageCode: result.languageCode,
      srtText: result.srtText,
      usage: result.usage,
      audioDurationSeconds,
      cached: false
    };
  } catch (error) {
    throw providerFailure(provider, error);
  }
});

exports.translateSubtitleSrt = onCall({ timeoutSeconds: 300, memory: "512MiB" }, async (request) => {
  const uid = requireUid(request);
  const data = request.data || {};
  const hasJob = Boolean(data.jobId);
  let provider;
  let sourceSrt;
  let source;
  let target;
  let segmentIndex;
  let jobId;
  let job;
  let segment;

  if (hasJob) {
    jobId = validateJobId(data.jobId);
    segmentIndex = validateSegmentIndex(data.segmentIndex);
    const result = await getJobAndSegment(uid, jobId, segmentIndex);
    job = result.job;
    segment = result.segment;
    if (job.status !== "processing" || segment.speechStatus !== "completed") {
      throw new HttpsError("failed-precondition", "Speech processing must complete before translation.");
    }
    provider = requireProvider(job.translationProvider, translationProviders, "translation");
    if (data.provider && data.provider !== provider) {
      throw new HttpsError("failed-precondition", "Translation provider does not match this job.");
    }
    source = normalizeLanguageCode(segment.sourceLanguageCode);
    target = normalizeLanguageCode(job.targetLanguage);
    sourceSrt = segment.sourceSrtText;
    if (!source || !target || typeof sourceSrt !== "string" || sourceSrt.length > 120000) {
      throw new HttpsError("failed-precondition", "Stored speech result is invalid.");
    }
    if (segment.translationStatus && segment.translationProvider === provider
        && segment.translationLanguageCode === target) {
      return {
        srtText: segment.translatedSrtText,
        usage: segment.translationUsage || null,
        skipped: segment.translationStatus === "skipped",
        cached: true
      };
    }
  } else {
    provider = requireProvider(data.provider, translationProviders, "translation");
    if (typeof data.srtText !== "string" || data.srtText.length > 120000) {
      throw new HttpsError("invalid-argument", "Subtitle text is invalid or too large.");
    }
    try {
      sourceSrt = normalizeSrt(data.srtText);
      parseSrt(sourceSrt);
    } catch (error) {
      throw new HttpsError("invalid-argument", error.message);
    }
    ({ source, target } = requireLanguagePair(data.sourceLanguage, data.targetLanguage));
  }

  if (source === target) {
    if (hasJob) {
      await saveJobSegmentStage({
        uid,
        jobId,
        segmentIndex,
        stage: "translation",
        provider,
        segmentUpdate: {
          translationStatus: "skipped",
          translationProvider: provider,
          translationLanguageCode: target,
          translatedSrtText: sourceSrt,
          translationUsage: null
        }
      });
    }
    return { srtText: sourceSrt, usage: null, skipped: true, cached: false };
  }
  const apiKey = await getSelectedCredential(uid, provider);
  try {
    const result = await translateSubtitle(provider, {
      apiKey,
      srtText: sourceSrt,
      sourceLanguage: source,
      targetLanguage: target
    });
    if (result.srtText.length > 120000) throw new Error("Translated subtitle segment is too large.");
    const output = {
      srtText: result.srtText,
      usage: result.usage,
      skipped: result.skipped,
      cached: false
    };
    if (hasJob) {
      await saveJobSegmentStage({
        uid,
        jobId,
        segmentIndex,
        stage: "translation",
        provider,
        usage: result.usage,
        segmentUpdate: {
          translationStatus: "completed",
          translationProvider: provider,
          translationLanguageCode: target,
          translatedSrtText: result.srtText,
          translationUsage: normalizeProviderUsage(result.usage)
        }
      });
    } else {
      await saveStandaloneUsage(uid, result.usage);
    }
    return output;
  } catch (error) {
    throw providerFailure(provider, error);
  }
});

exports.translateSubtitleText = onCall({ timeoutSeconds: 180, memory: "512MiB" }, async (request) => {
  const uid = requireUid(request);
  const provider = requireProvider(request.data && request.data.provider, translationProviders, "translation");
  const text = request.data && request.data.text;
  if (typeof text !== "string" || !text.trim() || text.length > 12000) {
    throw new HttpsError("invalid-argument", "Text must contain 1 to 12,000 characters.");
  }
  const { source, target } = requireLanguagePair(request.data.sourceLanguage, request.data.targetLanguage);
  if (source === target) return { text, usage: null, skipped: true };
  const apiKey = await getSelectedCredential(uid, provider);
  try {
    const result = await translateText(provider, {
      apiKey,
      text,
      sourceLanguage: source,
      targetLanguage: target
    });
    await saveStandaloneUsage(uid, result.usage);
    return { text: result.text, usage: result.usage, skipped: result.skipped };
  } catch (error) {
    throw providerFailure(provider, error);
  }
});